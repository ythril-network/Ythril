/**
 * The edges that name a file, a fact or a chrono entry, seeded and read by the end they name (Q-894, Q-1141): what the move's test and the
 * delete's test both ask of the store, answered once.
 *
 * A row is stored raw, as the write that made it left it: the author, the write times and the peer that delivered it are the case's to choose,
 * and no local door can make an edge another instance wrote. Its id is the server's own (`edgeIdFor`), never spelled here.
 */

const T0 = '2026-09-01T00:00:00.000Z';

/**
 * @param door the open door (`openPushDoor`, or `acts.door` of `openFileActDoors`)
 * @param S the space
 */
export async function edgesOf(door, S) {
  const { edgeIdFor } = await import('../../server/dist/brain/edge-id.js');
  const { authorRef } = await import('../../server/dist/config/author.js');
  const PEER = Object.freeze({ instanceId: 'an-instance-elsewhere', instanceLabel: 'Elsewhere' });
  const coll = () => door.coll(S, 'edges');
  let n = 0;
  /** The stored spelling of an end's kind: an entity end carries none. */
  const kinds = (fromKind, toKind) => ({ ...(fromKind === 'entity' ? {} : { fromKind }), ...(toKind === 'entity' ? {} : { toKind }) });
  const api = {
    PEER,
    /** The id the edge `from -> to` has by its identity. */
    idOf: ({ from, to, fromKind = 'entity', toKind = 'entity', label = 'cites', validFrom }) => {
      const k = kinds(fromKind, toKind);
      return edgeIdFor(from, to, label, k.fromKind, k.toKind, validFrom);
    },
    /** One edge, `who` wrote it (`self` or `peer`). Returns the stored row. */
    async put({ from, to, fromKind = 'entity', toKind = 'entity', label = 'cites', who = 'self', at = T0, updatedAt = at, ...rest }) {
      const seq = 100 + (++n);
      const row = { _id: api.idOf({ from, to, fromKind, toKind, label, validFrom: rest.validFrom }), spaceId: S, from, to, label, ...kinds(fromKind, toKind),
        tags: [], author: who === 'self' ? authorRef() : PEER, createdAt: at, updatedAt, seq, pos: seq, posAtSeq: seq, ...rest };
      await coll().insertOne(row);
      return row;
    },
    /** Every stored edge as `from -> to`, sorted; a fork says so. */
    async all() {
      return (await coll().find({}).toArray()).map(e => `${e.from} -> ${e.to}${e.forkOf ? ' (fork)' : ''}`).sort();
    },
    /** Which of `ids` are still stored, sorted. */
    async stored(ids) {
      return (await coll().find({ _id: { $in: ids } }, { projection: { _id: 1 } }).toArray()).map(e => e._id).sort();
    },
    /** The ids of the edge tombstones the space holds, sorted: what a removal tells peers. */
    async tombstoned() {
      return (await door.coll(S, 'tombstones').find({ type: 'edge' }, { projection: { _id: 1 } }).toArray()).map(t => t._id).sort();
    },
    /** Empty the space's edges and tombstones. */
    async reset() { for (const part of ['edges', 'tombstones']) await door.coll(S, part).deleteMany({}); },
  };
  return api;
}

/**
 * From the `n`th write of `method` on the space's edges on, that one call fails with `err`; the calls before and after it run. A move and a delete
 * write edges in several transactions, so a case names the one that fails. `fired()` says whether the call was made at all: a fault nothing ran
 * into proves nothing.
 */
export function failEdgeWrite(door, S, method, n, err) {
  const proto = Object.getPrototypeOf(door.mongo.col('probe'));
  const original = proto[method];
  let calls = 0;
  let fired = 0;
  proto[method] = async function counted(...args) {
    if (this.collectionName === `${S}_edges` && ++calls === n) { fired++; throw err; }
    return original.apply(this, args);
  };
  return { restore: () => { proto[method] = original; }, fired: () => fired };
}
