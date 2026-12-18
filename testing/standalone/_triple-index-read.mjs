/**
 * What the read side of a space's triple index (bundle-273, Q-764 slice S3) is tested with: records landed in bulk through the records
 * stream, the follower run until the index is caught up, the index state bent into each case the barrier must refuse, and the store
 * commands of one query sorted into the reads of the records and the reads of the index.
 *
 * The record collections are named from `RDF_KIND_COLLECTIONS` (the walk's own list), so a kind the mapper adds is read here too; the
 * index collections from `SPACE_COLLECTIONS`, the parts `store.ts` writes.
 */

/** Every positioned write of `docs` (`[collection, doc]`) into `space`, in one held band, as every positioned writer lands them. */
export async function landAll(d, space, docs) {
  const stream = await import('../../server/dist/sync/record-position-stream.js');
  const { withWriteRequest } = await import('../../server/dist/rdf/triple-index/write-request.js');
  const byCollection = new Map();
  for (const [collection, doc] of docs) {
    if (!byCollection.has(collection)) byCollection.set(collection, []);
    byCollection.get(collection).push(doc);
  }
  // A door of its own: the specs run in strict write-request mode, which refuses a write that no request holds.
  await withWriteRequest(async () => {
    for (const [collection, rows] of byCollection) {
      for (let at = 0; at < rows.length; at += 500) {
        const part = rows.slice(at, at + 500);
        await stream.withLandingStamp(space, part.map(doc => stream.localRow(1, doc._id)), async (patches) => {
          await d.col(d.spaceCollection(space, collection)).insertMany(part.map((doc, i) => ({ ...doc, ...patches[i] })));
        }, 'test.landing');
      }
    }
  });
}

/**
 * Build the index of each of `spaces` with a rebuild, as the upkeep does: the follower applies nothing to a space until one has (pre-ship
 * finding P2), so a spec that tests what the follower applies builds its space's index first.
 */
export async function buildIndexes(spaces) {
  const { rebuildTripleIndex } = await import('../../server/dist/rdf/triple-index/rebuild.js');
  for (const space of spaces) {
    const built = await rebuildTripleIndex(space);
    if (built.outcome !== 'built') throw new Error(`the triple index of ${space} could not be built: ${built.outcome}`);
  }
}

/**
 * Run `space`'s follower until its index is `ready` with no journal row left, or throw after `tries` runs. The follower leaves an index no
 * rebuild built alone (it applies nothing to one, pre-ship finding P2), so a space with none is rebuilt first, as the upkeep does.
 */
export async function followUntilReady(d, space, tries = 40) {
  if (typeof (await d.col(`${space}_rdf_state`).findOne({ _id: 'state' }))?.buildId !== 'string') {
    const { rebuildTripleIndex } = await import('../../server/dist/rdf/triple-index/rebuild.js');
    const built = await rebuildTripleIndex(space);
    if (built.outcome !== 'built') throw new Error(`the triple index of ${space} could not be built for the follower: ${built.outcome}`);
  }
  const { followTripleIndex } = await import('../../server/dist/rdf/triple-index/follow.js');
  const { settledPositionCap } = await import('../../server/dist/util/position-clock.js');
  const { recordPositions } = await import('../../server/dist/sync/record-position-stream.js');
  for (let i = 0; i < tries; i++) {
    await followTripleIndex(space, () => settledPositionCap(recordPositions, space));
    const state = await d.col(`${space}_rdf_state`).findOne({ _id: 'state' });
    const journal = await d.col(`${space}_rdf_dirty`).countDocuments({});
    if (state?.status === 'ready' && journal === 0) return state;
  }
  throw new Error(`the triple index of ${space} is not ready after ${tries} follower runs`);
}

/** The names of `space`'s record collections (the six kinds) and of its index collections. */
export async function collectionsOf(d, space) {
  const { RDF_KIND_COLLECTIONS } = await import('../../server/dist/rdf/rdf-kind-collections.js');
  return {
    records: RDF_KIND_COLLECTIONS.map(k => d.spaceCollection(space, k.collection)),
    quads: d.spaceCollection(space, 'rdfQuads'),
    terms: d.spaceCollection(space, 'rdfTerms'),
  };
}

/** The `find` and `getMore` commands of `commands` (as the push door logs them, `<name> <collection>`) on `collection`. */
export const readsOn = (commands, collection) => commands.filter(c => /^(find|getMore) /.test(c) && c.split(' ')[1] === collection);
/** The `find` commands of `commands` on `collection`. */
export const findsOn = (commands, collection) => commands.filter(c => c === `find ${collection}`);

/** Set fields of `space`'s index state row (`appliedPos`, `status`, `formKey`), answering the row as it was. */
export async function bendState(d, space, fields) {
  const was = await d.col(`${space}_rdf_state`).findOne({ _id: 'state' });
  await d.col(`${space}_rdf_state`).updateOne({ _id: 'state' }, { $set: fields });
  return was;
}

/**
 * Set `space`'s index state to a lagging one (answers the row as it was): its applied time stands before everything this process's change stream
 * holds, as a restart or another process leaves it, so the barrier cannot find the stream's feed whole after it (`read.ts` `verdictNow`, `CommitFeed.quietBetween`)
 * and reads the member as `lagging`. With {@link holdLease} no follower of this process brings it up, so the query reads the records. The barrier reads the
 * applied TIME, never `appliedPos` (S15: `appliedPos` only serves the drift verify), so bending `appliedPos` states no lag; what it prevents is a spec that
 * "lags" the index by a field the barrier does not read and then finds the member read from its index.
 */
export async function bendToLagging(d, space) {
  const { timestampOf } = await import('../../server/dist/rdf/triple-index/commit-stream.js');
  return bendState(d, space, { appliedTs: timestampOf(1n << 32n) });
}

/** Hold `space`'s follower lease for another owner, so no follower of this process can apply anything. */
export async function holdLease(d, space) {
  await d.col(`${space}_rdf_state`).updateOne({ _id: 'lease' }, { $set: { owner: 'another-process', until: Date.now() + 3_600_000 } }, { upsert: true });
}

/** Give the lease back and put the state row back as it was. */
export async function restore(d, space, was) {
  await d.col(`${space}_rdf_state`).deleteOne({ _id: 'lease' });
  if (was) await d.col(`${space}_rdf_state`).replaceOne({ _id: 'state' }, was);
}

/** An entity's stored shape, for `landAll`. */
export function entityDoc(space, id, name, type, properties = {}, extra = {}) {
  const STAMP = '2026-03-04T05:06:07.000Z';
  return { _id: id, spaceId: space, seq: 1, name, type, properties, tags: [], createdAt: STAMP, updatedAt: STAMP, author: { instanceId: 'tix-author', instanceLabel: 'Tix' }, ...extra };
}

/** An edge's stored shape, for `landAll`. */
export function edgeDoc(space, id, from, to, label, extra = {}) {
  const STAMP = '2026-03-04T05:06:07.000Z';
  return { _id: id, spaceId: space, seq: 1, from, to, label, tags: [], createdAt: STAMP, updatedAt: STAMP, author: { instanceId: 'tix-author', instanceLabel: 'Tix' }, ...extra };
}
