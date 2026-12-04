import { Injectable, Injector, inject } from '@angular/core';
import type { ReembedResult, ReindexStatus } from './embed-ops.types';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Observable, catchError, map, of, tap, throwError } from 'rxjs';
import { GraphCloudLayouts } from './graph-cloud-layouts.service';
import { spaceActOutcome, type SpaceActOutcome } from './space-act-outcome';
import type { ConversionStep } from './conversion.types';
import type {
  Space, SpaceMeta, SpacesResponse, SpaceMetaResponse, KnowledgeType, TypeSchema,
  DupeActionRule, SpaceStats, SpaceActivity, SpaceActivityResponse, WipeCollectionType, CompletenessReport,
  RecordTtlWindows,
} from './api.types';

/**
 * What `PATCH /api/spaces/:id` can answer.
 *
 * A meta change to a space that belongs to a network does NOT apply immediately — it opens a vote round
 * per network and comes back `202 { status: 'vote_pending', rounds }`, with **no `space`**. This was
 * typed as `{ space: Space }` unconditionally, so the settings dialog destructured `undefined` and threw
 * inside its own `next` handler: the save button did nothing, no error appeared, and the editor stayed
 * dirty — then prompted to discard changes that had in fact been submitted for a vote.
 */
export type UpdateSpaceResult =
  | { space: Space; status?: undefined; layers?: SchemaWriteLayer[] }
  | { status: 'vote_pending'; rounds: { networkId: string; networkLabel: string; roundId: string }[]; message: string; space?: undefined; layers?: SchemaWriteLayer[] };

/**
 * What a schema write did in ONE network the space sits in (bundle-23, Q-67, R5-1): `applied` (the network's rule let it through, or it
 * holds no vote on it) or `vote_pending` (a round is open). The later outcome - passed, vetoed, not carried - is derived on read by
 * `space_schema_layers`, never recorded here. A space in two networks can answer one of each, which is why the dialog cannot decide
 * "applied, close" or "pending, stay" from the answer as a whole.
 */
export interface SchemaWriteLayer {
  networkId: string;
  networkLabel: string;
  outcome: 'applied' | 'vote_pending';
}

/**
 * The answer of `POST /api/spaces/:id/validate-schema` - the live check of a schema against a sample record or against stored data.
 * Stored-data mode is PAGED: `complete` is false until the walk has reached the end of the space, and the cursor carries the next page. A
 * check that is not done has found nothing yet, which is not the same as nothing being wrong. A call stops when its page holds `limit`
 * rows, so nothing here counts the violations past the page.
 */
export interface ValidateSchemaResult {
  spaceId: string;
  /** Per collection: how many records THIS call looked at of how many there are. */
  checked: Record<string, { checked: number; total: number }>;
  /** Stored mode: `checked` is the records THIS call read (a caller sums it over its pages), `total` the space's record count when the check started. */
  progress?: { checked: number; total: number };
  /**
   * True when the walk reached the end of the space: nothing is left after this answer. A page that filled `limit` on the last violating
   * record still carries `nextAfter`, and the page after it is empty with `complete: true`.
   */
  complete: boolean;
  /** The size budget cut this page: the check goes on from `nextAfter` as after any page. */
  truncated?: boolean;
  /** A sample's row has no `_id`: it is the pasted record, not a stored one. */
  violations: { collection: string; _id?: string; violations: { field: string; reason?: string; value?: unknown; declared?: string[]; outcome?: string; code?: string; params?: Record<string, unknown> }[] }[];
  staleGuards?: unknown[];
  /** Where the next page starts (sent back as `after`); absent when the check is complete. The server's `_id`-keyset spelling. */
  nextAfter?: string;
}

/** Spaces, their per-type schemas, stats, reindex, and destructive wipe. */
@Injectable({ providedIn: 'root' })
export class SpacesApi {
  private http = inject(HttpClient);
  private readonly injector = inject(Injector);

  /** Every answer is also what the Graph tab's stored layouts are kept against: a space that left the list loses its layout (`GraphCloudLayouts.spacesRead`). */
  listSpaces(): Observable<SpacesResponse> {
    return this.http.get<SpacesResponse>('/api/spaces').pipe(tap((answer) => {
      if (Array.isArray(answer?.spaces)) this.injector.get(GraphCloudLayouts).spacesRead(answer.spaces.map((s) => s.id));
    }));
  }

  createSpace(body: { label: string; id?: string; maxGiB?: number; meta?: Partial<SpaceMeta> }): Observable<{ space: Space }> {
    return this.http.post<{ space: Space }>('/api/spaces', body);
  }

