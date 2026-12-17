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

/** The widths the Data model bar is measured at: the one-row bar, and the narrowest width below its breakpoint (bundle-431, design 10.10). */
const BAR_WIDTHS = Object.freeze([1280, 1099]);
/** The window's height while the bar is measured, px. */
const BAR_HEIGHT = 800;
/** How far the search's centre may stand from the bar's, px. */
const CENTRE_TOLERANCE_PX = 2;

/**
 * The Data model bar's geometry (bundle-431, design 9.1, 10.10): at each of `BAR_WIDTHS` the search stands in the middle of the bar, within
 * `CENTRE_TOLERANCE_PX`. It throws when it does not, so the scene answers "cannot answer" with the widths and centres in its reason.
 */
async function searchIsCentred(page, timeoutMs) {
  const bar = page.locator('app-data-model-tab .dm-bar').first();
  const search = bar.locator('.vb-search').first();
  for (const width of BAR_WIDTHS) {
    await page.setViewportSize({ width, height: BAR_HEIGHT });
    await search.waitFor({ state: 'visible', timeout: timeoutMs });
    const [b, s] = [await bar.boundingBox(), await search.boundingBox()];
    if (!b || !s) throw new Error(`the Data model bar or its search has no box at ${width} px`);
    const off = Math.abs((s.x + s.width / 2) - (b.x + b.width / 2));
    if (off > CENTRE_TOLERANCE_PX) throw new Error(`the Data model search stands ${off.toFixed(1)} px off the bar's centre at ${width} px (at most ${CENTRE_TOLERANCE_PX})`);
  }
  await page.setViewportSize({ width: BAR_WIDTHS[0], height: BAR_HEIGHT });
}

/**
 * The Data model tab with a type selected, so both side panels and the list are drawn: the bar's geometry is measured first, then the first type
 * is picked from the keyboard through the list (Tab's route to selection), not the 3D scene.
 */
async function selectDataModelType(page, { origin, timeoutMs }) {
  await page.goto(`${origin}/brain?tab=data-model`, { waitUntil: 'load', timeout: timeoutMs });
  await searchIsCentred(page, timeoutMs);
  const first = page.locator('app-data-model-sr-list li button').first();
  await first.waitFor({ state: 'attached', timeout: timeoutMs });
  await first.focus();
  await page.keyboard.press('Enter');
  await page.locator('app-data-model-tab .dm-right app-details-panel').waitFor({ state: 'visible', timeout: timeoutMs });
}

/** What a focused list item's ring needs inside the overlay: the ring is 2 px wide at 1 px out from the button (look-defaults, the focus band), px. */
const FOCUS_RING_REACH_PX = 3;

/**
 * Whether a focused item's button (`button`, a box: x, y, width, height) lies inside the overlay's scrollport (`overlay`, its padding box, inside its
 * border) inset by the ring, so the whole ring is drawn inside it. Returns the edges where it does not, [] when it does.
 */
export function ringEdgesOutside(button, overlay, ring = FOCUS_RING_REACH_PX) {
  const out = [];
  if (button.y < overlay.y + ring) out.push('top');
  if (button.y + button.height > overlay.y + overlay.height - ring) out.push('bottom');
  if (button.x < overlay.x + ring) out.push('left');
  if (button.x + button.width > overlay.x + overlay.width - ring) out.push('right');
  return out;
}

/**
 * The unavailable state's list, with the item that has the most relationships and then the last item, each focused by a script while the overlay is
 * closed (the way `focusItem` and the arrow keys focus): the browser scrolls the item inside the closed 1 px box, the overlay opens, and the list
 * scrolls the item into it. The button's box must lie inside the overlay's box inset by the ring (Q-1118 review 5, G-2: a scroll-margin on the li is a
 * no-op, since focus scrolls the button, so only a browser shows where the ring ends up; D7-2: the last item is the one a stale scroll position puts off
 * the overlay's top). The overlay's box here is its padding box (R6-1: its 1 px border is outside the scrollport that clips a ring), and the words of the item
 * with the most ends must show whole, their "+K more" included (lens H-2; I-1: said in the output when no item has a cue). Throws when they do not, so the scene answers "cannot answer" with the edges in its reason.
 */
