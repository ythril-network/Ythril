/**
 * The answer to "what is this space like before I write to it" — declared AND actual — built once for both
 * doors.
 *
 * ## Why this exists (`Q-95`)
 *
 * `GET /api/spaces/:id/meta` and MCP `space_meta` each assembled this whole object by hand: the meta without its
 * history, five counts per member, `needsReindex` over the members, the actual schema per member, and the proxy
 * shape around them. Two copies of one answer is the shape this repo pays for most, and these had already
 * drifted on a parameter (below). `space-meta-is-one-answer-on-both-doors.test.js` holds both handlers to this
 * function, and the actual schema to `brain/space-shape.ts`, which caches it and is never behind a write.
 *
 * ## `resolve`: one parameter, one default, one shape on both doors (`Q-168`, owner ruling D-6)
 *
 * A type declared as a schema-library `{ $ref }` used to come back as the stored `$ref` on REST (unless
 * `?resolve=1`) and as the entry's definition IN PLACE of the reference on MCP, so the two doors answered with two
 * documents. The ruling — *"as always one module 2 doors... most capable and least destructive and least breaking"*
 * — gives both the same answer: by default a library type reads `{ $ref, ...definition }` (`library-ref-expansion.ts`),
 * which carries what either reader looked for, and which writes back whole because every type-schema write takes the
 * definition beside a `$ref` back to the reference. `resolve: false` returns the stored form alone, on both doors.
 */
import type { SpaceConfig } from '../config/types.js';
import type { TokenRights } from '../config/rights-shape.js';
import { rdfIsOn, type RdfBaseConflict } from '@ythril-network/schema';
import { getConfig } from '../config/loader.js';
import { visibleNetworks } from '../auth/network-rights.js';
import { mayReadArea } from '../auth/reachable-spaces.js';
import { ownSwitchOf } from '../sync/replicated-meta.js';
import { arrivingSwitchRefusal } from './rdf-settle.js';
import { fixedEdgesStored } from './rdf-switch-off.js';
import { reindexStateFor } from '../brain/reindex.js';
import { unknownWriteFieldsToReport } from './spaces.js';
import { withLibraryDefinitions } from './library-ref-expansion.js';
import { actualSchemaOf, spaceStatsOf, type SpaceStats } from '../brain/space-shape.js';
import { invalidRulesOf } from './schema-rules.js';
import { schemaFingerprintOf } from './schema-stamp.js';
import { typeHierarchyAnswer, schemaSummaryAnswer } from './type-reading.js';
import { countRecords, type RecordCounts } from './space-counts.js';
import { col } from '../db/mongo.js';
import { spaceCollection } from '../db/space-collection.js';
import { getEmbedJobCounts } from '../brain/embed-queue.js';
import { COUNTED_FILE_ROW } from '../files/live-file-row.js';
import { filesAwaitingBytes as awaitingBytesIn } from '../files/absent-bytes-sweep.js';

/** How much of a space is not searchable yet: records queued, in flight, and given up on. */
export type EmbedQueueCounts = Awaited<ReturnType<typeof getEmbedJobCounts>>;

/** The body of a space's stats, as REST stats and MCP `space_stats` both send it (a type alias, so a tool can carry it as its structured answer). */
export type SpaceStatsAnswer = RecordCounts & {
  spaceId: string;
  files: number;
  filesAwaitingBytes: number;
  embedQueue: EmbedQueueCounts;
};

/**
 * The stats body of one named space, built once for both doors (Q-169): the four record counts (`spaces/space-counts.ts`), the files the space
 * has and the records waiting for their bytes, and the embed queue, summed over `memberIds` (what the caller reads for the space it names).
 *
 * The files are the live-row count every count door agrees on (`COUNTED_FILE_ROW`: not a chunk, not the audit row a soft delete leaves, not a
 * record whose bytes this disk lost), and `filesAwaitingBytes` counts the ones left out, so the lower number is explained. `embedQueue` is how
 * much of the above is not searchable YET: writes do not wait for the embedding model, so a record can exist and be absent from recall for a
 * moment, and a caller asking "is this space ready" could not tell that from "the model is down and nothing has embedded for an hour". A proxy
 * space reports its members' backlog, never a zero that would read as "nothing pending". A count that fails throws.
 */
