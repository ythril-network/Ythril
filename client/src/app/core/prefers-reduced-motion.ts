import { watchMedia } from './media-query';

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

/**
 * Whether the reader asks for reduced motion: the media query's own answer, and false where the browser has no `matchMedia` (a page that cannot
 * ask animates as it always did; the guard is `watchMedia`'s). The camera's flight, the pull forward and a smooth scroll jump instead when it is true.
 *
 * What it prevents: each page spelling the query and its guard on its own, so one of them misses the browser without `matchMedia` or mistypes the
 * query and animates for a reader who asked it not to. The 3D data model scene decides differently (it also jumps where it cannot animate) and
 * keeps its own rule.
 */
export function prefersReducedMotion(): boolean {
  return watchMedia(REDUCED_MOTION_QUERY).matches;
}