async function focusedItemKeepsItsRing(page) {
  for (const which of ['longest', 'last']) {
    const measured = await page.evaluate(async (item) => {
      const frames = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const buttons = [...document.querySelectorAll('app-data-model-sr-list li button')];
      if (!buttons.length) return null;
      // focus out first, so the overlay is closed when the item takes focus: the browser scrolls the item inside the closed 1 px box, then the overlay opens (D7-2)
      document.activeElement?.blur();
      await frames();
      const target = item === 'last' ? buttons.at(-1) : buttons.reduce((a, b) => ((b.textContent ?? '').length > (a.textContent ?? '').length ? b : a));
      target.focus();
      await frames();
      const box = (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; };
      // the overlay's scrollport is its padding box, inside its border: that is the edge a ring is clipped at (R6-1)
      const paddingBox = (el) => { const r = el.getBoundingClientRect(); return { x: r.x + el.clientLeft, y: r.y + el.clientTop, width: el.clientWidth, height: el.clientHeight }; };
      // an item has a "+K more" cue when it has more ends than the list shows: the page then hides the shown words from a screen reader (aria-hidden) and
      // gives it a copy of all of them. The item with the most text of those has the most ends; the longest item overall may have none (lens I-1)
      const cued = buttons.filter((b) => b.querySelector('.dl-words[aria-hidden="true"]'));
      const cueItem = cued.length ? cued.reduce((a, b) => ((b.textContent ?? '').length > (a.textContent ?? '').length ? b : a)) : null;
      const cueWords = cueItem?.querySelector('.dl-words[aria-hidden="true"]');
      return {
        name: (target.textContent ?? '').trim().slice(0, 80),
        button: box(target),
        overlay: paddingBox(target.closest('ul')),
        cue: cueItem && cueWords ? { name: (cueItem.textContent ?? '').trim().slice(0, 80), scrollHeight: cueWords.scrollHeight, clientHeight: cueWords.clientHeight } : null,
      };
    }, which);
    if (!measured) throw new Error('the unavailable Data model state lists no item to focus');
    const outside = ringEdgesOutside(measured.button, measured.overlay);
    if (outside.length) throw new Error(`the ${which} list item, focused by a script while the overlay was closed, has its ring outside the overlay at its ${outside.join(', ')} edge: the button's box ${JSON.stringify(measured.button)} against the overlay's padding box ${JSON.stringify(measured.overlay)}, inset by the ${FOCUS_RING_REACH_PX} px ring`);
    if (which !== 'longest') continue;
    // the item with the most ends ends its words with "+K more": the words must show whole, or the cue is cut with what follows it (lens H-2). The cue is
    // measured on an item that has one, and the check says so when none does, never passing as if it had measured (lens I-1)
    if (!measured.cue) { process.stderr.write('the unavailable Data model state: no list item has a "+K more" cue (none has more ends than the list shows), so the cue was not measured\n'); continue; }
    if (measured.cue.scrollHeight > measured.cue.clientHeight) throw new Error(`the list item "${measured.cue.name}" with the most ends does not show its whole words, "+K more" included: they are ${measured.cue.scrollHeight} px tall in a ${measured.cue.clientHeight} px box`);
  }
}

/**
 * The Data model tab where the scene cannot draw (Q-1118 lens D): the page itself refuses WebGL2, as a browser without it does, before any of the
 * page's code runs, and the scan waits for the state with its Retry that covers the scene. The canvas is no part of axe's reach, so this is the one
 * scan of the words, the buttons and the phone view that stand in its place. Other contexts (2D) are answered as the browser answers them. The list's
 * longest and last items are then each focused by a script and their ring measured against the overlay ({@link focusedItemKeepsItsRing}).
 */
async function openDataModelUnavailable(page, { origin, timeoutMs }) {
  await page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (kind, ...rest) {
      return kind === 'webgl2' ? null : getContext.call(this, kind, ...rest);
    };
  });
  await page.goto(`${origin}/brain?tab=data-model`, { waitUntil: 'load', timeout: timeoutMs });
  await page.locator('app-data-model-tab app-webgl2-unavailable .retry-btn').first().waitFor({ state: 'visible', timeout: timeoutMs });
  await focusedItemKeepsItsRing(page);
}

/** Each scene: the route it starts from, its name, and the steps that bring its markup up. */
export const SCENES = Object.freeze([
  Object.freeze({ route: 'brain', name: 'graph, record open', prepare: openGraphRecord }),
  Object.freeze({ route: 'brain', name: 'data model, type selected', prepare: selectDataModelType }),
  Object.freeze({ route: 'brain', name: 'data model, unavailable', prepare: openDataModelUnavailable }),
]);

/** How a scene's scan is reported: its route and its name, so a violation line says which state of the page it was found in. */
export const sceneRoute = (scene) => `${scene.route}#${scene.name}`;
