/**
 * Network and sync types: topology, membership, and the vote rounds that govern a shared space.
 *
 * ## Why this is a separate file
 *
 * Q-3, slice 2. `types.ts` is the config contract for every subsystem — spaces, networks, media, embedding, auth,
 * sync — and it took FOUR god-file ratchet raises in two days, each individually correct and each one line of
 * honest type. The gate's own comment said a fifth should be a split instead.
 *
 * ## Why the leaf had to come first
 *
 * This exact move was attempted before slice 1 and **reverted**. `NetworkConfig` references `SpaceMeta`, which
 * belongs to spaces. With `types.ts` re-exporting this file and this file importing `SpaceMeta` back from
 * `types.ts`, that is a module cycle — TypeScript resolved it by degrading `NetworkConfig` to `any`, and
 * `api/invite.ts` silently lost the types on three `members` callbacks while every file in the diff compiled
 * clean.
 *
 * So `SpaceMeta` moved to `types-knowledge.ts` first (slice 1, #774), a leaf that imports nothing. This file
 * imports it **from the leaf**, never from `types.ts`. That is the whole reason the two slices are in this order,
 * and the reason to check `grep -c "TS7006"` on a full build rather than trusting a green compile of the moved
 * files.
 *
 * Re-exported from `types.ts`, so no importer changes.
 */
import type { SpaceMeta } from './types-knowledge.js';
import type { ConvertRecords, RdfBaseConflict } from '@ythril-network/schema';

// ── Network types ──────────────────────────────────────────────────────────

export type NetworkType = 'closed' | 'democratic' | 'club' | 'braintree' | 'pubsub';
export type SyncDirection = 'both' | 'push' | 'pull';
export type VoteValue = 'yes' | 'veto';
/** `space_rebase` (Q-748): a shared space's change of RDF base, counted like a deletion and applied at its deadline. */
export type VoteRoundType = 'join' | 'remove' | 'space_deletion' | 'space_wipe' | 'meta_change' | 'space_addition' | 'space_rebase';

/**
 * Why a member declines a space it did not leave: it does not carry it, it has not accepted it yet, or a word this version does not know. The
 * first two are what the wire says (`DECLINE_REASONS`, `sync/held-answer.ts`).
 */
export type DeclineReason = 'not-carried' | 'waiting' | 'unknown';
/** One stored reason: `since` when the decline (with this reason) was first met, `askedAt` when the member last repeated it. ISO8601. */
export interface StoredDeclineReason { reason: DeclineReason; since: string; askedAt?: string }

