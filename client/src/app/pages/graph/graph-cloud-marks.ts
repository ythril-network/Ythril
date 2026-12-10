/**
 * The two W3C User Timing marks the Graph tab writes for the browser bench (bundle-442, Q-1087; DEC-F48-2's browser budgets).
 *
 * testing/graph-cloud-bench.mjs reads them to time the first picture of a cloud and the settling of its layout, from the page's navigation
 * start. The bench is plain JavaScript and repeats the names; testing/standalone/the-graph-cloud-bench-reads-the-marks-the-tab-writes.test.js
 * holds the two spellings equal.
 *
 * What it prevents: a bench that guesses a first picture from screenshots or a fixed wait, and a mark written twice in one load, which would
 * time the second picture as the first.
 */
export const GRAPH_CLOUD_MARKS = {
  /** The first draw after the renderer is made, once per load. */
  firstPicture: 'graph-cloud:first-picture',
  /** The final positions shown, once per load; written with no WebGL2 too, where nothing is drawn. */
  layoutSettled: 'graph-cloud:layout-settled',
} as const;

type CloudMark = (typeof GRAPH_CLOUD_MARKS)[keyof typeof GRAPH_CLOUD_MARKS];

/** Write one mark. A browser without the User Timing API (jsdom, an old engine) is skipped: a mark is never worth a broken tab. */
export function markCloud(name: CloudMark): void {
  if (typeof performance?.mark === 'function') performance.mark(name);
}

/** Clear both marks as a load starts, so each load's marks are its own and none is read twice. */
export function clearCloudMarks(): void {
  if (typeof performance?.clearMarks !== 'function') return;
  for (const name of Object.values(GRAPH_CLOUD_MARKS)) performance.clearMarks(name);
}