  /**
   * `ifMatch` is the version of the space's meta the caller read: sent as `If-Match`, so a schema save made on top of somebody else's
   * change is refused with 412 instead of silently overwriting it. A bare integer in quotes, the entity-tag spelling the server accepts.
   *
   * `convertRecords` asks the save to convert the records of the types it changed with these steps (none is a stamp-only conversion); the server
   * refuses it without `meta`. Only the Save dialog's "convert" answer sends it (`SpaceSettingsPopupComponent`).
   */
  updateSpace(id: string, body: { label?: string; maxGiB?: number | null; meta?: Partial<SpaceMeta>; typeSchemasMode?: 'merge' | 'replace'; convertRecords?: { steps: ConversionStep[] }; dupeRules?: DupeActionRule[]; dupeMergeSurvivor?: 'older' | 'newer'; dupeRulesOnInsert?: boolean; recordTtlDays?: number | RecordTtlWindows | null; unknownWriteFields?: 'warn' | 'refuse' | '' | null; documentExtraction?: 'off' | 'ocr' | 'vlm' | 'repair' | 'auto' | null; imageAnalysis?: 'off' | 'caption' | 'recognition' | 'auto' | null; audioAnalysis?: 'off' | 'on' | 'auto' | null; videoAnalysis?: 'off' | 'audio' | 'full' | 'auto' | null; textAnalysis?: 'off' | 'embed' | 'chunk' | 'auto' | null }, options: { ifMatch?: number } = {}): Observable<UpdateSpaceResult> {
    const headers = options.ifMatch === undefined ? undefined : { 'If-Match': `"${options.ifMatch}"` };
    return this.http.patch<UpdateSpaceResult>(`/api/spaces/${id}`, body, headers ? { headers } : undefined);
  }

  /**
   * Check a schema against one pasted record (`sample`: nothing is scanned) or against the space's stored data, a page at a time
   * (`after`: the previous answer's `nextAfter`). `meta` is the STAGED schema to check, so the dialog can ask before it saves; without
   * it the stored schema is checked.
   */
  validateSchema(spaceId: string, body: { sample?: unknown; after?: string; limit?: number; meta?: Partial<SpaceMeta> }): Observable<ValidateSchemaResult> {
    return this.http.post<ValidateSchemaResult>(`/api/spaces/${encodeURIComponent(spaceId)}/validate-schema`, body);
  }

  reorderSpaces(ids: string[]): Observable<{ spaces: Space[] }> {
    return this.http.post<{ spaces: Space[] }>('/api/spaces/reorder', { ids });
  }

  getSpaceMeta(id: string): Observable<SpaceMetaResponse> {
    // `resolve=1`: expand library `$ref` types so the brain entry forms can pre-fill a selected type's
    // properties (a bare `{ $ref }` carries no propertySchemas). Edit/round-trip views use the raw meta.
    return this.http.get<SpaceMetaResponse>(`/api/spaces/${id}/meta?resolve=1`);
  }

  /** Completeness checks + their roll-up (Brain → Overview panel). Separate from `/meta` on purpose:
   *  that endpoint is read on every schema edit and must stay cheap; this one walks the collections. */
  getCompleteness(id: string): Observable<CompletenessReport> {
    return this.http.get<CompletenessReport>(`/api/spaces/${id}/completeness`);
  }

  /** PUT (upsert) a single type definition into the space's typeSchemas. */
  upsertTypeSchema(spaceId: string, knowledgeType: KnowledgeType, typeName: string, schema: TypeSchema): Observable<{ knowledgeType: KnowledgeType; typeName: string; schema: TypeSchema }> {
    return this.http.put<{ knowledgeType: KnowledgeType; typeName: string; schema: TypeSchema }>(
      `/api/spaces/${spaceId}/meta/typeSchemas/${knowledgeType}/${typeName}`,
      schema,
    );
  }

  /**
   * Delete a space, answered as what it came to ({@link SpaceActOutcome}): done, a vote open, queued, or failed. The status AND the body are
   * read inside this method so no caller can treat a 202 as done, or a 500 the server retries as one nothing retries, by not looking.
   *
   * A 404 is "already gone" (done); a 500 or 503 is a `failed` outcome rather than an error, because its body says whether the server runs
   * the act again. Every other refusal (400, 403, 409, 429, a network failure) is thrown for `refusalText`.
   */
  deleteSpace(id: string): Observable<SpaceActOutcome> {
    return this.actAnswer(this.http.delete(`/api/spaces/${id}`, { body: { confirm: true }, observe: 'response' }), [404, 500, 503]);
  }

  renameSpace(oldId: string, newId: string): Observable<{ space: Space }> {
    return this.http.patch<{ space: Space }>(`/api/spaces/${oldId}/rename`, { newId });
  }

  /**
   * Rebuild the space's vector search indexes — the repair for "search returns nothing".
   *
   * Recall goes through a `$vectorSearch` index that is separate from the stored vectors, so it can be
   * missing while every record still has a perfectly good embedding: recall then returns empty with no
   * error anywhere. Reindexing does NOT fix that — it re-embeds documents and never touches the index.
   * This is the only operation that rebuilds it.
   *
   * Returns immediately; the build continues in the background and recall stays empty until it finishes.
   */
  rebuildSpaceIndexes(spaceId: string): Observable<{ ok: boolean; spaceId: string; status: string }> {
    return this.http.post<{ ok: boolean; spaceId: string; status: string }>(
      `/api/spaces/${spaceId}/rebuild-indexes`, {},
    );
  }