export async function spaceStatsAnswer(spaceId: string, memberIds: readonly string[]): Promise<SpaceStatsAnswer> {
  // Every count of the answer is sent at once (bundle-29, Q-106): awaited in turn, seven round trips per member cost their sum.
  const [records, perMember] = await Promise.all([
    countRecords(memberIds),
    Promise.all(memberIds.map(async mid => {
      const [files, filesAwaitingBytes, embedQueue] = await Promise.all([
        col(spaceCollection(mid, 'files')).countDocuments({ ...COUNTED_FILE_ROW }),
        awaitingBytesIn(mid),
        getEmbedJobCounts(mid),
      ]);
      return { files, filesAwaitingBytes, embedQueue };
    })),
  ]);
  return {
    spaceId,
    ...records,
    files: perMember.reduce((n, c) => n + c.files, 0),
    filesAwaitingBytes: perMember.reduce((n, c) => n + c.filesAwaitingBytes, 0),
    embedQueue: {
      pending: perMember.reduce((n, c) => n + c.embedQueue.pending, 0),
      processing: perMember.reduce((n, c) => n + c.embedQueue.processing, 0),
      failed: perMember.reduce((n, c) => n + c.embedQueue.failed, 0),
    },
  };
}

/**
 * The base or RDF switch a network offers `spaceId` that this instance did not take (`NetworkConfig.rdfBaseConflicts`), as `GET /api/networks`
 * answers it (`{ held, offered }`, a switch offer carrying `enabled`), and to the callers who may read the network (`networks: read` on every
 * space it carries). Each switch offer says why it was not taken (`refusedBecause`, from the causes the save's refusal names), or says
 * nothing when nothing blocks it any longer: it applies when the layer is read again, or when its owner writes the switch (a peer's choice this instance cannot apply is something its user decides, never something kept out of sight).
 */
export async function rdfBaseConflictOfAnswer(spaceId: string, rights: TokenRights | null | undefined): Promise<Record<string, unknown> | undefined> {
  const cfg = getConfig();
  const space = cfg.spaces.find(s => s.id === spaceId);
  const visible = visibleNetworks({ rights: rights ?? undefined }, cfg.networks.filter(n => n.spaces.includes(spaceId) && n.rdfBaseConflicts?.[spaceId] !== undefined));
  if (visible.length === 0) return undefined;
  // The stored edges are read now, never remembered, so an answer cannot name edges that are deleted; only while an offer asks RDF off of a space
  // that runs it. The probe is made for every caller (a switch that nothing blocks is not shown as refused), but the cause is named only to one who
  // may read records: what a space stores is not told to a caller who may only read its networks.
  const current = rdfIsOn(space?.meta);
  const asksOff = visible.some(net => net.rdfBaseConflicts![spaceId]!.offered.some(o => o.enabled === false));
  const edges = current && asksOff ? await fixedEdgesStored(spaceId).catch(() => undefined) : false;
  const nameEdges = mayReadArea(rights, spaceId, 'knowledge');
  const switchState = ownSwitchOf(space?.meta ?? {}, { current, fixedEdgesHeld: edges });
  let held: RdfBaseConflict['held'] | undefined;
  const offered: Record<string, unknown>[] = [];
  for (const net of visible) {
    const c = net.rdfBaseConflicts![spaceId]!;
    const members = new Set(net.members.map(m => m.instanceId));
    held ??= c.held;
    for (const o of c.offered) {
      if (o.memberId !== undefined && !members.has(o.memberId)) continue;
      const because = o.enabled === undefined ? undefined : arrivingSwitchRefusal(current, o.enabled, { ...switchState(), nameEdges });
      offered.push({ ...o, ...(because !== undefined ? { refusedBecause: because } : {}) });
    }
  }
  return held !== undefined && offered.length > 0 ? { held, offered } : undefined;
}

/** What `resolve` is when the caller does not say — the same on both doors: library types carry their definition. */
export const META_RESOLVE_DEFAULT = true;

/**
 * The space meta, as both doors return it.
 *
 * `memberIds` is resolved by the caller, because each door narrows a proxy by its own source of scope — REST by
 * request, MCP by the connection's accessible spaces — and re-deriving it here would be a second place for the
 * two to disagree about which spaces a caller may see.
 */