export interface NetworkMember {
  instanceId: string;
  label: string;
  url: string;
  tokenHash: string;         // bcrypt of the token this instance uses to auth inbound from peer
  direction: SyncDirection;
  lastSyncAt?: string;       // ISO8601 — the last turn that ran to its end, whatever its outcome (a turn that threw does not set it)
  /**
   * The same instant, written beside `lastSyncAt` by `stampLastSync` (`sync/member-status.ts`) and by nothing else of 6.0. A 5.6 build writes
   * `lastSyncAt` and has never heard of this, so `lastSyncAt != lastSyncAtBy6` says "a 5.6 build synced with this member since 6.0 last did",
   * which is what the re-upgrade detector looks for (`detectReupgrade`, `sync/positions-owed.ts`). Member status like `lastSyncAt`, never shown
   * (`WITHHELD_MEMBER_KEYS`, `networks/member-view.ts`).
   */
  lastSyncAtBy6?: string;
  /** spaceId → the peer's position this instance is COMPLETE through (6.0: its clock stream, `through` of its last page). */
  lastPosReceived?: Record<string, number>;
  /** spaceId → this instance's own position the peer has been sent complete through (the position of OUR stream, per network). */
  lastPosPushed?: Record<string, number>;
  /** FROZEN for rollback (`ROLLBACK_MARKS`): the 5.6 marks, never read or written by 6.0 after the carry copies them to `lastPos*`. */
  lastSeqReceived?: Record<string, number>;  // spaceId → last seq ingested from this peer (5.6)
  lastSeqPushed?: Record<string, number>;    // spaceId → last seq we confirmed pushed to this peer (5.6)
  /** spaceId → the newest POSITION (`positionAt`, this instance's own stamp) among FILE tombstones this peer has answered 200 to
   *  on a push. File tombstones carry no `seq`, so their retention floor is built from acknowledgement rather than from a
   *  served seq (see `sync/file-tombstone-ack.ts`). Only a 200 may advance it: a direction-blocked peer
   *  that 403s has NOT taken the deletion, and pruning on a rejected push is how a deleted file comes back. */
  lastFileTombstoneAckedAt?: Record<string, string>;
  /** spaceId → the highest `sinceSeq` this peer has pulled OUR tombstones from, i.e. the position it has
   *  confirmed applying. The mirror of the two above: they are our position in the peer's data, this is the
   *  peer's position in ours, and without it a tombstone can never be safely dropped (see
   *  `sync/served-watermark.ts`). Monotonic; absent means "never pulled", which blocks pruning. */
  lastSeqServed?: Record<string, number>;
  /** spaceId → the position in OUR stream this peer has pulled our tombstones from (6.0; `lastSeqServed` is its frozen 5.6 twin). */
  lastPosServed?: Record<string, number>;
  /** spaceId → where the ONE-TIME re-read of this UPSTREAM's tombstones stands (`sync/deletion-authority.ts`,
   *  `nextRereadState`): absent = owed from the start, a cursor = owed from there, `'done'` = ran to the end once and
   *  is never asked for again. It exists because deletions an upstream issued before D-14 were declined and the
   *  receive watermark moved past them; re-reading what it still holds applies them. Kept per member and space like
   *  the watermarks (a rename carries it, a counter wipe re-owes it), and never shown by `GET /api/networks`. */
  tombstoneRereadAt?: Record<string, string>;
  /** spaceId → where the re-read of this peer's FILE METADATA rows stands (`sync/file-meta-reread.ts`,
   *  `nextFileMetaRereadState`): absent = not owed, `k:<seq>` = attempt k owed from there, `k:done` = attempt k read to
   *  the end, `spent` = the cap's attempts are used up while the roots still differ. It exists because two instances
   *  that both hold a file row at the same seq can hold different `updatedAt` values — the shape `Q-419` is about —
   *  and the only way to converge is to read the author's rows again and take the author's value. Unlike
   *  `tombstoneRereadAt` it is RE-ARMABLE: a later `MERKLE_DIVERGENCE` on the space arms it again, so `'done'` is not
   *  absorbing here. It CANNOT share `lastSeqReceived`, which is one number across six record families: a one-family
   *  re-read from 0 would restart every cycle and livelock a larger space. Kept per member and space like the
   *  watermarks (a rename carries it; a counter wipe clears it, which here means not owed, so the next divergence
   *  arms it afresh), and never shown by `GET /api/networks`. */
  fileMetaRereadAt?: Record<string, string>;
  /**
   * spaceId -> where the OPERATOR'S full re-read of this member stands (`POST /api/networks/:id/reread`, MCP `network_reread`; `sync/full-reread.ts`):
   * absent = none owed, `'owed'` = asked for and not begun, `'catching'` = begun (this network's receive and push marks for the space were cleared) and
   * reading until the pull reaches the member's head. At most one space per member and network is `'catching'` at a time, so a re-read of many spaces
   * costs one cycle per space at least. Kept per member and space like the marks (a rename carries it), forgotten by a restore with the receive marks (the
   * restore re-reads anyway), and never shown by a network view: the admin view's `rereadOwed` lists it.
   */
  fullRereadState?: Record<string, string>;
  /**
   * Consecutive cycles in which the PEER did not answer (`failed`, `sync/cycle-outcome.ts`); reset by any turn in which it answered, whatever this
   * instance then failed to do (bundle-39 D1 v2). PEER UNREACHABLE is logged at 10; the network chip turns degraded at 3.
   */
  consecutiveFailures?: number;
  /**
   * Consecutive turns with this member that THIS instance could not complete (`local-fault`: a page it could not land, its own store failing, no
   * token stored): reset only by a turn with no local fault, so a lasting one stays visible though `consecutiveFailures` resets (bundle-39 v5, v6 S7).
   * The network chip turns degraded at 3; LOCAL STORE FAILING is logged once at 10.
   */
  consecutiveLocalFaults?: number;
  /**
   * LOCAL to the sender: the network space ids this member answered `423 space_declined` for. It left the space (pub/sub, design v5 §2.9, X10),
   * or does not carry it ({@link NetworkMember.declineReasons} says which). A declined space is not asked for until the member announces it
   * again or, with a reason, a day has passed; one with no reason is asked for once after each start (`sync/stored-decline.ts`). Never announced, never served to a peer.
   */
  declinedSpaces?: string[];
  /**
   * network space id -> why the member declined it, for the declines that gave a reason (Q-1123); a declined space with no entry here is one the
   * member left. Beside the list and not inside it, so an older version started after a rollback still reads `declinedSpaces`.
   */
  declineReasons?: Record<string, StoredDeclineReason>;
  parentInstanceId?: string; // braintree only
  /** Set during a temporary reparent; stores the original parent so it can be restored. */
  originalParentInstanceId?: string;
  children?: string[];       // instanceIds of direct children (braintree)
  skipTlsVerify?: boolean;   // non-default; UI shows security warning when true
  /** Ed25519 public key (SPKI PEM) used to verify this member's signed vote casts.
   *  Trust-on-first-use: pinned the first time we learn it via member gossip / invite;
   *  a later attempt to change it to a different key is rejected. */
  signingPublicKey?: string;
  /** The version this member last reported, learned from member gossip — its own announce, or the
   *  self-record piggybacked on its reply to ours. Checked against `MIN_PEER_VERSION`
   *  (`sync/peer-floor.ts`) before any data flows either way.
   *
   *  **Absent means BELOW the floor, never exempt from it.** A member that has never reported a
   *  version predates the release that started reporting one, so the optionality here is a fact about
   *  old peers rather than permission for them — `peerFloorRefusal(undefined)` returns a refusal. */
  version?: string;
  /** ISO8601 of the last COMPLETED member-gossip exchange with this peer, set whether or not a
   *  version came back with it.
   *
   *  **This is what makes `version` interpretable.** Absent `version` means two completely different
   *  things: a peer that answered and reported nothing (so it predates version reporting, and is
   *  below the floor), or a peer we have simply never exchanged with (so we know nothing). Without
   *  this stamp both look identical, and treating them the same refuses every member of an
   *  asymmetric or manually-provisioned network for ever. */
  versionCheckedAt?: string;
  /** When this member was admitted to the network, by whichever member admitted it (`Q-135`). It travels with the
   *  roster, so every member compares a removal against the SAME admission: the later of the two acts wins. Absent
   *  on a member admitted before it was recorded, which reads as the oldest admission there is. */
  admittedAt?: string;
  /** The member whose roster introduced this one here, when this instance did not admit it itself (`Q-135`). */
  introducedBy?: string;
}

