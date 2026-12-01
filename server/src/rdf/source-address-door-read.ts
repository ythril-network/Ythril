/**
 * The holders of source addresses, read as a door of the SPARQL family reads (Q-967, design section 9): a read that fails is the refusal every read of
 * that family answers, never a bare 500.
 *
 * ## The question it answers
 *
 * *"Which records hold these addresses, for a door that answers a SPARQL query, an Update or a Linked Data lookup?"* `holdersOf` (`source-address.ts`)
 * throws the driver's error as it came, which is right for the import (its own act answers a failed run); a query, an Update and `/ld/?sourceAddress=` answered
 * it as the generic 500 (`SparqlEngineFailure` keeps the class and drops the cause; the door's catch-all names none). This reads through `holdersOf` and maps
 * a failure by the quad source's own rule ({@link readFailureOf}): a store that does not answer is `503 sparql_store_unavailable`, a find the store ended
 * at its time is `503 sparql_timeout`, each with `Retry-After`; a refusal already named passes through, and an error that is none of these is thrown as it is
 * (a defect is never taken for a failed store).
 *
 * What it prevents: a door that reads the holders through `holdersOf` directly and forgets the mapping. The three doors read through here.
 */
import { holdersOf, type SourceHolder, type SourceHolderKind } from './source-address.js';
import { readFailureOf } from './quad-source.js';

/** {@link holdersOf}, a failed read thrown as the refusal of the SPARQL family. */
export async function holdersOrRefusal(
  spaceId: string, addresses: Iterable<string>, opts: { kinds?: readonly SourceHolderKind[]; deadline?: number } = {},
): Promise<Map<string, SourceHolder[]>> {
  try {
    return await holdersOf(spaceId, addresses, opts);
  } catch (err) {
    throw readFailureOf(err);
  }
}