export async function spaceMetaAnswer(input: {
  spaceId: string;
  space?: SpaceConfig;
  memberIds: string[];
  resolveRefs: boolean;
  /** The caller's rights: who may be told of a network's offer ({@link rdfBaseConflictOfAnswer}); none, nobody. */
  rights?: TokenRights | null | undefined;
}): Promise<Record<string, unknown>> {
  const { spaceId, space, memberIds, resolveRefs } = input;
  const rdfBaseConflict = await rdfBaseConflictOfAnswer(spaceId, input.rights);
  const rawMeta = space?.meta ?? {};
  const meta = resolveRefs ? withLibraryDefinitions(rawMeta) : rawMeta;
  // History is served by its own endpoint, never inline.
  const { previousVersions: _pv, ...metaPublic } = meta;
  const unknownWriteFields = unknownWriteFieldsToReport(space);

  const [perMemberStats, actualPerMember, reindexState] = await Promise.all([
    Promise.all(memberIds.map(mid => spaceStatsOf(mid))),
    Promise.all(memberIds.map(mid => actualSchemaOf(mid))),
    reindexStateFor(memberIds),
  ]);
  const stats: SpaceStats = { facts: 0, entities: 0, edges: 0, chrono: 0, files: 0 };
  for (const s of perMemberStats) for (const k of Object.keys(stats) as (keyof SpaceStats)[]) stats[k] += s[k];

  return {
    spaceId,
    spaceName: space?.label ?? spaceId,
    ...metaPublic,
    stats,
    // Reindex state travels with the meta on BOTH doors: `space_reindex` tells a caller to poll `space_meta` after
    // starting a run. One function with `GET /reindex-status`, so the two report the same numbers.
    needsReindex: reindexState.needsReindex,
    reindexRun: reindexState.reindexRun,
    // F-46 (R6-4): the stored rules that no longer compile and are skipped — names only, never a rule's text or message — read from the
    // meta with its library definitions, so a linked type's rules are judged as they are evaluated.
    invalidRules: invalidRulesOf(withLibraryDefinitions(rawMeta)),
    // Q-320: THIS instance's answer to a top-level field a brain write does not take — `'refuse'`, absent when the space warns.
    // Server-owned on the meta door (`SERVER_OWNED_META_FIELDS`): this answer is GET-then-PATCHed back flat, and the setting is
    // local, so a meta PATCH strips it rather than applies it.
    ...(unknownWriteFields ? { unknownWriteFields } : {}),
    // Q-734: the fingerprint of this space's variation (its effective schema), the one its records are stamped with while they conform. Derived,
    // so server-owned on the meta door (`SERVER_OWNED_META_FIELDS`): a GET-then-PATCH strips it rather than refuses it.
    schemaFingerprint: schemaFingerprintOf(space),
    // Q-771: each type's direct parents, children and equivalents, per kind, only for a space that declares a relation (every other answer is
    // byte-identical); per member on a view. Derived, so server-owned on the meta door (`SERVER_OWNED_META_FIELDS`).
    ...typeHierarchyAnswer(spaceId, memberIds),
    // Q-775: the compact text of the declarations an agent reads (types with their direct parents, labels with their readings, the fixed labels
    // while RDF is on), over the effective meta; absent for a space that declares nothing, per member on a view. Server-owned, as above.
    ...schemaSummaryAnswer(spaceId, memberIds),
    // Derived and server-owned (`SERVER_OWNED_META_FIELDS`): what a network offers that this instance did not take, for the callers who may read it.
    ...(rdfBaseConflict ? { rdfBaseConflict } : {}),
    /*
     * WHAT THE SPACE ACTUALLY HOLDS, beside what it declares, in the declared schema's own format so a type the
     * space really holds can be promoted into it. Per member on a proxy, never merged: two types sharing a name
     * mean different things in different spaces, and an edge cannot cross a space, so a union would invent
     * relationships that cannot exist.
     */
    actualSchema: memberIds.length === 1 && memberIds[0] === spaceId
      ? actualPerMember[0]
      : { spaceId, members: actualPerMember },
  };
}
