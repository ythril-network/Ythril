/**
 * Shared API DTOs and domain types for the Ythril client.
 *
 * Extracted from the former monolithic api.service.ts (A17.2). The HttpClient wrappers now live in
 * per-domain services (auth/spaces/schema/brain/files/duplicates/networks/admin *-api.service.ts);
 * this file is types only, so any component or service can import a DTO without pulling in a service.
 */
import type { RecallGraphReport } from './recall-graph-report';
import type { ResultSpillLink, SpillReport } from './read-spill';
import type { RecallHit } from './recall-hit';
import type { ActEntryView, OwedSpaceAct } from './space-act-outcome';
import type { PropertySchema } from './property-schema.types';

// ── Shared types ─────────────────────────────────────────────────────────────

/**
 * What kind of thing a record is, for the SPACE retention tier: the four knowledge types plus `file`.
 *
 * Files share this tier but have no type, so the schema tier cannot reach them — that asymmetry is the whole
 * reason this is a separate name from `KnowledgeType`, and the reason there are five buckets rather than four.
 */
export type TtlBucket = KnowledgeType | 'file';

/** The space-wide retention window per bucket. Absent or `null` means no window for that bucket. */
export interface RecordTtlWindows {
  entity?: number | null;
  fact?: number | null;
  edge?:   number | null;
  chrono?: number | null;
  file?:   number | null;
}

/**
 * The kinds of record a space holds — the client's single source, mirroring the server's tuple.
 *
 * Two declarations and not one, because this file is the client's deliberate mirror of the API's shapes and
 * the client does not import from `server/`. Its consumers import this module on purpose; what they must
 * not do is write the list out again, which four of them were doing.
 *
 * A tuple, for the same reason as the server's: a union cannot be iterated, and a template that renders one
 * chip per kind needs the values.
 */
export const KNOWLEDGE_TYPES = ['entity', 'fact', 'edge', 'chrono'] as const;

/**
 * Every record kind that can be embedded, recalled or retained — the knowledge types PLUS `file`.
 *
 * A file has no type field, so no type schema and no schema-tier window; it is a record all the same. That
 * is the whole difference, and it is why there are two tuples.
 */
export const RECORD_TYPES = [...KNOWLEDGE_TYPES, 'file'] as const;

export type RecordType = typeof RECORD_TYPES[number];

/**
 * The five buckets, in the order the UI shows them. `file` last: it is the one with no schema tier above it.
 *
 * Derived from `KNOWLEDGE_TYPES` rather than listed, because a bucket IS a knowledge type plus `file` —
 * which is exactly what `TtlBucket` says in the type. Listed separately, a fifth kind would have a schema
 * tier and no retention window, and nothing would say so.
 */
export const TTL_BUCKETS: readonly TtlBucket[] = [...KNOWLEDGE_TYPES, 'file'];

/**
 * A space's windows as a full five-bucket map, widening the legacy scalar — so no component has to know which
 * shape it is looking at. `null` means "no window", which is also what an absent bucket means.
 */
export function recordTtlWindows(stored: number | RecordTtlWindows | undefined): Record<TtlBucket, number | null> {
  const ok = (v: unknown): number | null =>
    typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : null;
  const out = {} as Record<TtlBucket, number | null>;
  for (const b of TTL_BUCKETS) out[b] = typeof stored === 'number' ? ok(stored) : ok(stored?.[b]);
  return out;
}

export interface Space {
  id: string;
  label: string;
  builtIn?: boolean;
  /**
   * The first delete, wipe or rename of this space that is owed or running here (Q-535). Served to instance administrators ONLY, so its
   * absence means "not yours to see" and never "nothing stands": a view that shows nothing for absent is correct, one that says "none" is not.
   */
  actPending?: ActEntryView;
  folders?: string[];
  maxGiB?: number;
  /** Everything the space holds, which is what `maxGiB` limits: the sum of the four parts below. */
  usageGiB?: number;
  usageFilesGiB?: number;
  usageRecordsGiB?: number;
  /** Uploads that were begun and are not finished: their bytes are on the disk. */
  usageUploadsGiB?: number;
  /** The room the search vectors and text parts still to be computed will take. */
  usagePendingGiB?: number;
  /**
   * Why `usageGiB` is a FLOOR rather than a total, absent when it is a total.
   *
   * A directory the instance cannot read, or a store that did not say how much it holds, contributes nothing to the figure, which used to
   * make an unreadable space indistinguishable from an empty one — the bar read 0% against a quota that was being approached.
   */
  usageIncomplete?: string[];
  meta?: SpaceMeta;
  dupeRules?: DupeActionRule[];
  dupeMergeSurvivor?: 'older' | 'newer';
  dupeRulesOnInsert?: boolean;
  /**
   * This instance's answer to a write that names a top-level field its operation does not take (bundle-128). The server answers
   * `'refuse'` when set and leaves the key ABSENT for the default, `warn`, exactly as the neighbouring local settings do, so a form
   * reads absent as warn. Instance-local: it is not part of the space's meta and is not shared with a network.
   */
  unknownWriteFields?: 'refuse';
  /**
   * Auto-TTL (F10): the SPACE tier of `record > schema > space`. Absent/0 = no expiry.
   *
   * **Two shapes.** A bare number is the legacy setting and still means all five buckets; the object is per
   * bucket. Never read it directly for display — use `recordTtlWindows()`, which widens the scalar so the UI
   * never has to know which one it is looking at.
   */
  recordTtlDays?: number | RecordTtlWindows;
  /** Per-space document-extraction mode override (F11-c). Absent = inherit the instance default
   *  (Settings → Models). Local/operational, like dupe rules. */
  documentExtraction?: 'off' | 'ocr' | 'vlm' | 'repair' | 'auto';
  /** Per-space media-analysis level overrides. Absent = inherit the instance default (Settings → Models).
   *  Capped to the instance ceiling server-side. */
  imageAnalysis?: 'off' | 'caption' | 'recognition' | 'auto';
  audioAnalysis?: 'off' | 'on' | 'auto';
  videoAnalysis?: 'off' | 'audio' | 'full' | 'auto';
  textAnalysis?: 'off' | 'embed' | 'chunk' | 'auto';
  /** Vector-index build state for a newly created space (B1). 'building' while the
   *  Atlas indexes finish; absent means ready. Semantic recall waits for READY. */
  indexStatus?: 'building' | 'ready' | 'failed';
  /** With `indexStatus: 'building'`: nothing is being built, the search service is late and the space is waiting
   *  for it (`Q-113`). It clears by itself when the service answers; the badge must not animate as if work ran. */
  indexWaiting?: boolean;
  /** When the wait began (ISO-8601). Present with `indexWaiting`. */
  indexWaitingSince?: string;
  /** Networks this space belongs to (F8). Absent/empty when the space is in no
   *  network — the Brain chip shows the network indicator only when present. */
  networks?: { id: string; label: string; type: Network['type'] }[];
  /** Aggregate sync/governance status across this space's networks (F8), for the
   *  chip indicator. 'vote' = an open round affects it; 'degraded' = a peer has
   *  failed repeatedly (investigate); 'syncing' = a cycle is running; 'idle' =
   *  member, nothing active; 'incomplete' = a member does not carry this space, so
   *  it never reaches it. There is no true "fully synced" state (eventual sync). */
  networkStatus?: 'vote' | 'degraded' | 'syncing' | 'incomplete' | 'idle';
}

