/**
 * The width below which the Data model tab is a phone's (Q-1060): the phone view replaces the 3D scene and its list, and the side panels fold
 * to bars under it. One constant, read by the tab through `watchMedia` and written into the tab's and the side panel's styles, so the CSS and
 * the TypeScript never disagree about where a phone ends (600 px is the green-lit design's own number, f45/3d/design.md:35).
 */
export const PHONE_QUERY = '(max-width: 599.98px)';