/**
 * A club member this instance has learned of from a peer's roster and not yet paired with (`Q-135`).
 *
 * Not a member yet, because credentials are pairwise: there is nothing to sync with until the two instances have
 * each minted the other a token. `networks/member-introductions.ts` owns the whole lifecycle.
 */
export interface MemberIntroduction {
  instanceId: string;
  label: string;
  /** The address the introducing peer vouched for. Pairing calls THIS, never an address a request supplies. */
  url: string;
  admittedAt?: string;
  introducedBy: string;
  introducedAt: string;
  /** A voted network's roster entry this instance's operator has not accepted yet (`Q-154`): nothing pairs with it. */
  needsApproval?: boolean;
  /** The token this instance minted for the newcomer while it opens a pairing; the confirm call must present it. */
  pairingTokenId?: string;
  lastAttemptAt?: string;
  /** How many times this instance has opened the pairing; the retry wait doubles with each (`pairRetryDue`). */
  attempts?: number;
  lastError?: string;
}

/** A club member removed here, kept so the removal travels to every member and a stale roster cannot re-add it. */
export interface MemberRemoval {
  instanceId: string;
  removedAt: string;
}

/**
 * The member fields keyed BY SPACE ID — the watermarks a space rename has to carry across.
 *
 * ## Why the list exists, and why it lives next to the type rather than at its one caller
 *
 * `applySpaceRenameToConfig` carried these with one `if` block per field: the same rule written once per field,
 * and the failure of a missed copy is silent by construction. A watermark that is not carried resets to
 * "unknown", which is SAFE — the pull re-reads from 0, idempotent by seq, and the retention floors simply
 * stop pruning. Nothing errors and nothing is lost, so nobody would ever report it.
 *
 * The next per-space map is added HERE, to the interface above, by somebody who has no reason to open
 * `spaces/rename.ts`. The list sitting beside the fields is what puts the decision in front of them, and
 * `file-tombstone-ack.test.js` reads the interface's own source to check nothing has been added to it and
 * left out of this. The same list is what a seq-counter wipe clears (`resetStaleWatermarksIfNeeded`, `util/seq.ts`): a
 * map that must survive a wipe is excluded THERE, with its reason, rather than left off this list. Every walk over these maps goes
 * through ONE loop, `eachMemberMarkOf` (`sync/receive-marks.ts`), which visits the members and a join round's `pendingMember` alike.
 */
