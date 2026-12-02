/**
 * The era of each record an RDF door turns into statements (Q-1002, amendment A4): the unit each value stored without one was written in, when
 * that is not the usual unit now, read under the meta the door writes with.
 *
 * ## What it prevents
 *
 * A unit-less quantity means the usual unit of the schema its record was written under (`spaces/unitless-unit.ts`). The record form read it in the
 * usual unit NOW, so after `weight` changed from kg to g an unstamped `2` written under kg was exported, queried, indexed and diffed as 2 g. The
 * mapper (`record-triples.ts`) stays pure and synchronous and is handed each record's era; this module is the one place its six callers ask for
 * it (the export, the quad source, the change set of an Update, and the triple index's rebuild, follower and drift verify), so the export and the
 * index can never state two forms of one record.
 *
 * ## The guard inside
 *
 * An era is answered only for a row of the page it was read for: a row the reader was not handed would be judged against snapshots and a run
 * nobody read for it, so asking for one throws, never answers "no era". The space's unfinished run, the fallback of a row with no era of its own,
 * is read at most once per reader (one walk or one query), and only when a row needs it.
 */
import type { KnowledgeType, SpaceMeta } from '../config/types.js';
import { KNOWLEDGE_TYPES } from '../config/types-knowledge.js';
import { eraResolverFor, unitStampRunOf, type EraRun } from '../spaces/unitless-unit.js';
import { schemaFingerprintOf } from '../spaces/schema-stamp.js';
import type { RdfRecordKind } from './record-triples.js';

/** A record's era: property -> the unit its unit-less value was written in. Empty: every unit-less value is in the usual unit now. */
export type RecordEra = Readonly<Record<string, string>>;

/** The era of a record with none: a link, a file, or a record whose unit-less values are in the usual unit now. */
export const NO_ERA: RecordEra = Object.freeze({});

/** One walk's or one query's reader of eras for one space, under the meta its statements are written with. */
export interface RdfEraReader {
  /** The era of each of `rows` (records of `kind`, as read): one batched read for the page, then a lookup per row of that page. */
  eraOf(kind: RdfRecordKind, rows: readonly object[]): Promise<(row: object) => RecordEra>;
}

const isKnowledge = (kind: RdfRecordKind): kind is KnowledgeType => (KNOWLEDGE_TYPES as readonly string[]).includes(kind);

/** The reader of `spaceId`'s eras under `meta` (its RESOLVED meta, as the mapper is handed it). */
export function rdfEraReader(spaceId: string, meta: SpaceMeta): RdfEraReader {
  const pair = { meta, stamp: { fp: schemaFingerprintOf({ meta }) } };
  let run: Promise<EraRun | undefined> | undefined;
  const unfinished = (): Promise<EraRun | undefined> => (run ??= unitStampRunOf(spaceId));
  return {
    async eraOf(kind, rows) {
      if (!isKnowledge(kind)) return () => NO_ERA;
      const resolve = await eraResolverFor(spaceId, pair, kind, rows, unfinished);
      const read = new Set(rows);
      return (row) => {
        if (!read.has(row)) throw new Error(`rdfEraReader: the era of a ${kind} row was asked of a page it was not read for; read its page first`);
        return resolve(row);
      };
    },
  };
}
