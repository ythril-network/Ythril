/**
 * The scenes the deep accessibility scan scans after the routes (bundle-441, Q-1085 R33; vet g3 S8, vet g2 T4).
 *
 * A route is scanned as it loads. Some of a page's markup appears only after the reader does something: the Graph tab's record panel opens
 * on a pick. A scene is a route plus the steps that bring that markup up (`prepare`), and the scan runs axe on the page the steps leave. Its
 * result is reported as `<route>#<name>`, and the verdict counts it like a route: a scene that was not scanned is a scan missing, never a pass.
 *
 * `prepare(page, { origin, timeoutMs })` drives a Playwright page; it throws when a step cannot be taken (no record to pick, the panel never
 * opens), and the scan answers "cannot answer" for it. Nothing here loads Playwright: the page object is handed in.
 *
 * Only the deep scan (`check-i-accessibility-i18n-deep-automated-scan`) asks for scenes; the contrast and label probes scan the routes alone.
 */

/**
 * The Graph tab with a record open: picked through the whole-space panel's first row, not the canvas, so it works with or without WebGL2 in
 * the headless browser.
 */
async function openGraphRecord(page, { origin, timeoutMs }) {
  await page.goto(`${origin}/brain?tab=graph`, { waitUntil: 'load', timeout: timeoutMs });
  const row = page.locator('app-graph-whole-panel app-graph-record-row button').first();
  await row.waitFor({ state: 'visible', timeout: timeoutMs });
  await row.click();
  await page.locator('app-graph-record-panel .rec-name').waitFor({ state: 'visible', timeout: timeoutMs });
}

/** Each scene: the route it starts from, its name, and the steps that bring its markup up. */
export const SCENES = Object.freeze([
  Object.freeze({ route: 'brain', name: 'graph, record open', prepare: openGraphRecord }),
]);

/** How a scene's scan is reported: its route and its name, so a violation line says which state of the page it was found in. */
export const sceneRoute = (scene) => `${scene.route}#${scene.name}`;
