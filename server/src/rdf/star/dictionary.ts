/**
 * The term dictionary of one space as the star evaluator reads it (Q-961, slice S4, contract row 5): keys to ids for a query's constants,
 * ids to RDF/JS terms for the rows it returns.
 *
 * ## The question it answers
 *
 * "Which ids do these keys have, and which terms do these ids stand for?" in one call each, every call reading `<space>_rdf_terms` by one
 * find per {@link IDS_PER_FIND} ids or keys, each find bounded by the query's deadline. A term is decoded by the stored-index path's own
 * reading (`termOfKey`, `toRdfJsTerm`), so both paths name a term alike.
 *
 * ## What it prevents
 *
 * - **A read per row.** The evaluator hands every id of its answer to one `termsOf` call; the dictionary is never asked per row.
 * - **An unbounded read.** Ids and keys go in chunks, each find limited by its chunk and its time by the deadline.
 */
import type * as RDF from '@rdfjs/types';
import { col, asFilter } from '../../db/mongo.js';
import { spaceCollection } from '../../db/space-collection.js';
import { inChunks } from '../../util/chunks.js';
import { storedKeyOf, type TermRow } from '../triple-index/terms.js';
import { termOfKey } from '../triple-index/read.js';
import { toRdfJsTerm } from '../rdf-js-terms.js';
import { timeoutRefusal } from '../sparql-refusal.js';

/** The most ids or keys one find reads: the design's "one rdf_terms find per 1 000 ids". */
export const IDS_PER_FIND = 1_000;
/** The longest one find may take, however far the deadline is. */
const FIND_MAX_MS = 30_000;

export interface StarDictionary {
  /** The id of each key (as `termKey` writes it) the dictionary holds; a key it does not hold is absent from the answer. */
  idsOf(keys: readonly string[]): Promise<Map<string, number>>;
  /** The RDF/JS term of each id. */
  termsOf(ids: readonly number[]): Promise<Map<number, RDF.Term>>;
}

/** The dictionary of `spaceId`, read by `deadline` (epoch milliseconds); past it a read refuses with `sparql_timeout`. */
export function spaceDictionary(spaceId: string, deadline: number): StarDictionary {
  const terms = (): ReturnType<typeof col<TermRow>> => col<TermRow>(spaceCollection(spaceId, 'rdfTerms'));
  const msLeft = (): number => {
    const left = deadline - Date.now();
    if (left <= 0) throw timeoutRefusal();
    return Math.min(FIND_MAX_MS, Math.ceil(left));
  };
  return {
    async idsOf(keys) {
      const byStored = new Map<string, string[]>();
      for (const k of keys) {
        const stored = storedKeyOf(k);
        const same = byStored.get(stored);
        if (same) same.push(k); else byStored.set(stored, [k]);
      }
      const out = new Map<string, number>();
      for (const chunk of inChunks([...byStored.keys()], IDS_PER_FIND)) {
        const rows = await terms().find(asFilter<TermRow>({ k: { $in: chunk } }), { projection: { _id: 1, k: 1 }, limit: chunk.length, maxTimeMS: msLeft() }).toArray();
        for (const row of rows) for (const k of byStored.get(row.k) ?? []) out.set(k, row._id);
      }
      return out;
    },
    async termsOf(ids) {
      const out = new Map<number, RDF.Term>();
      for (const chunk of inChunks([...new Set(ids)], IDS_PER_FIND)) {
        const rows = await terms().find(asFilter<TermRow>({ _id: { $in: chunk } }), { projection: { _id: 1, k: 1, v: 1 }, limit: chunk.length, maxTimeMS: msLeft() }).toArray();
        for (const row of rows) out.set(row._id, toRdfJsTerm(termOfKey(row.v ?? row.k)) as RDF.Term);
      }
      return out;
    },
  };
}