export const PER_SPACE_WATERMARKS = [
  'lastPosReceived', 'lastPosPushed', 'lastPosServed', 'lastFileTombstoneAckedAt', 'tombstoneRereadAt',
  'fileMetaRereadAt', 'fullRereadState', 'lastSeqReceived', 'lastSeqPushed', 'lastSeqServed',
] as const satisfies readonly (keyof NetworkMember)[];

/** One of the per-space marks a member carries. */
export type PerSpaceWatermark = (typeof PER_SPACE_WATERMARKS)[number];

/**
 * The marks a RESTORE forgets: how far this instance has read each peer (`lastSeqReceived`) and where the two one-time re-reads of a
 * peer's tombstones and file metadata stand. A restore went back to an older snapshot, so what arrived after it is gone here, and
 * forgetting these makes the peers send it again (`forgetWhatWasReceived`, `sync/receive-marks.ts`).
 *
 * With {@link KEPT_ON_RESTORE} it is EXACTLY {@link PER_SPACE_WATERMARKS}, and the two do not overlap
 * (`receive-marks-and-kept-marks-classify-every-mark`), so a mark added to the member type is decided about here, once, and cannot be
 * forgotten by one door and kept by another.
 */
export const RECEIVE_MARKS = ['lastPosReceived', 'tombstoneRereadAt', 'fileMetaRereadAt', 'fullRereadState'] as const satisfies readonly PerSpaceWatermark[];

/**
 * The marks a RESTORE keeps, each with the reason. They describe what this instance SENT or what its peers acknowledged, which the
 * restore does not undo; the counter raise keeps them correct, because new local writes land above them.
 */
export const KEPT_ON_RESTORE = {
  lastPosPushed: 'Clearing it re-sends restored records whose deletions the peers already pruned, so the peers would store them again.',
  lastPosServed: 'It is how far a peer has taken our tombstones; the restore does not change what that peer holds, so it stays true.',
  lastFileTombstoneAckedAt: 'It records which file deletions a peer has taken; the peer still holds that knowledge after our restore.',
} as const satisfies Partial<Record<PerSpaceWatermark, string>>;

/**
 * The 5.6 marks, FROZEN: `lastSeqReceived`, `lastSeqPushed` and `lastSeqServed` stay in `config.json` for rollback only (bundle-81, design
 * rev 8 §3a). The first 6.0 carry copies each into its `lastPos*` twin by identity (a legacy row's position is its legacy seq), and 6.0 neither
 * reads nor writes them again, so a 5.6 started after a rollback finds its own marks where it left them. Removable at 7.0.
 *
 * They are per-space maps like the rest, so a rename still moves them (`moveEveryMark`: a 5.6 rolled back after a rename must find them under the
 * new id) and a restore never forgets them (they describe 5.6's state, which a restore does not change). Together with {@link RECEIVE_MARKS} and
 * {@link KEPT_ON_RESTORE} they are exactly {@link PER_SPACE_WATERMARKS}.
 */
export const ROLLBACK_MARKS = ['lastSeqReceived', 'lastSeqPushed', 'lastSeqServed'] as const satisfies readonly PerSpaceWatermark[];

/** The 6.0 mark each frozen 5.6 mark is carried into at the first carry, by identity (a legacy row's position is its seq): `carryMarksToPositions`, `sync/receive-marks.ts`. */
export const POSITION_TWIN = {
  lastSeqReceived: 'lastPosReceived',
  lastSeqPushed: 'lastPosPushed',
  lastSeqServed: 'lastPosServed',
} as const satisfies Record<(typeof ROLLBACK_MARKS)[number], PerSpaceWatermark>;

