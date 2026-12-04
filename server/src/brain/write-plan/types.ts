/**
 * What a create/converge write DECIDES, separated from what it WRITES (`Q-99` part 3).
 *
 * ## Why the split exists
 *
 * A fact, entity, chrono entry or edge write used to be one function that read, decided and wrote — so a batch
 * of 500 was 500 of them, each paying its own round trips (about five per fact, ten per edge, measured), and a
 * batch could not share a read or a seq allocation without growing a second write path beside the first.
 *
 * Now each writer is a PLANNER (`plan-*.ts`) and one COMMIT (`commit.ts`). A planner takes an item and a read set
 * and returns a `WritePlan`: every rule has been applied, every refusal raised, every default filled, and the
 * record as it will be stored is in hand. The commit writes plans — one, for a single-record door; hundreds, for
 * a batch — allocating their seqs and writing each collection in one round trip. The rules exist once, and a
 * single write and a bulk write are the same code with a different count.
 *
 * ## What a plan is NOT allowed to hold
 *
 * A seq. Seqs are allocated by the commit immediately before the write that carries them, because everything
 * awaited between allocation and write holds every seq-paged reader of the space (`util/seq.ts`, `Q-196`).
 */
import type { KnowledgeType, RefKind } from '../../config/types-knowledge.js';
import { COLLECTION_SUFFIX } from '../../config/types-knowledge.js';
import type { AuthorRef } from '../../config/types.js';
import type { DesiredLinks } from '../links.js';
import type { StampedMeta } from '../converted-values.js';

/** The record kinds a plan can be for — the knowledge types, derived. */
export type PlanKind = KnowledgeType;

/**
 * Per kind: where its records live and when, in a commit, they are written.
 *
 * The ORDER is the batch contract — facts, entities, chrono, then edges — so an edge can name a record of any
 * kind the same commit writes, and an entity addressed by id is written before an edge reads it. A table rather
 * than a switch in the commit: a fifth kind is a row here, not a branch in every function that walks plans.
 */
export const PLAN_KINDS = {
  fact: { collection: COLLECTION_SUFFIX.fact, rank: 0 },
  entity: { collection: COLLECTION_SUFFIX.entity, rank: 1 },
  chrono: { collection: COLLECTION_SUFFIX.chrono, rank: 2 },
  edge: { collection: COLLECTION_SUFFIX.edge, rank: 3 },
} as const satisfies Record<PlanKind, { collection: string; rank: number }>;

/** The kinds in commit order, derived from the ranks. */
export const COMMIT_ORDER: readonly PlanKind[] = (Object.keys(PLAN_KINDS) as PlanKind[])
  .sort((a, b) => PLAN_KINDS[a].rank - PLAN_KINDS[b].rank);

/** The link rows a written record should end up with — reconciled by the commit after the record lands. */
export interface PlannedLinks {
  fromKind: RefKind;
  desired: DesiredLinks;
  author: AuthorRef;
}

/**
 * One decided write.
 *
 * `insert` carries the whole document; `converge` the `$set`/`$unset` that bring an existing record to what the
 * write says; `delete` (`planDelete`, `Q-963`) only the version the record was planned against (`expectSeq`), and is written by a write
 * group alone (`commitWriteGroup`), never by `commitPlans`. None carries `seq` — see the module docblock.
 */
