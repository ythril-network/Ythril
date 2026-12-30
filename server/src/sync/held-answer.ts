/**
 * What a peer's refusal of a space means for the transfer that met it, and the turn that keeps what it met
 * (bundle-106, design v5 section 3.3 (1), W9, X10, X18).
 *
 * ## Why it exists
 *
 * A peer that holds a space answers `423` with `code: 'space_held'` (a wipe or deletion is being applied on one side),
 * and a member that does not carry a space of the network answers `423` with `code: 'space_declined'`: it left the space, or, with a
 * `reason` ({@link DECLINE_REASONS}), never carried it or has not accepted it yet (Q-1123). A sender that read every non-2xx as a
 * failed transfer turned a held space into a failed cycle for the WHOLE member - every space, `lastSyncAt` not written,
 * and `PEER UNREACHABLE` after `STALE_FAILURE_THRESHOLD` such cycles - for a space that was merely held. So every place a
 * transfer reads a peer's non-2xx for a space asks {@link transferRefusal}, and only `'failed'` is a failure.
 *
 * ## What a hand-written copy drops
 *
 * The body is read from a CLONE, so the caller can still cancel or read the response it holds: a classifier that consumed
 * the body would make every caller's own error path read an empty stream. And the verdict goes to the TURN
 * ({@link ExchangeTurn.refusedBy}), not only to the caller's return value, because the transfer modules each end their
 * own transfer on a non-2xx and only the turn can say "stop the rest of this space for this member, and it is not a
 * failure".
 */
import { POSITIONS_BUILDING, EDGE_IDENTITY_BUILDING } from '../util/errors.js';
import { shutdownSignal } from '../lifecycle.js';
import type { DeclineReason } from '../config/types-networks.js';
import { NO_ROOM_CODE, NO_ROOM_STATUS } from '../quota/quota-answer.js';

/**
 * Why a member declines a space it did not leave, as it says it on the wire: this network does not carry the space there (or lists it with no
 * space behind it), or it was announced and the member's operator has not accepted it yet. A closed list: no peer's own word is ever stored,
 * shown or logged as a reason ({@link refusalOf}).
 */
export const DECLINE_REASONS = ['not-carried', 'waiting'] as const satisfies readonly DeclineReason[];

/** A `declined` refusal that says why. A member that LEFT the space gives no reason and is the bare word `'declined'`. */
export interface ReasonedDecline { readonly verdict: 'declined'; readonly reason: DeclineReason }

/**
 * What a refused transfer means to its sender. `held` and `declined` end the space's exchange with this member for the cycle
 * and move no failure counter; a decline with a reason is handed on whole, so the turn that records it cannot lose the reason. `family-held` (Q-624: `edge_identity_building`) holds ONE family of the space: the turn and every other family go on, the
 * family's transfer stops at its held position (`stopTransfer(..., 'held')`), and no failure is counted. `no-room` (Q-982: `507 storage_exceeded`) is the
 * same for what the member's storage limit has no room for: one family or one file waits, and everything else goes on. Named for the refusal, not as a "Verdict": the arrival planner's verdicts (`upsert-plan.ts`)
 * are what a receiver did with a record, and the push-pull parity gate derives its rows from every `*Verdict` type.
 */
export type TransferRefusal = 'held' | 'family-held' | 'no-room' | 'declined' | 'failed' | ReasonedDecline;

/** Closed over every word: a new one does not compile until it is said here whether it ends the turn. */
const ENDS_TURN = {
  held: true, declined: true, 'family-held': false, 'no-room': false, failed: false,
} as const satisfies Readonly<Record<Extract<TransferRefusal, string>, boolean>>;
type EndsTurn = { [V in keyof typeof ENDS_TURN]: (typeof ENDS_TURN)[V] extends true ? V : never }[keyof typeof ENDS_TURN];

/**
 * Does this refusal end the space's exchange with the member for the cycle? The one answer for the turn and for whoever decides what follows a refused
 * request: one that took a refusal for the end of the turn, which went on, let files go past a deletion the member had not taken.
 */
export const endsTurn = (verdict: TransferRefusal): verdict is EndsTurn | ReasonedDecline => typeof verdict !== 'string' || ENDS_TURN[verdict];

/**
 * One space's exchange with one member, as the transfer modules see it: the unit in flight takes `signal`, the loops ask
 * `mayContinue()` between units, a refusal the peer answered is handed to `refusedBy`, and `served` says that a door of the space answered 2xx.
 */
export interface ExchangeTurn {
  readonly signal: AbortSignal;
  mayContinue(): boolean;
  refusedBy(verdict: TransferRefusal): void;
  served?(): void;
}

/** The `423` body a peer gets for a space held while a deletion or wipe is applied on one side (design v5 section 3.3). */
export const SPACE_HELD_ANSWER = { error: 'This space is held for this member while a wipe is applied on one side', code: 'space_held' } as const;
/** The `423` body a peer gets for a network space this member left (design v5 section 2.9, X10). */
export const SPACE_DECLINED_ANSWER = { error: 'This member left the space', code: 'space_declined' } as const;
/**
 * The `423` bodies for a space of the network this member does not carry, one per reason (Q-1123). The code is the one a sender has always
 * read as "do not ask, and it is no failure", so an older sender stops failing the member without knowing the reason.
 */
