/**
 * Tells an element when something moved it on the page, or changed the room the page leaves it (D-96, Q-1052): the chrome above it grew or a
 * banner arrived above it, a sidebar changed the page's width, the page's own scroll container resized.
 *
 * ## What it answers
 *
 * `watchPlace(el, onChange)`: `onChange` is asked whenever the element, the page's scroll container, an element that holds it, or an element
 * that stands before it or before one that holds it (what pushes it down) changes size, and whenever an element is added or removed in the
 * scroll container (a new banner above it). The caller measures from layout when asked, and does its own coalescing. Returns the undo.
 *
 * ## What it prevents
 *
 * A window `resize` as the only reason to measure: the page's chrome settles after the element mounted, and the window did not resize, so the
 * element kept the height it computed for a top it no longer had.
 */

/** The nearest ancestor that scrolls vertically (the page's content area), or the document's own element when none does. */
export function scrollContainerOf(el: HTMLElement): HTMLElement {
  for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
    const y = getComputedStyle(p).overflowY;
    if (y === 'auto' || y === 'scroll' || y === 'overlay') return p;
  }
  return document.documentElement;
}

/** What moves the element's top or changes its room: itself, those that hold it up to the scroll container, and each earlier sibling of any of them. */
function placeTargets(el: HTMLElement, scroller: HTMLElement): Set<Element> {
  const out = new Set<Element>([scroller]);
  for (let e: Element | null = el; e; e = e.parentElement) {
    out.add(e);
    for (let s = e.previousElementSibling; s; s = s.previousElementSibling) out.add(s);
    if (e === scroller) break;
  }
  return out;
}

export function watchPlace(el: HTMLElement, onChange: () => void): () => void {
  const scroller = scrollContainerOf(el);
  let watched = new Set<Element>();
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => onChange()) : null;
  const watchAgain = (): void => {
    if (!ro) return;
    const now = placeTargets(el, scroller);
    for (const e of watched) if (!now.has(e)) ro.unobserve(e);
    for (const e of now) if (!watched.has(e)) ro.observe(e);
    watched = now;
  };
  watchAgain();
  // an element added or removed in the page (a banner above the element) is a new thing to watch, and itself moves the element; what changes
  // inside the element does not move it
  const mo = typeof MutationObserver === 'function'
    ? new MutationObserver((records) => { if (records.some((r) => !el.contains(r.target))) { watchAgain(); onChange(); } })
    : null;
  mo?.observe(scroller, { childList: true, subtree: true });
  return () => { ro?.disconnect(); mo?.disconnect(); watched = new Set(); };
}
