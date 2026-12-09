/**
 * One read over a quad source that holds across a swap of a triple index (bundle-273, Q-764 S4; design-r2 R5; contract row 2).
 *
 * ## The question it answers
 *
 * "What does this read answer, given that a rebuild may swap a member's index in while it runs?" A quad source pins the build of every
 * member it decided to read from an index (`quad-source.ts` `indexesMoved`). A member whose build changed before the read ended may
 * have answered from two builds, whose term ids differ, so the read is run again over a source that reads every member the run read from
 * an index from its records (not only the swapped one: another member of the run could be swapped during the rerun, finding F4). A run
 * that reads a member from an index is asked again whether it was swapped, so the answer is always one no swap touched.
 *
 * ## What it prevents
 *
 * A read door that reads the index and forgets the check. Every door that runs a read over a quad source that may read an index (the
 * SPARQL answer, each Linked Data read) runs it through here, so the pin is checked at the end of every such read, also when the read
 * threw: a read that met collections renamed under it fails, and is then answered from the records instead of refused.
 */
import type { QuadSource } from './quad-source.js';

/**
 * How many times a read whose index took a write between two finds (the build the same) is run again over the index before it is read
 * from the records. A write moves the counter of any apply, an unrelated record's too, and the index answers a rerun at a cost the
 * records do not match (Q-961 S13h fix 3, third review finding 1): going to the records at the first one sent every plain index query
 * there under steady writes. The bound ends a read a write moves every time.
 */
export const WRITE_REREADS_MAX = 3;

/**
 * Run `read` over `open([], 0)`; when it read a member whose index was swapped meanwhile, run it again over `open(members, n)`, which reads
 * every member the run read from an index from its records, and answer the first run no swap touched. A write applied meanwhile to a member
 * whose build stayed (a part of it may have been read, the records see a write whole or not at all) runs it again over the index, at most
 * {@link WRITE_REREADS_MAX} times, then from the records as a swap does. A throw is answered the same way when a member was swapped or
 * written, and thrown otherwise; `final(err)` names a throw that is thrown whatever was swapped (the caller went away). `attempt` counts the
 * runs from 0: what was read for the first run alone (a verdict) is not handed to a later one.
 */
export async function readAcrossSwaps<T>(
  open: (recordsFor: readonly string[], attempt: number) => QuadSource,
  read: (source: QuadSource) => Promise<T>,
  final: (err: unknown) => boolean = () => false,
): Promise<T> {
  const fromRecords = new Set<string>();
  let rereads = 0;
  // Each run that met a swap adds every member it read from an index to `fromRecords`, and each member is added once (a run reads none
  // of them from an index), so the loop ends after at most one run more than there are members, and the rereads over the index after at
  // most WRITE_REREADS_MAX more.
  for (let attempt = 0; ; attempt++) {
    const source = open([...fromRecords], attempt);
    let answered: T | undefined;
    let failure: { err: unknown } | undefined;
    try {
      answered = await read(source);
    } catch (err) {
      if (final(err)) throw err;
      failure = { err };
    }
    // One reading per member, classified there: a swap and a write each seen from the same state (fourth review, finding 1).
    const moved = await source.indexesMoved();
    const swapped = moved.swapped.length > 0;
    const written = !swapped && moved.written.length > 0;
    if (!swapped && !written) {
      if (failure) throw failure.err;
      return answered as T;
    }
    // The index is current at the write that moved it: the read is asked again of it, with its counter pinned again.
    if (written && rereads < WRITE_REREADS_MAX) { rereads++; continue; }
    for (const { space, path } of source.readPaths()) if (path === 'index') fromRecords.add(space);
  }
}
