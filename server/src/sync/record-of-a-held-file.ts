/**
 * Bytes lie here that no record names, and a peer offers the same content: ask the peer for its record of that one file.
 *
 * ## The rule
 *
 * A file without a record can be the only copy of a version, and nothing here can tell. So nothing leaves the disk because a record is
 * missing: the record is brought instead, from the peer that has one.
 *
 * ## The answers
 *
 *  - **A record.** It is taken over by the one accept every arriving record goes through (`acceptArrivingPage`: its schema, the held
 *    tombstones, the version rules), with the peer as its deliverer. Then the bytes are recorded where they lie (`recordArrivedBytes`). A
 *    record this instance does not take, because a deletion of an earlier file of that name outranks it, leaves the bytes recorded as every
 *    file that arrives is: from the peer, without its description and tags. Before each of the two the file is asked for again
 *    (`stillHeld`): the peer took its time to answer, and a person may have changed or deleted the file meanwhile.
 *  - **No record** (`404`, which is also what a release without this request answers). The file stays as it is. The answer is remembered
 *    for this content (`wasToldNoRecord`), so such files neither ask in every cycle nor use up the cycle's repairs before a file that can
 *    be repaired.
 *  - **Anything else** is no answer: it is thrown for the caller to say, nothing is remembered, and the next cycle asks again.
 */
import type { NetworkMember } from '../config/types.js';
import { boundedJson } from '../util/bounded-read.js';
import { recordArrivedBytes } from '../files/bytes-arrived.js';
import { acceptArrivingPage } from './accept-page.js';
import { LinkageCheck } from './linkage-check.js';
import { peerSafeFetch } from './peer-fetch.js';
import { transferRefusal, turnSignal, type ExchangeTurn } from './held-answer.js';
import { noteToldNoRecord } from './told-tombstoned.js';

export interface HeldFile {
  member: NetworkMember;
  spaceId: string;
  remoteSpaceId: string;
  networkId: string;
  /** The file's key, which is the id of its record on both sides. */
  key: string;
  /** What the manifest read of the file here. */
  local: { sha256: string; size: number };
  /** Whether the disk still holds what the manifest read, and no deletion covers it. */
  stillHeld: () => Promise<boolean>;
  opts: () => RequestInit;
  turn?: ExchangeTurn | undefined;
}

/** Ask the peer for its record of a file held here with none, and complete the file with it. Answers whether the file has its record now. */
export async function recordHeldFile(o: HeldFile): Promise<boolean> {
  const { member, spaceId, key, local, turn } = o;
  const doc = await recordAtPeer(o, turn);
  if (doc === null) {
    noteToldNoRecord(member.instanceId, spaceId, key, local.sha256);
    return false;
  }
  if (!await o.stillHeld()) return false;   // before the record is taken over: a record of a file that is gone would offer it to every member
  await acceptArrivingPage(spaceId, { filemeta: [doc] },
    { door: 'pull', deliveredBy: member.instanceId, from: member.label ?? member.instanceId, linkage: new LinkageCheck(spaceId, member.instanceId) });
  if (!await o.stillHeld()) return false;
  await recordArrivedBytes(spaceId, key, {
    sizeBytes: local.size, sha256: local.sha256, door: 'pull', repair: 'missing_row', from: { instanceId: member.instanceId, instanceLabel: member.label },
  });
  return true;
}

/** The peer's record of the file, or `null` when it says that it has none. Throws when it gives no answer that can be used. */
async function recordAtPeer({ member, remoteSpaceId, networkId, key, opts }: HeldFile, turn: ExchangeTurn | undefined): Promise<Record<string, unknown> | null> {
  const init = opts();
  const resp = await peerSafeFetch(
    `${member.url}/api/sync/filemeta/${encodeURIComponent(key)}?spaceId=${encodeURIComponent(remoteSpaceId)}&networkId=${encodeURIComponent(networkId)}`,
    { ...init, signal: turnSignal(init.signal, turn) },
  );
  if (!resp.ok) {
    const verdict = await transferRefusal(resp);
    const hasNone = verdict === 'failed' && resp.status === 404;
    await resp.body?.cancel().catch(() => undefined);   // a body nobody reads holds the connection until the signal fires
    if (hasNone) return null;
    turn?.refusedBy(verdict);
    throw new Error(`the peer answered ${resp.status} to the question for its record of the file`);
  }
  const doc = await boundedJson<Record<string, unknown> | null>(resp, 'sync peer');
  if (doc === null || typeof doc !== 'object' || doc['_id'] !== key) throw new Error('the peer answered something that is not its record of the file');
  return doc;
}
