/**
 * A CSS media query read from TypeScript, and followed when the caller asks (Q-1060): `watchMedia(query, onChange?)` answers whether the query
 * matches now and, given `onChange`, reports each change until `stop()`.
 *
 * ## What it prevents
 *
 * Each page spelling the guard and the listener on its own, so one of them throws in a browser (or a test) with no `matchMedia`, throws on an old
 * MediaQueryList with no `addEventListener`, or removes a different function from the one it added and keeps listening after it went. Where
 * there is no `matchMedia` the query does not match and nothing is watched; a list without the listener methods is read and not followed.
 */
export interface MediaWatch {
  /** Whether the query matched when it was asked. */
  readonly matches: boolean;
  /** Stop reporting changes; safe to call more than once, and when nothing was watched. */
  stop(): void;
}

/** A MediaQueryList as an old or partial browser may hand it out: the listener methods may be missing. */
interface LooseMediaList {
  readonly matches: boolean;
  addEventListener?: (type: 'change', fn: (e: { matches: boolean }) => void) => void;
  removeEventListener?: (type: 'change', fn: (e: { matches: boolean }) => void) => void;
}

export function watchMedia(query: string, onChange?: (matches: boolean) => void): MediaWatch {
  if (typeof matchMedia !== 'function') return { matches: false, stop: () => undefined };
  const list = matchMedia(query) as unknown as LooseMediaList;
  if (!onChange) return { matches: !!list.matches, stop: () => undefined };
  const follow = (e: { matches: boolean }): void => onChange(e.matches);
  list.addEventListener?.('change', follow);
  return { matches: !!list.matches, stop: () => list.removeEventListener?.('change', follow) };
}