export interface VoteCast {
  instanceId: string;
  vote: VoteValue;
  castAt: string;            // ISO8601
  /** Base64 Ed25519 signature by `instanceId` over the canonical vote message
   *  (see util/signing.ts). Present on casts created by signing-capable brains;
   *  absent on legacy/unsigned casts (accepted only via the own-cast path). */
  sig?: string;
  /** Base64 Ed25519 signature over the v2 message, which also binds the round's type and target (`Q-138`,
   *  `voteCastBoundMessage`). Required of a voter known to run 5.6.0 or later; absent from older casts. */
  bsig?: string;
  /** Base64 Ed25519 signature over the v3 message, which binds the round's `convertRecords` to this cast (`Q-745`, `convertRecordsCastMessage`).
   *  Present on the PROPOSER's cast of a round that carries `convertRecords` and on no other: an older member does not read it, and a member of
   *  this release applies a round's steps only when it verifies (`convertRecordsSignedByProposer`). */
  csig?: string;
}

export interface VoteRound {
  roundId: string;
  type: VoteRoundType;
  subjectInstanceId: string;
  subjectLabel: string;
  subjectUrl: string;
  deadline: string;          // ISO8601
  openedAt: string;          // ISO8601
  votes: VoteCast[];
  inviteKeyHash?: string;    // bcrypt of invite key (join rounds only)
  concluded?: boolean;
  passed?: boolean;          // true if concluded and the motion carried; false if vetoed/expired
  pendingMember?: NetworkMember;  // stored on join rounds; added to members when vote passes
  spaceId?: string;              // populated for space_deletion, space_wipe, meta_change and space_addition rounds (space_addition: the NETWORK's id for it)
  /**
   * The network's id for the space of a space_deletion or space_wipe round (`Q-133`). `spaceId` stays the proposer's
   * local id because a 5.0/5.1 peer applies it raw; a receiver prefers this one (`roundSpaceLocalId`).
   */
  networkSpaceId?: string;
  /**
   * Which collections a `space_wipe` round will empty, or absent for all five.
   *
   * Carried ON THE ROUND rather than resolved at conclusion, because a partial wipe is what the members
   * voted for. Resolving it later — from a request that no longer exists, or by defaulting to everything —
   * would let a round approved for `files` conclude by emptying the knowledge graph.
   */
  wipeTypes?: string[];
  pendingMeta?: SpaceMeta;       // stored on meta_change rounds; applied when vote passes
  /**
   * Top-level `meta` fields the proposer changed (meta_change rounds).
   *
   * Conclusion applies only these, re-merged into whatever the meta says at that moment, so two rounds
   * that touch different fields no longer overwrite each other — `pendingMeta` is a full snapshot of the
   * meta as it stood when the round opened, and applying it wholesale silently reverts anything that
   * concluded in between. See `sync/meta-round-merge.ts`.
   */
  metaChangedFields?: string[];
  /**
   * `kind:Type` the proposal adds or changes, and those a `replace` left out and the network keeps (meta_change,
   * `Q-61`). Recorded when the round opens, against the definition it was computed from, so the change note the
   * proposer sends when the round passes says what changed — a replace re-sends every type, and listing them all
   * as "changed" would bury the one that did.
   */
  changedTypes?: string[];
  keptTypes?: string[];
  /**
   * The space's `meta.version` the proposal was computed against (meta_change rounds).
   *
   * Rounds gossip, so this is absent on any round proposed by a peer predating field-merge — and that
   * absence is the compatibility switch: such a round applies wholesale, exactly as before. It cannot
   * field-merge, because the changed-field list it never recorded would merge nothing at all.
   */
  baseMetaVersion?: number;
  /**
   * What the changed fields held when the proposal was computed (meta_change rounds, R6-8): each named field's value and, for the types the
   * round changes, their definitions. It travels with the round, which no merkle hash covers and no wire schema strips, so every member
   * judges "was this field changed since the proposal" against the same base. Absent on a round from a peer before this release, which is
   * judged by `baseMetaVersion` and the version history. See `sync/meta-round-merge.ts`.
   */
  metaBase?: SpaceMeta;
  /**
   * What the proposer chose to do with the records already stored when the schema lands (meta_change rounds, `Q-745`): conversion steps, or `{}`
   * to stamp what conforms and rewrite nothing. Carried beside `changedTypes`; absent when the proposer chose nothing. Never stored in the space
   * meta. A member applies the steps only when the proposer's cast carries a `csig` over them (`VoteCast.csig`).
   */
  convertRecords?: ConvertRecords;
  /**
   * A proposal for ONE network's layer rather than an edit of the proposer's own definitions (meta_change rounds,
   * `F-39.5`). Passed, it lands in that network's layer on every member — the proposer included, which is the only
   * instance it changes anything for: everyone else stores a passed meta_change as the network's layer anyway.
   */
  proposesLayer?: boolean;
  /**
   * The new RDF names a `space_rebase` round proposes (Q-748): bound by every cast's `bsig` for this round type only, so a relayer cannot
   * change what the network voted for, and every member that applies it at the deadline takes the same base. `spaceId` is the NETWORK's id.
   */
  rebase?: { base: string; vocab: string; epoch: number };
  /**
   * LOCAL: this instance has already applied this concluded space round (`S-9`), so gossip handing it the same round
   * again does nothing. Never taken from a peer: adopting a round and serving one both strip it.
   */
  appliedHere?: boolean;
  /**
   * LOCAL: THIS instance concluded this passed `meta_change` round and owes a conversion run from it (`Q-746`): written when the conclusion decides
   * to start one, so a round a release before conversion concluded is never owed after an upgrade (nothing runs on upgrade; Convert is how its
   * records are converted). Never taken from a peer: adopting a round and serving one both strip it.
   */
  convertOwed?: boolean;
  /**
   * LOCAL: this instance opened the round (`S-7`). Never inferred from `subjectInstanceId`, which a peer sets, and
   * never taken from or served to a peer — `networks/round-local-state.ts` is the only writer.
   */
  proposedHere?: boolean;
  /**
   * LOCAL: how THIS instance's conclusion read the round (`passed`, `vetoed` or `expired`). Set once by
   * `concludeRoundIfReady`; absent on an undecided round and on one concluded before it was recorded. A reading for an operator,
   * never an input to a decision, never taken from or served to a peer.
   */
  outcome?: RoundOutcomeKind;
  /** LOCAL: when this instance concluded the round (ISO8601), read from the request's own `now`. Never taken from or served to a peer. */
  concludedAt?: string;
  /**
   * LOCAL: the votes passed this `meta_change` round on THIS instance and the apply threw (every attempt so far): set by the failing apply, cleared
   * by one that succeeds. A round left open is retried at each settle; at its deadline it ends with the word `passed` (what the network decided), not
   * `expired`, and its outcome entry carries `notApplied`. `passed` stays false on the round: it is the flag decisions read, and nothing was applied
   * here (the schema the network decided still arrives as the layer the meta pull stores). Never taken from or served to a peer.
   */
  notAppliedHere?: boolean;
  /**
   * LOCAL: why THIS instance did not read the schema this `meta_change` round carries (R6-6) — the failing types and what is wrong
   * with each, bounded. Set when the member refused to cast yes on it, or when it passed and the member applied NONE of it: a
   * round whose changed parts a member cannot parse is applied whole or not at all, and an operator is shown which. Never taken
   * from or served to a peer. On a `space_rebase` round (Q-748): why the passed round FAILED here (its moved setting could not be
   * stored); such a round is concluded, never owed again (`rebaseRoundUnapplied`).
   */
  refusedHere?: string;
  /**
   * LOCAL: the space this instance's own deletion removes here, by its local id, recorded when the act is registered (design v5
   * §2.1, X7). After the network half ran the round resolves to no network space; this is what still finds the own copy. A rename's
   * commit rewrites it. Never taken from or served to a peer.
   */
  actLocalId?: string;
  /** LOCAL: the members this instance has seen serve the round concluded and complete (design v5 §3.3). Never taken from or served to a peer. */
  peersConcluded?: string[];
  /**
   * LOCAL: this instance has announced the round concluded (`vote.round.concluded`, Q-147). Set with the announcement, so the prune that
   * records an outcome the capped log already dropped does not announce it a second time. Never taken from or served to a peer.
   */
  concludedAnnounced?: boolean;
  requiredVoters?: string[];     // braintree only: instanceIds that must ALL vote yes
}

