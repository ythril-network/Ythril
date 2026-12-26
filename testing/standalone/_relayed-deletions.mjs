/**
 * A member's page of file deletions at an instance that passes them on, stood at one write of it (Q-1226).
 *
 * ## What it sets up
 *
 * `openRelayedDeletions` opens ONE door per process with one space per case. `seedFile` puts a file with its bytes and its row there, `deliver` sends
 * the page as the member does, and `at` stands before or after one write of the space's collections and lets a case fail it or do something in between.
 * `sweep` is the pass that settles the notes a stopped page left.
 *
 * ## The guards a hand-written copy drops
 *
 * `at` answers `reached()`: a write that no longer comes where a case stands leaves the case without its fault, and it would pass. A kind of write is told
 * by what it writes, not by its number, so a write that the server adds does not move the place.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { MongoNetworkError } from 'mongodb';
import { build, peerToken } from './_push-door.mjs';
import { openPullDoor, PEER, PEER_AUTHOR } from './_pull-door.mjs';
import { writesAPosition } from './_position-hold.mjs';

export const LONG_AGO ='2026-09-01T00:00:00.000Z';
export const DELETED_AT = '2026-09-01T00:00:05.000Z';
/** What the file rows of a second author, delivered by the peer, carry: the peer deletes them as this space's upstream. */
export const SOMEONE = Object.freeze({ instanceId: 'relay-someone', instanceLabel: 'Someone' });

export let door, tombs;
let proto;
const originals = {};
let points = [];

export const down = () => new MongoNetworkError('connection reset');
export const hashOf = text => createHash('sha256').update(text).digest('hex');
export const rowsOf = space => door.coll(space, 'file_tombstones').find({}).sort({ _id: 1 }).toArray();
export const rowOf = (space, p) => door.coll(space, 'file_tombstones').findOne({ _id: `t-${p}` });
export const servedPaths = async space => (await tombs.publishedFileTombstones(space)).map(t => t.path).sort();
/** What a member receives, both ways: the answer to its read, and the page a cycle pushes to it. */
export const sentToAMember = async space => ({
  pulled: (await door.pull('/file-tombstones', { spaceId: space })).tombstones,
  pushed: (await tombs.publishedFileTombstonePage(space, { at: '' })).rows.map(tombs.fileTombstoneOnTheWire),
});
export const refuses = (space, p, hash) => tombs.bytesShadowed(space, p, () => hash);
export const liveRow = (space, p) => door.coll(space, 'files').findOne({ _id: p, deletedAt: { $exists: false } });
/** The sweep, eleven minutes from now: every note a case left is stale by then. */
export const sweep = space => tombs.settleStalePendingFileTombstones(space, new Date(Date.now() + 11 * 60_000));

/** A file with its bytes and its row; returns the hash of its bytes. */
export async function seedFile(space, p, { text = `bytes of ${space}/${p}`, seq = 3, author = PEER_AUTHOR, ...extra } = {}) {
  door.writeLocalFile(space, p, text);
  await door.coll(space, 'files').replaceOne({ _id: p }, build.filemeta(space, p, seq, { author, sizeBytes: text.length, sha256: hashOf(text), ...extra }), { upsert: true });
  return hashOf(text);
}
export const wire = (space, p) => ({ _id: `t-${p}`, spaceId: space, path: p, deletedAt: DELETED_AT, issuer: PEER, rowSeq: 3 });
export const deliverPage = (space, tombstones) => door.push('/file-tombstones', { spaceId: space, tombstones }, { spaceId: space, token: peerToken(PEER) });
export const deliver = (space, ...paths) => deliverPage(space, paths.map(p => wire(space, p)));
/** A note as a stopped page left it. */
export const note = (space, p, contentHash) => ({ ...wire(space, p), pending: true, origin: 'relayed', contentHash, settleAt: LONG_AGO });

/** Files that came to their paths after a removal ended there: bytes without their metadata from a member and from the issuer itself, and a member's whole version. */
export const LATER = Object.freeze({
  'bytes.txt': { seq: 0, author: SOMEONE, deliveredBy: SOMEONE.instanceId },
  'own.txt': { seq: 0, author: PEER_AUTHOR, deliveredBy: PEER },
  'version.txt': { seq: 2, author: SOMEONE, deliveredBy: PEER },
});
export async function upload(space) {
  for (const [p, row] of Object.entries(LATER)) await seedFile(space, p, { text: `uploaded later to ${p}`, ...row });
}
export async function assertUploadsStay(space, when) {
  for (const p of Object.keys(LATER)) {
    assert.ok(door.localFileExists(space, p) && await liveRow(space, p), `${when}: the file uploaded to ${p} after the removal was erased`);
  }
}

const DELETES = ['deleteOne', 'deleteMany'];
/** The kinds of write a case can stand at. `args` as the driver is called with them. */
const KINDS = {
  /** The deletions of a page become part of the order. */
  publish: { part: 'file_tombstones', is: (method, args) => writesAPosition(method, args) },
  /** They are noted. */
  note: { part: 'file_tombstones', is: (method, args) => !DELETES.includes(method) && !writesAPosition(method, args) && JSON.stringify(args).includes('"pending":true') },
  /** A note is dropped. */
  drop: { part: 'file_tombstones', is: (method, args) => DELETES.includes(method) || /"delete(One|Many)"/.test(JSON.stringify(args[0])) },
  /** The first write that takes something of the record of the file at `path`: its bytes are gone, its row is there. */
  row: { part: 'files', is: (method, args, p) => JSON.stringify(args.slice(0, 2)).includes(JSON.stringify(p)) },
};
/**
 * Stand at the `nth` write (the first by default) of `kind` in `space`, once. `before` runs ahead of it and may throw in its place;
 * `after` runs when it has landed. `reached()` says whether a write got there.
 */
export function at(kind, space, { path: p, nth = 1, before: ahead, after: behind }) {
  const point = { kind: KINDS[kind], coll: `${space}_${KINDS[kind].part}`, p, left: nth, ahead, behind, reached: false };
  points.push(point);
  return { reached: () => point.reached };
}
/** Stand nowhere any more where no write came: for a case whose rule is that none comes. */
export function leaveUnreached() { points = points.filter(p => p.reached); }

/** Open the door over `spaces`. ONE per process: the config and the store layer are module singletons. */
export async function openRelayedDeletions(suite, spaces) {
  door = await openPullDoor({ suite, spaces, files: true, lateral: true });
  tombs = await import('../../server/dist/files/tombstones.js');
  proto = Object.getPrototypeOf(door.mongo.col('probe'));
  for (const method of ['bulkWrite', 'insertMany', 'updateOne', 'updateMany', 'findOneAndUpdate', 'findOneAndDelete', ...DELETES]) {
    const real = proto[method];
    originals[method] = real;
    proto[method] = async function standing(...args) {
      const point = points.find(o => !o.reached && o.coll === this.collectionName && o.kind.is(method, args, o.p));
      if (!point || --point.left > 0) return real.apply(this, args);
      point.reached = true;
      await point.ahead?.();
      const out = await real.apply(this, args);
      await point.behind?.();
      return out;
    };
  }
}
export async function closeRelayedDeletions() {
  for (const [method, real] of Object.entries(originals)) proto[method] = real;
  await door?.close();
}