  /**
   * Queue the space's records that are owed embedding work — the way back from `suppressEmbeddings`: a record with no vector, one whose
   * searchable text is not its current text (`stale`), and, where its embedding is off, one whose searchable text still has to be written.
   *
   * Unlike `rebuildSpaceIndexes` this is AWAITED for its counts rather than fire-and-forget: it only enqueues, so
   * it returns in the time it takes to scan, and `enqueued` / `remaining` are the answer the operator wants. `remaining` is the owed
   * records past the cap, text-only writes included. `skippedSuppressed` is the records whose embedding is off (by the record, its type, the
   * space, or the file it was derived from) and whose searchable text is current: nothing is owed for them.
   */
  reembedSpace(spaceId: string, body: { kinds?: string[]; limit?: number } = {}): Observable<ReembedResult> {
    return this.http.post<ReembedResult>(`/api/spaces/${spaceId}/reembed`, body);
  }

  /** Wipe a space's records. The server refuses a wipe without `confirm`. Answered as on {@link deleteSpace}, except that a 404 is thrown (the space is not there to wipe). */
  wipeSpace(spaceId: string, types?: WipeCollectionType[]): Observable<SpaceActOutcome> {
    const body: { confirm: true; types?: WipeCollectionType[] } = types && types.length > 0 ? { confirm: true, types } : { confirm: true };
    return this.actAnswer(this.http.post(`/api/admin/spaces/${spaceId}/wipe`, body, { observe: 'response' }), [500, 503]);
  }

  /** One request of a delete or wipe, as a {@link SpaceActOutcome}; a failure status in `readable` becomes an outcome, any other error is rethrown. */
  private actAnswer(request: Observable<{ status: number; body: unknown }>, readable: number[]): Observable<SpaceActOutcome> {
    return request.pipe(
      map(res => spaceActOutcome(res.status, res.body as Record<string, unknown> | null)),
      catchError((err: unknown) => err instanceof HttpErrorResponse && readable.includes(err.status)
        ? of(spaceActOutcome(err.status, err.error as Record<string, unknown> | null))
        : throwError(() => err)),
    );
  }

  getSpaceStats(spaceId: string): Observable<SpaceStats> {
    return this.http.get<SpaceStats>(`/api/brain/spaces/${spaceId}/stats`);
  }

  /**
   * Usage over a window, defaulting to a day.
   *
   * Separate call from `getSpaceStats` on purpose: stats is counts of stored records and answers instantly,
   * while this aggregates hourly buckets. Folding them together would make the whole Overview wait on the
   * slower half, and the panel is designed to render its tiles before this arrives.
   */
  /**
   * Clear a space's recorded usage.
   *
   * Note the path: the READ is under /api/brain, the reset is under /api/spaces. They are not siblings, and that
   * is deliberate rather than sloppy — reading usage is a brain query, clearing it is an administrative act on
   * the space, and it lives with rebuild-indexes and wipe behind the same admin guard.
   *
   * Returns how many hourly buckets were removed, because afterwards the panel reads zero either way and
   * nothing on screen tells a reset apart from a space that was genuinely idle.
   */
  resetSpaceActivity(spaceId: string): Observable<{ ok: boolean; spaceId: string; cleared: number }> {
    return this.http.post<{ ok: boolean; spaceId: string; cleared: number }>(
      `/api/spaces/${spaceId}/activity/reset`, {},
    );
  }

  getSpaceActivity(spaceId: string, hours = 24): Observable<SpaceActivityResponse> {
    return this.http.get<SpaceActivityResponse>(
      `/api/brain/spaces/${spaceId}/activity?hours=${hours}`,
    );
  }

  /**
   * Every space's usage in ONE request, for the Spaces list.
   *
   * Not the per-space endpoint called once per row — that is a front-end N+1, and on a sixty-five-space
   * instance it is sixty-five requests to draw one table. Admin-only, because it is inherently cross-space.
   */
  listSpaceActivity(hours = 7 * 24): Observable<{ hours: number; retentionDays: number; spaces: SpaceActivity[] }> {
    return this.http.get<{ hours: number; retentionDays: number; spaces: SpaceActivity[] }>(
      `/api/admin/space-activity?hours=${hours}`,
    );
  }

  getReindexStatus(spaceId: string): Observable<ReindexStatus> {
    return this.http.get<ReindexStatus>(`/api/brain/spaces/${spaceId}/reindex-status`);
  }

  reindex(spaceId: string): Observable<Record<string, number>> {
    return this.http.post<Record<string, number>>(`/api/brain/spaces/${spaceId}/reindex`, {});
  }
}