/** How a round ended, as this instance read it. `ended` is only ever recorded for a round concluded before the reading existed. */
export type RoundOutcomeKind = 'passed' | 'vetoed' | 'expired';
export type RecordedOutcomeKind = RoundOutcomeKind | 'ended';

/**
 * One concluded round, kept on THIS instance after the round itself is pruned (`NetworkConfig.roundOutcomes`). Local state, like
 * `outcome` itself: what an instance derives from a conclusion stays local. Holds no cast, no proposal body and no member
 * credential. `subjectInstanceId` and `inviteKeyHash` are kept for a JOIN round only, so the joiner's poll still answers
 * "denied" after the prune; every door strips them (`outcomesFor`).
 */
export interface RoundOutcomeEntry {
  roundId: string;
  type: VoteRoundType;
  /** The space as THIS instance names it, when the round is about one. */
  space?: string;
  subjectLabel: string;
  openedAt: string;
  deadline: string;
  /** Absent on a round concluded before the outcome was recorded; such an entry sorts after every dated one. */
  concludedAt?: string;
  outcome: RecordedOutcomeKind;
  yes: number;
  veto: number;
  eligible: number;
  /** What a meta_change round proposed, in words. */
  summary?: string;
  /** The round passed (`outcome`) and this instance did not apply it (`VoteRound.notAppliedHere`); absent otherwise. */
  notApplied?: true;
  subjectInstanceId?: string;
  inviteKeyHash?: string;
}

