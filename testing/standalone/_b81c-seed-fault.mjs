/**
 * Make the position clock's SEED read of one space fail, or hold it back: the descending read of the stored maximum `pos` (`(pos, _id)`
 * read backwards, limit 1, rev 8 §1b). Only that read is touched (a `find` whose `sort` names `pos: -1`), so the fault is the seed's and a
 * page read, which sorts ascending, is untouched.
 *
 * ## The question it answers
 *
 * "How does a test make exactly the seed of a stream fail or wait, and end it?" Asked by the failed-seed test of decision 34, by the
 * `positions-continue-above-every-start` test (a failed seed with the wall clock behind the stored maximum refuses the write) and by the
 * tests of a deletion that asks for its clock before the file goes.
 *
 * ## What it prevents
 *
 * A fault that rejects every read of the space also fails the thing the test claims still works (the page the peer is owed), and the
 * test then proves nothing about the seed. A space this process never stamped in must be used: a seeded stream never reads again.
 */

/** Answer the seed read of `space` through `instead(real)`, `real` being the read itself. Returns what restores the driver. */
function onSeedRead(mongo, space, field, instead) {
  const proto = Object.getPrototypeOf(mongo.col('probe'));
  const find = proto.find;
  proto.find = function intercepted(...args) {
    const cursor = find.apply(this, args);
    if (!String(this.collectionName).startsWith(`${space}_`)) return cursor;
    const sort = cursor.sort.bind(cursor);
    cursor.sort = (spec, ...rest) => {
      const out = sort(spec, ...rest);
      if (spec && typeof spec === 'object' && !Array.isArray(spec) && spec[field] === -1) {
        const real = out.toArray.bind(out);
        out.toArray = () => instead(real);
      }
      return out;
    };
    return cursor;
  };
  return () => { proto.find = find; };
}

/**
 * @param {object} mongo  the server's `db/mongo.js` module
 * @param {string} space
 * @param {{ field?: string, error?: Error }} [opts]  the stream's position field (`pos` for the records, `positionAt` for the file
 *   tombstones) and what the read rejects with
 * @returns {() => void} restores the driver
 */
export function failTheSeedRead(mongo, space, { field = 'pos', error = new Error('b81c: the seed read failed') } = {}) {
  return onSeedRead(mongo, space, field, async () => { throw error; });
}

/**
 * Hold the seed read of `space` back until `open()`: a store that has the question and does not answer it yet.
 *
 * `asked()` is how often the read was sent, so a case can wait until a caller stands at it, and can say that nobody asked. `end()` opens
 * it and restores the driver; call it in a `finally`, or a read held for ever keeps the space's callers.
 *
 * @param {{ field?: string }} [opts]  as {@link failTheSeedRead}
 * @returns {{ asked: () => number, open: () => void, end: () => void }}
 */
export function holdTheSeedRead(mongo, space, { field = 'pos' } = {}) {
  let asked = 0;
  let open;
  const opened = new Promise(resolve => { open = resolve; });
  const restore = onSeedRead(mongo, space, field, async (real) => { asked++; await opened; return real(); });
  return { asked: () => asked, open, end: () => { open(); restore(); } };
}
