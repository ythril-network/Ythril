/**
 * The one cut for text a peer wrote that goes into a webhook payload (Q-147): a member's, a peer's, a network's or a subject's label.
 *
 * ## What it prevents
 *
 * A label arrives from a peer, unbounded, and a payload carries it to every subscriber and into the delivery and retry rows. The vote-round
 * events cut theirs while the roster, cycle and file-conflict events did not, so a peer's megabyte label reached a receiver whole. One
 * function owns the length and the guard against a value that is not text, so no event builder can leave it out.
 */

/** The longest a label may be in a payload, in characters. */
export const EVENT_TEXT_CHARS = 200;

/** The most UTF-16 code units one character takes (a surrogate pair), so a slice of this many per character holds every character whole. */
const CODE_UNITS_PER_CHARACTER = 2;

/**
 * `value` cut to at most `max` characters (whole characters, never half of a surrogate pair), or `''` when it is not text. Bounded before it
 * is split into characters, so a megabyte label costs one slice and not a scan of the whole.
 */
export function eventText(value: unknown, max: number = EVENT_TEXT_CHARS): string {
  if (typeof value !== 'string') return '';
  return Array.from(value.slice(0, max * CODE_UNITS_PER_CHARACTER)).slice(0, max).join('');
}