/**
 * The two fields a space carries once it is in a network that sends schema (F-39.2). Here rather than inline in
 * `SpaceConfig` because they exist for the networks, and `types.ts` is on the god-file ratchet.
 */
export interface SpaceSchemaLayering {
  /** This instance's own definitions, kept apart once a network layer arrives; absent = `meta` is all its own. */
  ownMeta?: SpaceMeta;
  /** Network ids, highest precedence first; absent or partial = the order the networks were joined. */
  networkPrecedence?: string[];
}

export interface NetworkConfig {
  id: string;
  label: string;
  type: NetworkType;
  spaces: string[];          // space IDs scoped to this network
  /**
   * Which token established each membership — `spaceId` -> token id.
   *
   * A PARALLEL map rather than a field on the membership, because `spaces` is a plain `string[]` on every
   * instance in the field. Turning it into objects would be a breaking migration of live config for a value
   * that is absent on every existing row anyway.
   *
   * **Absent means unknown, and unknown FAILS CLOSED.** Memberships that predate this field cannot prove
   * whose they are, so leaving one requires the Networks admin rung rather than the write rung. That is the
   * safe direction: a token that cannot dismantle somebody else's topology asks for help, while one that can
   * does it silently. See `mayLeaveNetwork` in `auth/network-membership.ts`.
   */
  spaceOrigins?: Record<string, string>;
  /**
   * The id of the token that joined or created this network here (S-9). It is the authority for what the network may add later:
   * an upstream's announcement of a new space is adopted only if this token could have joined it. Local, never sent
   * to a peer. Absent on a network joined before it was recorded, which then adopts nothing without the operator.
   */
  joinedBy?: string;
  /**
   * Spaces an upstream announced that were NOT adopted, each with why (S-9): the joining token could not have joined
   * it, the joiner is unknown, or a local space already has that id. The operator accepts or maps one explicitly.
   */
  pendingSpaces?: { networkId: string; localId: string; why: string; from: string; at: string; meta?: SpaceMeta }[];
  /**
   * Network space ids the operator dismissed from `pendingSpaces`. An announcement or a passed round never proposes
   * one again — dismissing is an answer, not a snooze — and accepting one later is still possible by its id.
   */
  dismissedSpaces?: string[];
  /** Maps remote (peer-side) space IDs to local space IDs.
   *  Used when a local space was renamed after joining, or when the joiner chose
   *  a different local ID to avoid a collision.  The sync engine uses this to
   *  translate between peer space IDs on the wire and local collection/file IDs.
   *  Key = remote space ID, Value = local space ID. */
  spaceMap?: Record<string, string>;
  /**
   * F-39.2: this network's governed meta for each LOCAL space id, as last received from it (the upstream's
   * `GET /api/sync/meta`). Local state: it is what lets a space in two networks keep each network's definitions
   * apart, apply them in precedence, and send each network only its own. See `spaces/effective-meta.ts`.
   */
  schemaLayers?: Record<string, SpaceMeta>;
  /**
   * R6-7: what this release left out of each layer as the network sent it, per LOCAL space id — the meta keys and type fields it has
   * never heard of (a newer peer's, or a rolled-back build's), by name, bounded in count and in the length of a name. A tolerant
   * reader keeps what it knows and says so here instead of refusing the layer; `space_schema_layers` shows it. Local state, never
   * sent to a peer, and it follows its layer: a rename moves it, leaving the network removes it.
   */
  schemaLayerUnread?: Record<string, string[]>;
  /**
   * Q-966: per LOCAL space id, that this member holds the network's WHOLE schema for the space and the heal has nothing to take (`networks/schema-standing.ts`).
   * `'layer'`: the layer was taken whole, from the member that admitted this instance (the join, the heal, a passed `space_addition`, an accepted pending
   * space). `'own'`: this instance proposed the space, so its own definitions ARE the network's and it holds no layer. A layer a passed round wrote onto
   * nothing holds only that round's changed fields and is NOT marked, which is how the heal tells a partial layer from a whole one. Local state, never sent
   * to a peer; it follows its space (a rename moves it, leaving the network removes it).
   */
  schemaLayerSeeded?: Record<string, 'layer' | 'own'>;
  /**
   * Q-748: per LOCAL space id, a base this network's layer offers that no held `space_rebase` round explains. Local state, written by the
   * effective-meta recompute and cleared when a rebase lands or the layer agrees; the RDF doors answer 409 `rdf_base_conflict` while one
   * stands. Leaving the network removes it with the network.
   */
  rdfBaseConflicts?: Record<string, RdfBaseConflict>;
  votingDeadlineHours: number;
  merkle?: boolean;
  /** When true, governance vote casts must carry a valid Ed25519 signature from
   *  the voting member (verified against its pinned signingPublicKey). Enable
   *  once every member has published a signing key. Default (false/undefined)
   *  runs in compatibility mode: signed casts are verified and relay-safe, while
   *  unsigned casts are accepted only directly from the voter (never relayed). */
  requireSignedVotes?: boolean;
  members: NetworkMember[];
  /** Club, closed and democratic: members introduced and not yet paired with (`Q-135`, `Q-154`). */
  introductions?: MemberIntroduction[];
  /** The member whose invite admitted this instance, recorded at join: on a voted network its roster vouches (`Q-154`). */
  admittedVia?: string;
  /** Set while this instance's join waits on a vote (the label it joined under): the first roster to list this instance announces the join, once (`Q-147`). */
  joinUnannouncedAs?: string;
  /** Club only: members removed here, newest last and bounded, answered to peers beside the roster (`Q-135`). */
  removedMembers?: MemberRemoval[];
  pendingRounds: VoteRound[];
  /**
   * LOCAL: how the rounds this network has concluded ended, newest 50, kept after the round is pruned
   * (`networks/round-outcomes.ts`). Never sent to a peer and never part of the network view. Lost with the network.
   */
  roundOutcomes?: RoundOutcomeEntry[];
  syncSchedule?: string;     // cron expression; omit = manual only
  inviteKeyHash?: string;    // bcrypt of current active invite key
  createdAt: string;
  /** Braintree only: this instance's parent instanceId in the network tree.
   *  When unset this instance is treated as the root. */
  myParentInstanceId?: string;
  /**
   * Whether THIS instance created the network or joined it (`F-38.1`). Local, like the rest of this record: it is
   * what makes a club's creator its organiser. Absent on networks stored before it existed, which read as joined.
   */
  origin?: 'created' | 'joined';
  /** Set on THIS instance when it has been temporarily re-parented in a braintree.
   *  Cleared when the reparent is made permanent (`adopt`) or reverted. */
  temporaryReparent?: {
    newParentInstanceId: string;      // grandparent that adopted us
    originalParentInstanceId: string; // offline intermediate we bypassed
    reparentedAt: string;             // ISO8601
  };
}