export type ValidationMode = 'off' | 'warn' | 'strict';

export type KnowledgeType = typeof KNOWLEDGE_TYPES[number];

export type { PropertySchema };

/**
 * One CEL rule of a type (F-46): `rule` is the expression over the record (`self.properties.age >= 0`), `message` the sentence a
 * refused write says. Stored in a map keyed by the rule's name, which is what a violation row's `rules.<name>` field names.
 */
export interface SchemaRule {
  rule: string;
  message: string;
}

/** A space-wide rule (`SpaceMeta.rules`): a type rule that also says which kinds of record it applies to; no `kinds` means every kind. */
export interface SpaceSchemaRule {
  rule: string;
  message: string;
  kinds?: KnowledgeType[];
}

export interface TypeSchema {
  /** Reference to a schema library entry. Format: `"library:<name>"`. */
  $ref?: string;
  /** What this TYPE is for, in the operator's own words. Free text, never parsed (`F-24`). */
  description?: string;
  namingPattern?: string;
  propertySchemas?: Record<string, PropertySchema>;
  /** How long records of this type are kept — the schema tier of **record > schema > space**. `days` deletes
   *  the record; `contentDays` (chrono only) drops the detail and the embedding but keeps the record. */
  retention?: { days?: number; contentDays?: number };
  /** Skip embedding this type — the schema tier of **record > schema > space**. Absent means NOT STATED and
   *  falls through to the space setting; it does not mean `false`. Turning it off does not backfill. */
  suppressEmbeddings?: boolean;
  /** CHRONO only — what a passed due moment MEANS for this type. Absent is today's behaviour (`overdue`);
   *  `nothing` returns the STORED status, for records of events that happened rather than deadlines. The
   *  schema tier of **schema > space**. Refused on the other three collections. */
  whenDuePasses?: 'overdue' | 'nothing';
  /** EDGE only — what kind of entity may sit at each end. Set by the type editor's end lists, and carried through a save. */
  endpoints?: { from?: string[]; to?: string[] };
  /** EDGE only — at most one edge with this label per subject. Set by the type editor's source-end check, and carried through a save. */
  functional?: boolean;
  /** CEL rules of this type, by name (F-46). A write that breaks one is a violation; replaced WITH the type, never merged into it. */
  rules?: Record<string, SchemaRule>;
}

