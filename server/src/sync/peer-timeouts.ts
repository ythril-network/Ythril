/**
 * How long this instance waits for a PEER — every budget an outbound peer request is given, one named export per purpose.
 *
 * Every file that calls a peer reads its timeout from here, and
 * `testing/standalone/every-peer-call-takes-its-timeout-from-the-shared-budgets.test.js` refuses a literal budget in any of them
 * (Q-318): the peer fetch module, the join handshake, the invite redemption, the member notices and the schema snapshot each kept
 * their own number beside this module, so one budget could move without the others.
 *
 * Moved out of `sync/engine.ts` (bundle-30) because a second module needs the push budget: a seq hold on the
 * RECEIVING side must end inside the time the sender waits for its answer (`db/write-bound.ts` derives its hold
 * deadline from `BATCH_FETCH_TIMEOUT_MS`). Two literals, 60 000 here and 45 000 there, would be two copies of one
 * relation, and the day one moved the receiver would answer a push the sender had already given up on — so the
 * sender re-sends a page while the first is still holding the receiver's horizon.
 */

/**
 * Timeout for every outbound fetch to a peer. Without it the OS TCP timeout (~75 s on Linux) applies, so one
 * offline peer could block an entire sync cycle by that much per attempt.
 */
export const FETCH_TIMEOUT_MS = 10_000;

/**
 * The longer budget for batch push and pull payloads: 200 documents of a few KB each can be several hundred KB
 * over a slow WAN link. The receiver's hold deadline is derived from it, so a stalled push answers before this ends.
 */
export const BATCH_FETCH_TIMEOUT_MS = 60_000;

/**
 * Default budget for a CONTROL-PLANE peer call made through `peerSafeFetch` without a signal of its own — members, votes,
 * tombstones, manifests, record batches. All bounded payloads, so a request still running after this is not slow, it is stuck.
 *
 * Deliberately longer than a UI-facing timeout: sync runs in the background, a peer may be mid-GC or
 * behind a slow link, and killing a working transfer is worse than waiting a bit.
 */
export const PEER_TIMEOUT_MS = 30_000;

/**
 * Budget for a whole-FILE transfer.
 *
 * `AbortSignal.timeout` covers the entire operation including reading the body, so the control-plane
 * value would abort any file large enough to take 30 s — turning a missing timeout into a broken sync,
 * which is a worse bug than the one being fixed. Ten minutes still bounds a hang; it just does not
 * pretend a 2 GB file over a slow link is a stall.
 */
export const PEER_TRANSFER_TIMEOUT_MS = 10 * 60_000;

/**
 * The budget of one schema snapshot request, body included: a snapshot is at most 10 MiB, so the control plane's ten seconds is too
 * short for a slow link and the file transfer's ten minutes is far too long for a text.
 */
export const SCHEMA_SNAPSHOT_TIMEOUT_MS = 2 * 60_000;

/** One step of the remote-join handshake (the apply and the finalize POST to the inviting instance). */
export const JOIN_HANDSHAKE_TIMEOUT_MS = 15_000;

/** Redeeming an invite key at the publisher: one POST, given the control plane's default budget. */
export const INVITE_REDEEM_TIMEOUT_MS = PEER_TIMEOUT_MS;

/** The time a joiner gives all of its schema fetches from the inviting member together (`sync/join-layers.ts`); what it cuts off the first sync cycle takes. */
export const JOIN_LAYERS_DEADLINE_MS = 15_000;

/** The whole file-stamp report's budget across every peer and page; an `AbortSignal` over every request carries it, below any HTTP timeout. */
export const FILE_STAMP_REPORT_DEADLINE_MS = 60_000;

/** How long one member notice may take: a wake-up is not worth waiting longer for, and `peerSafeFetch`'s own default is longer. */
export const NOTIFY_SEND_TIMEOUT_MS = 5_000;

/** How long the ejected member is given to take the removal notice: it is told once and never again, so longer than a wake-up. */
export const MEMBER_REMOVED_TIMEOUT_MS = 10_000;