export const SPACE_NOT_CARRIED_ANSWERS: Readonly<Record<(typeof DECLINE_REASONS)[number], { error: string; code: 'space_declined'; reason: string }>> = {
  'not-carried': { error: 'This member does not carry the space', code: 'space_declined', reason: 'not-carried' },
  'waiting': { error: 'This member has not accepted the space yet', code: 'space_declined', reason: 'waiting' },
};

/**
 * The codes a peer answers a refused space with (`423`, `503` for a space that is only temporarily not ready, `507` for one without room), and what each
 * means to the sender. `positions_building` is HELD, not failed (bundle-81, design rev 8 §6, decision 6): the peer is building the positions of that space,
 * it moves no mark and counts no member failure, and the same cycle runs again next time. `edge_identity_building` is `'family-held'` (Q-624): the peer
 * is rebuilding the edge identity index of that space, so only the edges family waits. Every OTHER `503` stays `'failed'`.
 */
const VERDICT_OF_CODE: Readonly<Record<string, TransferRefusal>> = {
  [SPACE_HELD_ANSWER.code]: 'held',
  [SPACE_DECLINED_ANSWER.code]: 'declined',
  [POSITIONS_BUILDING]: 'held',
  [EDGE_IDENTITY_BUILDING]: 'family-held',
  [NO_ROOM_CODE]: 'no-room',
};

/** The statuses whose body is read for a code of the table above. */
const STATUSES_WITH_A_CODE: readonly number[] = [423, 503, NO_ROOM_STATUS];

/**
 * `'held'` for a `423` whose body says `space_held` (or a `423`/`503` that says `positions_building`), `'family-held'` for a `503` that says `edge_identity_building`, `'no-room'` for a `507` that says
 * `storage_exceeded`, `'declined'` for `space_declined`, otherwise `'failed'`. The body's `code` is read on a `503` and a `507` as well as a `423`, but only a code in the table above changes the verdict:
 * a `503` with no code, or an unknown one, is the failure it always was. Never throws: a body that cannot be read is a failed transfer,
 * as any other non-2xx.
 */
export function transferRefusal(resp: Pick<Response, 'status' | 'clone'>): Promise<TransferRefusal> {
  return STATUSES_WITH_A_CODE.includes(resp.status) ? readVerdict(resp) : Promise.resolve('failed');
}

/**
 * What a peer's refusal says in its own words: the `code` and the `error` sentence of its JSON body, each `undefined` when the body is not JSON, is cut
 * at 4096 characters into something that is not, or names none. The ONE reader of a refusal's body: it reads a CLONE (the caller still holds the response
 * to cancel or read), and it never throws. {@link transferRefusal} maps its code to a verdict, and a door that reads a refusal's code for its own
 * answers (the schema snapshot fetch) asks it too, so no second reader decides what a body that cannot be read means. A decline's `reason` is one of
 * ours or `unknown`, never the peer's own word ({@link declineReasonOf}). `retryable` is there when the body says whether another try can help.
 */
export async function refusalOf(resp: Pick<Response, 'clone'>): Promise<{ code?: string; error?: string; reason?: DeclineReason; retryable?: boolean }> {
  try {
    const text = await resp.clone().text();
    const body = JSON.parse(text.slice(0, 4096)) as { code?: unknown; error?: unknown; reason?: unknown; retryable?: unknown };
    const reason = body?.code === SPACE_DECLINED_ANSWER.code ? declineReasonOf(body.reason) : undefined;
    return {
      ...(typeof body?.code === 'string' ? { code: body.code } : {}),
      ...(typeof body?.error === 'string' ? { error: body.error } : {}),
      ...(reason ? { reason } : {}),
      ...(typeof body?.retryable === 'boolean' ? { retryable: body.retryable } : {}),
    };
  } catch {
    return {};
  }
}

/** The reason a decline carries, against the closed list. None, or `left`, is a member that left the space: no reason to keep. */
function declineReasonOf(said: unknown): DeclineReason | undefined {
  if (said === undefined || said === null || said === 'left') return undefined;
  return DECLINE_REASONS.find(r => r === said) ?? 'unknown';
}

async function readVerdict(resp: Pick<Response, 'clone'>): Promise<TransferRefusal> {
  const { code, reason } = await refusalOf(resp);
  if (reason) return { verdict: 'declined', reason };
  return code === undefined ? 'failed' : VERDICT_OF_CODE[code] ?? 'failed';
}

/**
 * The signal a fetch of the turn takes: the request's own (its timeout), the turn's (cut when an act on the space
 * registers) and the process's shutdown signal (bundle-39 D5 v6 S2: a batch fetch would otherwise outlive the drain),
 * whichever fires first. Without a turn, the request's own and shutdown's.
 */
export function turnSignal(own: AbortSignal | null | undefined, turn: ExchangeTurn | undefined): AbortSignal {
  return AbortSignal.any([own ?? undefined, turn?.signal, shutdownSignal()].filter((s): s is AbortSignal => s !== undefined));
}

/**
 * The signal a fetch that belongs to no space's turn takes (the warm-up, the governance gossip, the vote and change-note deliveries, each cycle's own
 * 10 s / 60 s timeout as `own`): the request's own and the process's shutdown signal, whichever fires first. Without it only the fetch's timeout ended
 * such a fetch, so a cycle held in one outlived the shutdown's wait (bundle-39 D5: every peer fetch a cycle makes is cut when shutdown begins).
 */
export function shutdownBoundSignal(own: AbortSignal): AbortSignal {
  return AbortSignal.any([own, shutdownSignal()]);
}