/** An entry in the instance-level schema library. */
export interface SchemaLibraryEntry {
  name: string;
  knowledgeType: KnowledgeType;
  typeName: string;
  schema: Omit<TypeSchema, '$ref'>;
  description?: string;
  /** Optional group tag for organizing related entries into a named set. */
  schemaGroup?: string;
  published?: boolean;
  sourceUrl?: string;
  sourceCatalog?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SchemaCatalog {
  name: string;
  url: string;
  description?: string;
  createdAt: string;
  /** True if an access token is stored server-side for this catalog (token itself is never returned). */
  hasAccessToken?: boolean;
}

/** A single entry from a foreign catalog (public endpoint shape). */
export interface ForeignCatalogEntry {
  name: string;
  knowledgeType: KnowledgeType;
  typeName: string;
  description?: string;
  updatedAt: string;
  /** Present on full entry fetch, absent on index listing. */
  schema?: Omit<TypeSchema, '$ref'>;
}

export interface SpaceMeta {
  version?: number;
  purpose?: string;
  usageNotes?: string;
  validationMode?: ValidationMode;
  typeSchemas?: Partial<Record<KnowledgeType, Record<string, TypeSchema>>>;
  strictLinkage?: boolean;
  /** Space-wide default for skipping embeddings — the LOWEST of record > schema > space. Absent means `false`;
   *  suppression is opt-in. Any type schema that states a value overrides this. Turning it off does not
   *  backfill on its own — that is `POST /api/spaces/:id/reembed`. */
  suppressEmbeddings?: boolean;
  /** Space-wide default for what a passed chrono due moment means — the outer tier of schema > space.
   *  Absent is today's behaviour (`overdue`). Any chrono type schema that states a value overrides it. */
  whenDuePasses?: 'overdue' | 'nothing';
  /** Space-wide CEL rules, by name (F-46): each applies to the kinds it names, or to every kind. Replaced WHOLE by a write that sends the map. */
  rules?: Record<string, SpaceSchemaRule>;
  updatedAt?: string;
}

export interface SpaceMetaResponse extends SpaceMeta {
  spaceId: string;
  spaceName: string;
  stats: SpaceStats;
  /** The rules the server skips because they no longer compile, each by its place (`typeSchemas.<kind>.<type>.rules.<name>`, `meta.rules.<name>`). */
  invalidRules?: string[];
}

export interface SpacesResponse {
  spaces: Space[];
  /** Ids of pre-6.0 proxy spaces, reserved until an instance admin purges them; served to an admin only (`core/retired-space-ids.ts`). */
  retiredSpaceIds?: string[];
  /** The instance document-extraction ceiling — the highest mode any space may pick. 'auto' = no
   *  policy limit. Used to constrain the per-space extraction dropdown. */
  docExtractionCeiling?: 'off' | 'ocr' | 'vlm' | 'repair' | 'auto';
  /** The instance per-class media-analysis ceilings — the highest level any space may pick for each
   *  class. 'auto' = no policy limit. Used to constrain the per-space media pickers so they can't
   *  propose a level the runtime would silently cap. */
  mediaCeilings?: {
    image: 'off' | 'caption' | 'recognition' | 'auto';
    audio: 'off' | 'on' | 'auto';
    video: 'off' | 'audio' | 'full' | 'auto';
    text: 'off' | 'embed' | 'chunk' | 'auto';
  };
  storage?: {
    usageGiB: { files: number; brain: number; total: number };
    limits?: StorageLimits;
  };
}

/**
 * Instance storage quotas, as the server actually sends them.
 *
 * The previous shape — `{ totalLimitGiB, warnAtPercent }` — was **fiction**. The server has always sent
 * `{ total: { softLimitGiB, hardLimitGiB }, files: {...}, brain: {...} }`, so `limits.totalLimitGiB` was
 * permanently `undefined`, every `@if` guarding the quota UI was permanently false, and Settings →
 * Storage showed *no limit, no usage bar and no health pill* on an instance that had quotas configured.
 * It read exactly like "no quota set". Nothing failed, because reading a missing field is not an error.
 */
export interface StorageAreaLimit {
  softLimitGiB?: number;
  hardLimitGiB?: number;
}

export interface StorageLimits {
  total?: StorageAreaLimit;
  files?: StorageAreaLimit;
  brain?: StorageAreaLimit;
  /** Dotted paths pinned by an env var (`total.hardLimitGiB`), rendered read-only. */
  lockedByInfra?: string[];
}

export interface TokenRecord {
  id: string;
  name: string;
  createdAt: string;
  lastUsed?: string;
  /** The address of the last use (the server's `req.ip`): the last only, never a history; absent or null until first use. */
  lastUsedIp?: string | null;
  expiresAt?: string;
  spaces?: string[];
  admin: boolean;
  readOnly?: boolean;
  schemaLibrary?: boolean;
  /** Set on a token a peer syncs with: it is that peer's credential, not the operator's own tooling (the table marks it). */
  peerInstanceId?: string;
  /** On an AI connector's token: the id of the token whose holder approved it (a local field; the id may no longer resolve). */
  approvedByTokenId?: string;
  /**
   * This token's relationship to the second factor. Absent = `inherit` (follow the instance-wide switch),
   * which is what every existing token does. `exempt` skips MFA even when the switch is on — the automation
   * case, and a deliberate hole, so it is badged wherever the token is listed.
   */
  mfa?: 'inherit' | 'exempt' | 'required';
  /**
   * This token's own request quota per minute, as SET by an admin. Absent on most tokens, and absent means
   * inherit the instance value — never unlimited.
   */
  rateLimitPerMinute?: number;
  /**
   * The quota actually ENFORCED, resolved by the server from token, then instance env, then the default.
   *
   * Read this one to show an operator what applies. Showing only the field above would make "inherits 300"
   * and "inherits 50 because infra capped it" look identical — both blank — which is the absent-versus-
   * not-checked ambiguity this product keeps having to fix.
   */
  rateLimitEffective?: number;
  /**
   * The per-space rights matrix, when the server has one for this token.
   *
   * Optional because OIDC-derived records never pass through the config backfill that derives it. A missing
   * matrix means "not known here", not "reaches nothing" — the glyph is omitted rather than drawn empty.
   */
  rights?: {
    instanceAdmin: boolean;
    createSpaces: boolean;
    floor: Record<string, 'none' | 'read' | 'write' | 'admin'> | null;
    perSpace: Record<string, Record<string, 'none' | 'read' | 'write' | 'admin'>>;
    /**
     * Spaces this token administers outright — a real grant since 5.0, not four rungs read together.
     *
     * Optional: a matrix minted before it existed has no such key, and an absent one grants nothing.
     */
    spaceAdmin?: { floor: boolean; spaces: string[] };
  };
}

export interface Fact {
  /** The id of the record this row is an unresolved version of (Q-624): set on a fork row only, which Review's Forks section decides. */
  forkOf?: string;
  _id: string;
  fact: string;
  type?: string;
  tags?: string[];
  linkEntities?: string[];
  description?: string;
  properties?: Record<string, string | number | boolean>;
  /**
   * The record is no longer true.
   *
   * Only ever `true`; absent and `false` both mean current. It does NOT mean hidden — a superseded
   * record keeps its vector, still ranks and still comes back, so hiding it in a view would restate a
   * decision the server deliberately did not make. Show it marked.
   */
  superseded?: boolean;
  createdAt: string;
  /**
   * Set on every write, by the server, always — and it was missing from this interface.
   *
   * `ChronoEntry` declared it and these three did not, so any client code that wanted it had to cast. The
   * server's `FactDoc`/`EntityDoc`/`EdgeDoc` all declare it REQUIRED, which is the shape the API returns:
   * one rule, two declarations, and the weaker one on the side that reads the response.
   */
  updatedAt: string;
  seq: number;
  author?: { instanceId: string };
  /** The schema version the record was last saved under (04-brain-api.md); absent on a record with no stamp. */
  schemaFingerprint?: string;
}

export interface Entity {
  /** The id of the record this row is an unresolved version of (Q-624): set on a fork row only, which Review's Forks section decides. */
  forkOf?: string;
  _id: string;
  name: string;
  type?: string;
  tags?: string[];
  description?: string;
  properties?: Record<string, string | number | boolean>;
  /**
   * The record is no longer true.
   *
   * Only ever `true`; absent and `false` both mean current. It does NOT mean hidden — a superseded
   * record keeps its vector, still ranks and still comes back, so hiding it in a view would restate a
   * decision the server deliberately did not make. Show it marked.
   */
  superseded?: boolean;
  createdAt: string;
  /**
   * Set on every write, by the server, always — and it was missing from this interface.
   *
   * `ChronoEntry` declared it and these three did not, so any client code that wanted it had to cast. The
   * server's `FactDoc`/`EntityDoc`/`EdgeDoc` all declare it REQUIRED, which is the shape the API returns:
   * one rule, two declarations, and the weaker one on the side that reads the response.
   */
  updatedAt: string;
  /** The record's sync sequence number, set by the server on every write. */
  seq?: number;
  /** The schema version the record was last saved under (04-brain-api.md); absent on a record with no stamp. */
  schemaFingerprint?: string;
}

export interface Edge {
  /** The id of the record this row is an unresolved version of (Q-624): set on a fork row only, which Review's Forks section decides. */
  forkOf?: string;
  _id: string;
  from: string;
  fromName?: string;
  to: string;
  toName?: string;
  label: string;
  type?: string;
  weight?: number;
  tags?: string[];
  description?: string;
  properties?: Record<string, string | number | boolean>;
  /**
   * The record is no longer true.
   *
   * Only ever `true`; absent and `false` both mean current. It does NOT mean hidden — a superseded
   * record keeps its vector, still ranks and still comes back, so hiding it in a view would restate a
   * decision the server deliberately did not make. Show it marked.
   */
  superseded?: boolean;
  createdAt: string;
  /**
   * Set on every write, by the server, always — and it was missing from this interface.
   *
   * `ChronoEntry` declared it and these three did not, so any client code that wanted it had to cast. The
   * server's `FactDoc`/`EntityDoc`/`EdgeDoc` all declare it REQUIRED, which is the shape the API returns:
   * one rule, two declarations, and the weaker one on the side that reads the response.
   */
  updatedAt: string;
  /** The record's sync sequence number, set by the server on every write. */
  seq?: number;
  /** The schema version the record was last saved under (04-brain-api.md); absent on a record with no stamp. */
  schemaFingerprint?: string;
}

export type ChronoType = 'event' | 'deadline' | 'plan' | 'prediction' | 'milestone';
export type ChronoStatus = 'upcoming' | 'active' | 'completed' | 'overdue' | 'cancelled';

export interface ChronoEntry {
  /** The id of the record this row is an unresolved version of (Q-624): set on a fork row only, which Review's Forks section decides. */
  forkOf?: string;
  _id: string;
  spaceId: string;
  title: string;
  description?: string;
  type: ChronoType;
  startsAt: string;
  endsAt?: string;
  status: ChronoStatus;
  confidence?: number;
  tags: string[];
  linkEntities: string[];
  linkFacts: string[];
  properties?: Record<string, string | number | boolean>;
  recurrence?: { freq: string; interval?: number; until?: string };
  author: { instanceId: string; instanceLabel: string };
  /**
   * The record is no longer true.
   *
   * Only ever `true`; absent and `false` both mean current. It does NOT mean hidden — a superseded
   * record keeps its vector, still ranks and still comes back, so hiding it in a view would restate a
   * decision the server deliberately did not make. Show it marked.
   */
  superseded?: boolean;
  createdAt: string;
  updatedAt: string;
  seq: number;
  /** The schema version the record was last saved under (04-brain-api.md); absent on a record with no stamp. */
  schemaFingerprint?: string;
}

/** Embedding-job backlog for a space (F9 Overview embedding-queue panel). */
export interface EmbeddingQueue {
  pending: number;
  processing: number;
  complete: number;
  failed: number;
  failedSample: { path: string; lastError: string | null }[];
  /** Every failure grouped by reason, most common first. Optional so an older server still parses. */
  failedByReason?: { reason: string | null; count: number }[];
}

/** One token that can reach a space (F9 Overview token-access matrix). Minimal, non-secret fields only. */
export interface TokenAccessEntry {
  name: string;
  level: 'admin' | 'readOnly' | 'full';
  /** True when the token has no space allow-list — it reaches every space, not just this one. */
  allSpaces: boolean;
  /** True when the token belongs to a network peer (inbound sync), for distinct labelling. */
  peer: boolean;
  expiresAt: string | null;
}

export interface SpaceStats {
  spaceId: string;
  facts: number;
  entities: number;
  edges: number;
  chrono: number;
  files: number;
  needsReindex?: boolean;
  /** Records stored and not searchable YET, which the server answers beside the counts. */
  embedQueue?: { pending: number; processing: number; failed: number };
}

/**
 * One space's usage over a window — `stats` says how much is IN a space, this says whether anyone is getting
 * anything OUT of it.
 *
 * `recall` and `answered` are meant to be read together, and that is the whole reason the endpoint exists: 380
 * queries against 41 answers is not a popular space, it is a space people keep failing to get an answer out
 * of, and a call count alone cannot tell the two apart.
 */
export interface SpaceActivity {
  space: string;
  /** All classes: recall, reads, writes and file traffic. */
  calls: number;
  recall: number;
  /** Recalls that came back with at least one result. */
  answered: number;
  /** Answered recalls whose best hit had a similarity: what `meanTopScore` is the mean of. A server older than the field sends none, and there it is `answered`. */
  scored?: number;
  writes: number;
  /** Mean across all call classes, or null when the window had no calls (never NaN). */
  meanMs: number | null;
  maxMs: number;
  /** Calls slower than a second — offered instead of a percentile, which stored means cannot support. */
  over1s: number;
  /** Mean best-hit similarity over the `scored` recalls, or null when none were. Never 0-for-none. */
  meanTopScore: number | null;
  lastUsedAt: string | null;
}

export interface SpaceActivityResponse {
  spaceId: string;
  hours: number;
  /** One row per member space — a proxy space reports its members. */
  spaces: SpaceActivity[];
}

/**
 * One completeness finding. The score is the weighted roll-up of these — the checks are the primitive,
 * because a percentage nobody can decompose is a number nobody can act on.
 */
export interface CompletenessCheck {
  id: string;
  severity: 'info' | 'warn';
  scope: string;
  /** How many checked things are missing or wrong. */
  affected: number;
  /** How many things were checked. Always `> 0` — a check that did not apply is simply absent. */
  total: number;
  weight: number;
  earned: number;
  sample: string[];
  /**
   * Where the affected records are, or `null` for a finding about the space itself.
   *
   * Narrower than `BrainCollection`: this value opens a TAB, and the two lists stopped being the same five
   * members when link records arrived. A link has no tab and will not get one — it is derived from an array
   * on another record, so a "go and fix these" button pointing at it would open nothing.
   *
   * Spelled as the exclusion rather than imported from `brain-tabs.ts`, which is where that decision lives:
   * a type in `core/` must not depend on a page. This is the MIRROR of the server's own narrowing in
   * `spaces/completeness.ts`, written the same way, and the components' `output<CollectionTab>()` is what
   * catches it if the two ever stop lining up.
   */
  targetTab: Exclude<BrainCollection, 'links'> | null;
}

export interface CompletenessReport {
  spaceId: string;
  /** `null` when no check applied — a brand-new space is not "0 % complete". */
  score: number | null;
  /** Only checks that applied. A question this space cannot be asked is not one it failed. */
  checks: CompletenessCheck[];
  truncated: boolean;
}

/**
 * Every collection a space's knowledge lives in — the client's mirror of `BRAIN_COLLECTIONS`.
 *
 * A tuple for the same reason the type lists are: a template that renders one option per collection needs
 * the values. The Brain's TABS are a different set and live in `brain-tabs.ts`, which says so.
 */
export const BRAIN_COLLECTIONS = ['facts', 'entities', 'edges', 'chrono', 'files', 'links'] as const;

/*
 * `links` is the sixth, and it is a COLLECTION only.
 *
 * A link record carries a `label` that reads like the 4.x field its class replaced — `fact.entityIds`,
 * `chrono.memoryIds` and their siblings, frozen because the label is part of the link's id. It is queryable and
 * countable; it has no tab of its own, no write door of its own, and never appears in a meaning-ranked
 * search. `brain-tabs.ts` holds that decision.
 */

export type BrainCollection = typeof BRAIN_COLLECTIONS[number];

export type QueryCollection = BrainCollection;

export interface QueryResult {
  results: Record<string, unknown>[];
  collection: QueryCollection;
  count: number;
}

export type WipeCollectionType = BrainCollection;

// `ReembedResult`, and the reindex run's status, live in `embed-ops.types.ts`: what the two ways of making a space's
// vectors again report, side by side, outside this frozen file.

export type RecallKnowledgeType = 'fact' | 'entity' | 'edge' | 'chrono' | 'file';

/** One recall hit, the ranking beside the record — see `recall-hit.ts`, and the same hit under the older name. */
export type { RecallHit };
export type RecallResult = RecallHit;

// The graph half lives in `recall-graph-report.ts` — its own module because this file is frozen by the
// god-file ratchet, whose instruction is to put new behaviour BESIDE a large file rather than inside it. The
// spill half (`remainder`'s shape, `spillRefused`) lives in `read-spill.ts` for the same reason.
export interface RecallResponse extends RecallGraphReport, SpillReport {
  results: RecallResult[];
  /** The number of MATCHES. Traversed nodes are nested inside a result, never counted here. */
  count: number;
  /**
   * How many matches are in `results` — `results.length`, said rather than counted.
   *
   * ## The four fields below are on EVERY recall response, and this file used to declare none of them
   *
   * The byte budget bounds a response by size: what fits comes back as the longest PREFIX of the ranked
   * matches, every record whole, and `nextSkip` says where to continue from. A match is counted together
   * with its whole `_graph` subtree, so a deeper expansion means fewer matches fit — they are absent, not
   * shortened. That is server behaviour the
   * client has always received and never typed, so a component had no way to know an answer was cut — the
   * previous shape returned three records and nothing here said why.
   *
   * **Typed here without a consumer, deliberately.** Nothing in the client reads them yet and the search UI
   * still shows a truncated answer as if it were the whole one. That is a real gap and it is tracked as its
   * own item rather than smuggled in here, because surfacing it means a notice plus three locale files
   * (`en`, `de`, `pl`) and a `maxBytes` control in the advanced panel. Typing the fields is what makes the
   * gap visible to whoever picks that up.
   */
  returned?: number;
  /** True when at least one match did not fit the budget. Present whether it bit or not — never interpret an absence. */
  truncated?: boolean;
  /** The CHARACTER ceiling that was applied, after `maxChars`/`maxTokens` resolution. */
  budgetChars?: number;
  /**
   * The BYTE ceiling that was applied, or `null` when the caller asked for none.
   *
   * Until 3.7 this was the only ceiling and it counted characters while calling them bytes — the same
   * number for English and about a quarter under for German or Polish. Both units exist now, and null
   * here means unasked-for rather than unknown.
   */
  budgetBytes?: number | null;
  /** Serialised size of `results`, in characters. */
  charsReturned?: number;
  /** Serialised size of `results`, in real UTF-8 bytes. */
  bytesReturned?: number;
  /**
   * Where to continue from. Present exactly when `truncated` is true — send it back as `skip`.
   *
   * Stated rather than derivable. `skip + returned` is arithmetic a caller can get wrong, particularly on the
   * second page where `skip` was already non-zero.
   */
  nextSkip?: number;
  /**
   * The matches that did NOT fit, kept for the caller's own token (see `read-spill.ts`) — present only when
   * the request asked for it with `remainderDump: true`, the answer truncated, and the spill was not refused
   * (`spillRefused` then says why).
   *
   * A continuation, not a copy: the records in `results` are not repeated in the spill.
   */
  remainder?: ResultSpillLink;
  /** Present only when `traverse > 0` was asked for. */
  traverseDepth?: number;
  /**
   * The moment the expansion read (Q-878): the instant, the one sent or now when none was, to send back as `traverse.asOf` for the next
   * page. Present only with `traverse > 0`; absent under `validity: 'any'` and when a window was sent (`traverseValidBetween`).
   */
  traverseAsOf?: string;
  /** The window the expansion read, its end read as an end (Q-878), when one was sent. Present only with `traverse > 0`. */
  traverseValidBetween?: [string, string];
  /** How many traversed nodes the `_graph` trees hold in total. Present only with `traverse > 0`. */
  /**
   * Present only when something degraded: a timeout, a rerank that was skipped or did not answer, a filtered answer
   * that could not be completed, or a collection whose vector index is being built or refused (`index_not_ready`,
   * `index_unavailable`). The server's `DEGRADED_REASONS` is the set, and it grows: treat an unknown reason as degraded.
   */
  degraded?: string[];
}

export interface WipeResult {
  facts: number;
  entities: number;
  edges: number;
  chrono: number;
  files: number;
  /**
   * Link records. Usually the largest number, and not a separate thing to clean up.
   *
   * A link is one mention of one record by another, so a space whose facts name entities holds one per
   * mention. A partial wipe that clears `facts` alone leaves those links pointing at records that are
   * gone — `WipeCollectionType` derives from the collection list, so `'links'` is already selectable.
   */
  links: number;
}

export interface FileEntry {
  name: string;
  /** Files: byte size. Directories: recursive sum of the files beneath them. */
  size: number;
  isFile: boolean;
  isDirectory: boolean;
  modified: string;
  // ── Joined from the file's metadata record (files only) — for the merged Files list ──
  embeddingStatus?: 'pending' | 'processing' | 'complete' | 'partial' | 'failed' | 'skipped' | 'disabled';
  tags?: string[];
  /** Live stage of this file's media job — present only while it is in flight and has reported a step. */
  progress?: { step: string; steps: string[]; done?: number; total?: number };
  /** ISO8601 of the job's last report, so a wedged job does not look like a working one. */
  progressAt?: string | null;
}

/**
 * One directory listing as the Files page reads it. `metadataIncomplete` is present only when the server could not read some member
 * space's file records (a closed vocabulary of reasons, for the log and the tests; the page says one sentence): the entries are then
 * listed without their status, tags and folder sizes, which is not the same as "nothing processed yet".
 */
export interface FileListing {
  entries: FileEntry[];
  metadataIncomplete?: string[];
}

/**
 * What retrieval actually sees for one converted file (the Extract tab).
 *
 * Not new data: every field is a record conversion already wrote. It exists as one shape because the three
 * parts are only meaningful together, and because deciding that "a chunk is a record with a chunkIndex" is
 * server knowledge, not something a UI should carry.
 */
export interface FileExtract {
  path: string;
  embeddingStatus?: string | null;
  conversionError?: string | null;
  description?: string | null;
  descriptionSource?: 'generated' | 'extracted' | null;
  excerpt?: string | null;
  /** The `_converted/<id>.md` sidecar. Absent for formats that need no conversion (.md/.txt). */
  /** `unreadable` carries the reason when the sidecar exists but cannot be decrypted (F-43). */
  converted?: { path: string; markdown: string; truncated: boolean; sizeBytes: number; unreadable?: string;
    /** Q-128: the window's start, the document's length and where the next window starts (whole paragraphs). */
    markdownSkip?: number; markdownChars?: number; markdownNextSkip?: number; budgetBoundBy?: string[] } | null;
  /** Q-128: the image list's own page. */
  imagesTotal?: number;
  imagesTruncated?: boolean;
  imagesNextSkip?: number;
  chunks: Array<{
    id: string;
    index: number | null;
    headingText: string | null;
    content: string;
    /** Audio/video chunks carry their position in the recording; documents carry heading provenance. */
    chunkOffsetMs: number | null;
    chunkDurationMs: number | null;
    embeddingStatus?: string | null;
  }>;
  /** Total across all pages — `chunks` is one page of `limit`/`skip`. */
  chunkTotal: number;
  limit: number;
  skip: number;
  images: Array<{
    path: string;
    description: string | null;
    descriptionSource: 'generated' | 'extracted' | null;
    sizeBytes: number;
    embeddingStatus?: string | null;
  }>;
}

export interface FileMeta {
  _id: string;
  spaceId: string;
  path: string;
  description?: string;
  /** Where an instance-written `description` came from. Absent when a person wrote it. */
  descriptionSource?: 'generated' | 'extracted';
  /** A converted document's own opening prose — kept whatever the description says, and embedded. */
  excerpt?: string;
  tags: string[];
  linkEntities?: string[];
  linkChronos?: string[];
  linkFacts?: string[];
  properties?: Record<string, string | number | boolean>;
  sizeBytes: number;
  createdAt: string;
  updatedAt: string;
  /** Async embedding lifecycle status (text documents and media files).
   *  "pending" → queued; "processing" → being embedded; "complete" → done;
   *  "partial" → stored but some chunks failed to embed (retry-eligible);
   *  "failed" → all retries exhausted; "skipped" → this instance does not analyse the file (a media class or the documents
   *  turned off for the space, a media file over the size cap, or an extension nothing converts);
   *  "disabled" → an older release's blanket off, no longer written but still shown. */
  embeddingStatus?: 'pending' | 'processing' | 'complete' | 'partial' | 'failed' | 'skipped' | 'disabled';
  /** The running stage and this document's full route, joined from its media job while it is in
   *  flight (absent once the job finishes, and while a claimed job has not reported a step yet). */
  progress?: { step: string; steps: string[]; done?: number; total?: number };
  /** ISO8601 of the job's last report — lets the UI tell "working" from "wedged". */
  progressAt?: string | null;
  /** Why the analysis failed when embeddingStatus is "failed"; with "complete", what it left out (a picture too large to be searched for faces). */
  mediaJobError?: string;
  chunkCount?: number;
  /** For a converted binary document: the id of its `_converted/<id>.md` record. Its presence is one of
   *  the three signals that this file has an extract worth showing. */
  convertedFileId?: string;
  /** Detected media class for the original file — set on image/audio/video uploads. */
  mediaType?: 'image' | 'audio' | 'video';
  /** Set when the file was deleted but its metadata was retained (softDeleteFileMeta):
   *  ISO8601 deletion timestamp. Such records show a "deleted" badge and can be purged. */
  deletedAt?: string;
}

export interface UploadProgress {
  percent: number;
  done: boolean;
}

export interface Network {
  id: string;
  label: string;
  type: 'closed' | 'democratic' | 'club' | 'braintree' | 'pubsub';
  spaces: string[];
  spaceMap?: Record<string, string>;
  members: NetworkMember[];
  votingDeadlineHours?: number;
  syncSchedule?: string;
  merkle?: boolean;
  /** What THIS instance is in the network, and which members that role acts on (F-38.1). */
  myRole?: import('./network-role.types').NetworkRole;
  /** Spaces an upstream announced that were not adopted here, each with why (S-9); the operator accepts or dismisses them. */
  pendingSpaces?: { networkId: string; localId: string; why: string; from: string; at: string }[];
  /** Club only: members a peer introduced that this instance is still connecting to (Q-135), with why if it failed. */
  introductions?: { instanceId: string; label: string; url: string; introducedBy: string; introducedAt: string; lastAttemptAt?: string; lastError?: string; needsApproval?: boolean }[];
  /** Served to every reader: would THIS instance's own yes alone carry a deletion or wipe of a space here (true), or does it open a vote (false)? */
  ownYesCarries?: boolean;
  /**
   * The deletions and wipes this instance still owes the network (Q-535). Served to instance administrators ONLY: absent is "not yours to
   * see", never "none owed" (an empty array is "none owed").
   */
  owedSpaceActs?: OwedSpaceAct[];
  /**
   * The re-reads some member still owes this network, one entry per member and space (bundle-81, decision 39): `owed` is a space still to
   * come, `catching` the space being read now. Served to instance administrators ONLY, beside `owedSpaceActs`: absent is "not yours to
   * see", an empty array is "none owed".
   */
  rereadOwed?: RereadOwedEntry[];
  /** What each of the network's spaces holds, in records, for the re-read estimate (decision 42). Administrators only, like `rereadOwed`. */
  spaceRecordCounts?: Record<string, number>;
}

/** A member's re-read of one space of a network, as the administrator's view lists it. */
export interface RereadOwedEntry {
  instanceId: string;
  space: string;
  state: 'owed' | 'catching';
}

export interface NetworkMember {
  instanceId: string;
  label: string;
  /** The peer's base URL. */
  url: string;
  /** This instance's link to the peer: `push` sends to it, `pull` receives from it, `both` does both. */
  direction?: 'both' | 'push' | 'pull';
  /** ISO8601 of the last SUCCESSFUL sync with this member (absent = never synced yet). */
  lastSyncAt?: string;
  /** Consecutive sync cycles in which the PEER did not answer, since a cycle in which it did (0/absent = healthy). */
  consecutiveFailures?: number;
  /** Consecutive sync cycles in which THIS instance's own database failed while landing what the peer sent (0/absent = none). Stored with the member, beside consecutiveFailures. */
  consecutiveLocalFaults?: number;
  /** The spaces this member declined, by the network's ids: it left them, or (see `declineReasons`) does not carry them. Absent when none. */
  declinedSpaces?: string[];
  /** Per declined space, why: `not-carried`, `waiting` (not accepted there yet) or `unknown`, and since when. No entry means the member left it. */
  declineReasons?: Record<string, { reason: string; since: string; askedAt?: string }>;
  /** The version this peer last reported over gossip; absent if it never has. */
  version?: string;
  /** Why this peer is refused on version grounds, or absent when it is fine. The SENTENCE, not a
   *  boolean — from the same function the engine logs, so the two cannot drift. */
  belowFloor?: string | null;
}

// The invite bundle's shape lives with the codec that reads it — `core/invite-code.ts`.
export type { InviteBundle } from './invite-code';

// A vote round as the pages read it lives with the server's shape and the translation between them — `core/vote-round-view.ts`.
export type { VoteRound } from './vote-round-view';

/** How a round ended, as this instance read it. `ended` is the client's own word for a round recorded without a reason. */
export type VoteOutcome = 'passed' | 'vetoed' | 'expired';
export type VoteOutcomeLabel = VoteOutcome | 'ended';

/** One entry of `GET /api/networks/:id/vote-outcomes` — a round that concluded, kept by this instance. */
export interface VoteOutcomeEntry {
  roundId: string;
  type: string;
  space?: string;
  subjectLabel?: string;
  openedAt?: string;
  deadline?: string;
  /** Absent on a round that concluded before outcomes were recorded. */
  concludedAt?: string;
  outcome: string;
  yes?: number;
  veto?: number;
  eligible?: number;
  summary?: string;
}

/** The authored metadata a file row had when a peer's copy displaced it at an equal version (`MetadataConflictDoc.losing`). */
export interface LosingFileMetadata {
  description?: string;
  descriptionSource?: string;
  tags?: string[];
  properties?: Record<string, string | number | boolean>;
  suppressEmbeddings?: boolean;
}

export interface ConflictRecord {
  id: string;
  spaceId: string;
  originalPath: string;
  /**
   * `'copy'`: a peer's copy of the file, kept beside it under `conflictPath`. `'metadata'` (Q-426): metadata of the file that lost an equal-version tie, held in
   * `losing`, with the metadata that stands now in `current` (absent when the file is gone). A record from before the field existed is a copy.
   */
  kind?: 'copy' | 'metadata';
  /** A copy's conflict path: a metadata conflict has no copy of the file, so none. */
  conflictPath?: string;
  losing?: LosingFileMetadata;
  current?: LosingFileMetadata;
  seq?: number;
  detectedAt: string;
  peerInstanceId: string;
  peerInstanceLabel: string;
  /** The copies one row stands for (Q-83): the newest in `conflictPath` and the older ones. 1 when absent (a record from before). */
  copies?: number;
  /** The network the newest copy came through, and its label (Q-84): both null when unknown or not one the caller may see. */
  networkId?: string | null;
  networkLabel?: string | null;
  /** Get only: the copies before the newest, newest first. */
  olderCopies?: ConflictOlderCopy[];
  /** Get only, and only with the files right (Q-85): the local file and the newest incoming copy. */
  original?: ConflictFileFacts;
  incoming?: ConflictFileFacts;
}

/** A copy a row stands for besides the newest. */
export interface ConflictOlderCopy { path: string; detectedAt: string; size?: number; sha256?: string }

/** What the server read of one side of a copy conflict; size, hash and time are `null` where it does not know them (a file that does not exist, or no size recorded). */
export interface ConflictFileFacts { exists: boolean; size: number | null; sha256: string | null; modifiedAt: string | null }

/** An older copy a resolve could not handle: it stays on the record, and the answer is `partial`. */
export interface ConflictOlderFailure { path: string; error: string; code?: string; status?: number }

/** A resolve's answer: `partial` when the newest copy was handled and some older ones were not. */
export interface ConflictResolveAnswer { status: 'resolved' | 'partial'; resolved?: string; olderFailed?: ConflictOlderFailure[] }

/** One conflict a bulk resolve could not resolve: the record, and the answer a single resolve would have given for it. */
export interface BulkConflictFailure {
  id: string;
  /** The server's own sentence: shown only for a `code` this client has no words for. */
  error: string;
  code?: string;
  status?: number;
  /** The path the answer is about (the conflict's own path unless the refusal names another). */
  path?: string;
}

export interface DupeActionRule {
  minScore: number;
  action: 'flag' | 'automerge' | 'notify';
  types?: string[];
  webhookUrl?: string;
}

/**
 * One contradiction candidate. Mirrors DuplicateRecord, except that where a duplicate has a similarity
 * `score`, a contradiction has a `basis` — and the two bases are not equally strong, so the UI must not
 * flatten them into one number.
 */
export interface ContradictionRecord {
  id: string;
  spaceId: string;
  type: string;
  aId: string;
  aSummary: string;
  bId: string;
  bSummary: string;
  /** `structured-field` = deterministic (the records set one single-valued property to two values, listed
   *  in `fields`). `nli` = an entailment model's verdict, and `confidence` is its score. */
  basis: 'structured-field' | 'nli';
  confidence: number;
  /** The disagreeing properties — present only for a `structured-field` basis. */
  fields?: { key: string; aValue: string | number | boolean; bValue: string | number | boolean }[];
  /**
   * The judged text was long enough that the model's window probably cut it, so this verdict may describe
   * the OPENING of a record rather than the record. A proxy, not a measurement — absent means "not long
   * enough to worry about", never "the whole text was read".
   */
  truncated?: true;
  status: 'open' | 'dismissed' | 'resolved';
  /**
   * `edited` = a record was corrected; `linked` = a contradicts/supersedes edge was drawn by hand;
   * `superseded` = the reviewer picked a winner and the system acted on it (see `supersededId`).
   */
  resolution?: 'edited' | 'linked' | 'superseded';
  /** The record the reviewer judged out of date. Present only for `superseded`. Nothing was deleted. */
  supersededId?: string;
  /** Who settled it, as the token's name. A judgement call needs an attributable decider. */
  resolvedBy?: string;
  /** What the resolve that closed it could not do as asked (a refused link, a record gone): kept on the finding. */
  notes?: ContradictionResolveNote[];
  /**
   * A resolve has claimed this pair and not closed it: in flight, or stopped part-way. While it stands every OTHER choice is
   * refused `409 resolvedOtherwise`; the same choice finishes it, a dismiss or reopen releases it, and after ten minutes
   * another choice may take it over.
   */
  resolving?: { resolution: 'edited' | 'linked' | 'superseded'; winner?: 'a' | 'b'; at: string; wrote?: { edgeId?: string; markedId?: string } };
  detectedAt: string;
  updatedAt: string;
}

/**
 * One outcome of a contradiction resolve a reviewer must not be left to assume (`Q-442`). The client says it in its own
 * words, from the key for `code` with `label` and `rule` filled in; `detail` is the server's English sentence, shown only
 * as a disclosure under it. A code this client does not know falls back to `detail`.
 *
 *   `linkRefused`         the space's edge schema refused the `supersedes` link; the decision was kept and the loser marked
 *   `winnerGone`          the record kept no longer exists, so no link was drawn
 *   `loserGone`           the record judged stale no longer exists: nothing marked, no link
 *   `edgePairUnlinkable`  the pair are edges, which cannot be the ends of an edge
 *   `oppositeChoiceUndone` an unfinished resolve of the pair had something it wrote taken back (its edge, its mark: `detail`)
 *   `markKept`            a mark that unfinished resolve set was kept, because another resolved pair relies on it
 */
export interface ContradictionResolveNote {
  code: string;
  detail: string;
  label?: string;
  rule?: string;
}

export interface DuplicateRecord {
  id: string;
  spaceId: string;
  type: string;
  aId: string;
  aSummary: string;
  bId: string;
  bSummary: string;
  score: number;
  status: 'open' | 'dismissed' | 'resolved';
  resolution?: 'merged' | 'notified';
  detectedAt: string;
  updatedAt: string;
}

/**
 * What a sync cycle moved, per replicated family (`pulled` / `pushed` of a history row). `files` is the number of FILES moved, not bytes.
 * The family keys after `edges` are optional: a row written before they were counted lacks them, and a client reads each `?? 0`. A key this
 * client does not know is a count too (the server may add a family), so the type is open.
 */
export interface SyncCounts {
  facts: number;
  entities: number;
  edges: number;
  files: number;
  chrono?: number;
  links?: number;
  filemeta?: number;
  [family: string]: number | undefined;
}

/** A space members declined in a cycle; `reasons` says why per instance id, and a member without one left the space. */
export interface SyncDeclinedSpace { spaceId: string; members: string[]; reasons?: Record<string, string> }

export interface SyncHistoryRecord {
  _id: string;
  networkId: string;
  triggeredAt: string;
  completedAt: string;
  /** The cycle's one verdict word (the same one the metric and a waited sync answer carry). A word this client does not know is not-success. */
  status: 'success' | 'partial' | 'failed' | 'refused' | (string & {});
  pulled: SyncCounts;
  pushed: SyncCounts;
  errors?: string[];
  /** The spaces members declined. Absent when none. */
  declined?: SyncDeclinedSpace[];
}

/** One optional component's liveness, from GET /api/about/health. */
export interface ComponentHealth {
  id: string;
  label: string;
  /** Whether this instance is set up to use it at all. */
  configured: boolean;
  /** Reachability. null = not configured, or no probe available — absence of a check, not a failure. */
  reachable: boolean | null;
  /** What breaks while it is down. */
  impact: string;
}

/** Instance component liveness. REPORTING only — never gates readiness. */
export interface HealthSummary {
  level: 'ok' | 'degraded' | 'unknown';
  components: ComponentHealth[];
  down: string[];
}

export interface AboutInfo {
  instanceId: string;
  instanceLabel: string;
  version: string;
  uptime: string;
  mongoVersion: string;
  diskInfo: { total: number; used: number; available: number; dataUsed: number };
  publicUrl?: string;
}

export interface LocalAgentStatus {
  configured: boolean;
  reachable: boolean;
  canExecute: boolean;
  message?: string;
}

export interface LocalAgentEnableNetworksResult {
  ok: boolean;
  publicUrl?: string;
  message?: string;
  steps?: string[];
}

export interface LocalAgentBootstrapResult {
  ok: boolean;
  message?: string;
}

// ── Audit log types ──────────────────────────────────────────────────────────

export interface AuditLogEntry {
  _id: string;
  timestamp: string;
  /**
   * The `X-Request-Id` of the request that produced this entry — the value that joins this row to the server log
   * lines the same request wrote.
   *
   * **Absent means "written before this field existed", never "no request"** — every audit entry has a request
   * behind it, so the UI has to say which rather than rendering a blank that reads as an answer. Same rule as
   * `changes` below.
   */
  requestId?: string;
  tokenId: string | null;
  tokenLabel: string | null;
  authMethod: 'pat' | 'oidc' | null;
  oidcSubject: string | null;
  ip: string;
  method: string;
  path: string;
  spaceId: string | null;
  operation: string;
  status: number;
  entryId: string | null;
  durationMs: number;
  /**
   * Field values this request changed, for operations that record them.
   *
   * **Absent means "not recorded", never "nothing changed"** — only explicitly allowlisted operations and
   * fields are captured, so that an audited route can never leak a credential into the log. Present but
   * empty does not occur: the server omits the field rather than writing `[]`.
   */
  changes?: { field: string; from?: string | number | boolean | null; to?: string | number | boolean | null }[];
}

export interface AuditLogResponse {
  entries: AuditLogEntry[];
  total: number;
  hasMore: boolean;
  retentionDays?: number;
}

export interface AuditLogParams {
  after?: string;
  before?: string;
  /** Exact request id — one row, matched exactly. A partial match would return somebody else's request. */
  requestId?: string;
  tokenId?: string;
  oidcSubject?: string;
  spaceId?: string;
  operation?: string;
  status?: number;
  ip?: string;
  limit?: number;
  offset?: number;
}

// ── Backup config ─────────────────────────────────────────────────────────────

export interface BackupConfigData {
  schedule?: string;
  /**
   * Encrypt every record line in a backup with the instance's master secret.
   *
   * **Absent means plaintext** — that is the default, and it is why this is optional rather than a boolean the
   * UI always writes: turning the toggle off removes the key instead of writing `false`, so an untouched
   * `backup.json` stays byte-identical and "absent === plaintext" is the single source of truth on both sides.
   *
   * There is no matching option on restore: an encrypted backup is detected per line, so an operator never has
   * to remember how one was written.
   */
  encrypt?: boolean;
  retention?: { keepLocal?: number };
  offsite?: { destPath: string; retention?: { keepCount?: number } };
}

// ── Webhooks (C1) ─────────────────────────────────────────────────────────────
// The types live in `./webhook.types` (the events come from the server's catalogue); re-exported so an importer of this file is unaffected.
export type { WebhookEventType, WebhookSubscription, WebhookUpsert, WebhookDelivery } from './webhook.types';

// ── ER model ─────────────────────────────────────────────────────────────────
// The types live in `./er-model.types`; re-exported so an importer of this file is unaffected.
export type { ErProperty, ErEntityType, ErRelationship, ErModel } from './er-model.types';
