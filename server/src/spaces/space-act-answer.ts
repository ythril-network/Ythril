/**
 * What a door answers for an error a space act raised: a write the space's standing act refused (`409` with that act's
 * `writeRefusalCode`), or an act refused because shutdown closed the runner (`503`). And for a read that has to follow the links of
 * a space which no reload has found free of links from before 5.0: the `409` and the code of a write there while no act stands.
 * `null` for anything else.
 *
 * ## What it prevents (Q-560)
 *
 * The two halves were spelled `spaceWriteClosedAnswer(err) ?? spaceActClosedAnswer(err)` in the REST catch
 * (`sendCaughtFailure`) and in `callTool`, and not at all in the app's final error handler. A route that let the gate's
 * refusal propagate (Express 5 forwards a rejected handler there) answered `500 Internal server error` for a documented
 * `409 space_being_restored`, on sixteen of seventeen REST record routes, while the MCP door answered the same write
 * correctly. Every door that answers a caught error asks this one function, so a third door cannot know one half.
 *
 * Callers that ask only one half on purpose (a data route that runs an act and never a gated write, the rename's own
 * refusal) ask that half directly: theirs is a different question.
 */
import { spaceWriteClosedAnswer, type SpaceWriteClosedCode } from './space-write-gate.js';
import { spaceActClosedAnswer } from './space-act-runner.js';
import { SpaceLinksNotReadable } from '../util/errors.js';

export type SpaceActAnswer =
  | { status: 409; body: { error: string; code: SpaceWriteClosedCode; retryable?: true } }
  | { status: 503; body: { error: string } };

/** A closed space refuses a read along its links with the status of its refused writes (`spaceWriteClosedAnswer`). */
const SPACE_CLOSED_STATUS = 409 as const;

/** The answer for an error that a space act or a read along the links of a closed space raised, or `null` when `err` is neither. */
export function spaceActAnswer(err: unknown): SpaceActAnswer | null {
  // `retryable` is said here because the read doors add `false` to a 4xx that says nothing (`statesRetryability`), and this one ends when a reload opens the space.
  if (err instanceof SpaceLinksNotReadable) return { status: SPACE_CLOSED_STATUS, body: { error: err.message, code: err.code, retryable: true } };
  return spaceWriteClosedAnswer(err) ?? spaceActClosedAnswer(err);
}