export interface WritePlan {
  readonly kind: PlanKind;
  /** The space the plan was decided against. The commit refuses a plan for another space. */
  readonly spaceId: string;
  /** The record's identity: minted by the planner on insert (ID IS ID), the stored one on converge and delete. */
  readonly id: string;
  readonly op: 'insert' | 'converge' | 'delete';
  /** insert: the document as it will be stored, `seq` aside. */
  readonly doc?: Record<string, unknown>;
  /** converge: the fields to set (`seq` aside) and to unset. */
  readonly set?: Record<string, unknown>;
  readonly unset?: Record<string, unknown>;
  /**
   * converge and delete: the seq the record had when this plan was decided. The update or the removal lands only if it still does, so a
   * write that raced in between is detected rather than overwritten — and the commit re-plans against it.
   * `null` for a stored record that has no seq at all.
   */
  readonly expectSeq?: number | null;
  /** The record as it will stand once written, `seq` aside — what a single-record door answers with. A delete: the record as it was read. */
  readonly result: Record<string, unknown>;
  /** Queue an embed job once the record lands. False when suppressed, or when the planner embedded inline. */
  readonly enqueue: boolean;
  /** Reconcile link rows once the record lands. Absent: this write names no link class. */
  readonly links?: PlannedLinks;
  /**
   * True when `id` was minted by this plan. A record minted this instant has no link rows, so a commit that
   * would read them to diff against can skip the read. Set by the planner that minted, never by a door.
   */
  readonly minted: boolean;
  /** Run the space's insert-time duplicate rules once the record lands (`dupeRulesOnInsert`). */
  readonly dupeRules: boolean;
  /**
   * The pair the plan's converted value (`_converted`, Q-992) was computed from: the one the planner judged and stamped with. The commit
   * restates the value from the meta in force when it writes, when that meta's converted key is not this pair's (`convertedInForce`), so a plan
   * decided before a mark changed and committed after the sweep ended does not keep the old meta's value. Absent: nothing was computed (a delete).
   */
  readonly convertedFrom?: StampedMeta;
  /**
   * Indexes of plans in the same commit this one needs written first — EVERY end of an edge that is a record of the same batch
   * (both, when both are `$ref`s), an inline edge's source. Any of them not written, and this plan is not written either.
   */
  readonly dependsOn?: readonly number[];
}

/**
 * A single-record write that could not land because another write kept changing its record — answered 409 on
 * both doors (`app.ts`, `mcp/call-tool.ts`).
 *
 * Two causes: the commit re-plans a write whose record moved once, against a fresh read, and this is the second time; or the space's schema
 * was saved between the write's read and its plan (`ReadSetMiss`), so what it read is not what the new schema asks. Nothing was written, and
 * retrying is the remedy, which is what 409 says.
 */
export class WriteConflict extends Error {
  constructor(readonly recordKind: PlanKind, readonly recordId: string) {
    super(`the ${recordKind} '${recordId}' was changed by another write, or the space's schema was saved, while this one was being applied; `
      + 'nothing was written — retry it');
    this.name = 'WriteConflict';
  }
}

/**
 * What a row says when something it depends on was not written: an edge whose record, or either end, finally failed (`Q-201`).
 *
 * The ONE wording. The commit (a dependency that failed in the same commit), the batch (a dependency that failed in an earlier
 * commit or on its re-plan) and the `$ref` resolver (a later item naming the key of a failed one) each say it by calling this, so
 * the published sentence cannot drift between them (`a-dependency-failure-is-worded-once`). `reason` is the dependency's own
 * reason, carried whole; `key`: the `$ref` form, naming the key the dependant used.
 */
export function dependencyFailed(reason: string, key?: string): string {
  const what = 'an item of this request that was not written';
  return key === undefined ? `it depends on ${what}: ${reason}` : `$ref "${key}" names ${what}: ${reason}`;
}

/** What the commit did with one plan. */
export type CommitOutcome =
  /** `linksAdded`: link rows the reconcile created for this record — what a batch reports as connections. */
  | { readonly ok: true; readonly seq: number; readonly linksAdded?: number; readonly linksTakenBack?: readonly string[] }
  /**
   * `code`: a refusal that has a wire code of its own — `record_version_at_ceiling` (the record's version is at the highest number sync
   * accepts, so this instance cannot change it) and `endpoint_removed` (an edge's entity end was deleted or merged while the edge was written, so the edge
   * was taken back; `removedEnd` names the end). A batch carries it on the item's row; a single-record door throws it
   * (`planAndCommitOne`) so REST answers `409` and MCP the same code and sentence. `linksTakenBack` (on a written record): the entities whose link
   * rows were taken back because the entity was deleted meanwhile (`link_target_removed`).
   */
  | { readonly ok: false; readonly reason: string; readonly stale?: boolean; readonly code?: string; readonly removedEnd?: { readonly id: string; readonly side: 'from' | 'to' } };
