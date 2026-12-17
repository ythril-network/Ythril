/**
 * The three accessibility probes answer "cannot answer" when they have nothing to ask, and read the routes and the themes from the code.
 *
 * ## The failure this prevents (Q-792)
 *
 * The accessibility lens names three checks that run axe-core on Ythril's pages (`check-i-a11y-contrast-both-themes`,
 * `check-i-a11y-form-label-association`, `check-i-accessibility-i18n-deep-automated-scan`). Ythril had no probe for any of them, so project-check
 * answered every one "cannot answer" and the lens was never run. The probes now live in `tools/flow-checks/` over `_axe.mjs`. Each answers
 * on its last stdout line, `holds:`, `violated:` or `cannot answer:`, with exit 0, 1 or 2.
 *
 * ## What is pinned here, with no browser and no stack
 *
 * - A probe that cannot load playwright and axe-core, or cannot reach the base URL, exits 2 with `cannot answer:`. It never exits 0 about a
 *   page it did not scan (the check that is "made" by a probe that found nothing to run is the failure this whole ticket is about).
 * - The route list is DERIVED from `client/src/app/app.routes.ts`: nested children joined, redirects, the `**` catch-all, `setup` and
 *   `oidc-callback` skipped. The deep scan asserts its scanned count equals that derived count, so a route added to the router is scanned or the
 *   probe says why not. The derivation is checked against planted router sources whose answer is written out by hand, and the real file against
 *   a count taken a second, independent way.
 * - Theme detection reads the client's styles with comments stripped: a `prefers-color-scheme` media query or a theme selector means both
 *   schemes are scanned; none means one scan, said as "one theme". A commented-out query must not count.
 * - No module the test imports loads playwright at the top (a static import would make this test need a browser install).
 *
 * The real run of each probe against a running instance is not here: it needs a stack and a browser, so it is run by hand with `--modules`.
 *
 * Run: node --test testing/standalone/the-a11y-probes-answer-cannot-answer-without-a-stack.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { testChildEnv } from '../_shared/test-child-env.mjs';
import { listenOnLoopback } from '../_shared/local-server.mjs';
import { closedLoopbackPort } from '../_shared/closed-port.mjs';
import { readTrackedSources, REPO_ROOT } from './_sources.mjs';
import { stripComments } from './_strip-comments.mjs';
import { deriveRoutes, detectThemes, readRoutes, readClientStyleSources, stripSourceComments } from '../../tools/flow-checks/_axe.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROBES = [
  'check-i-a11y-contrast-both-themes',
  'check-i-a11y-form-label-association',
  'check-i-accessibility-i18n-deep-automated-scan',
];
const probePath = (name) => join(HERE, '..', '..', 'tools', 'flow-checks', `${name}.mjs`);

/** A child environment with neither the module folder nor a token inherited from whoever runs this test. */
function cleanEnv(extra = {}) {
  const base = { ...process.env };
  delete base.AXE_MODULES;
  delete base.YTHRIL_TOKEN;
  return testChildEnv(extra, base);
}

/** Run a probe as project-check does: a child process, its stdout read whole, its exit code kept. Async, so a server in this process can answer it. */
function runProbe(name, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [probePath(name), ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    const timer = setTimeout(() => { child.kill(); reject(new Error(`probe ${name} did not finish in 60 s; stdout: ${stdout}`)); }, 60_000);
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      const lines = stdout.split(/\r?\n/).filter(Boolean);
      resolve({ code, stdout, stderr, last: lines[lines.length - 1] ?? '' });
    });
  });
}

describe('the probes answer cannot answer when they cannot ask', () => {
  let live;
  let scratch;
  let stubModules;

  before(async () => {
    live = await listenOnLoopback(http.createServer((_req, res) => { res.statusCode = 200; res.end('ok'); }));
    scratch = mkdtempSync(join(tmpdir(), 'a11y-probes-'));
    // A modules folder whose packages load but cannot drive a browser: enough to get past the "modules present" step and reach the liveness one.
    stubModules = join(scratch, 'node_modules');
    for (const pkg of ['playwright', '@axe-core/playwright']) {
      mkdirSync(join(stubModules, pkg), { recursive: true });
      writeFileSync(join(stubModules, pkg, 'package.json'), JSON.stringify({ name: pkg, version: '0.0.0', main: 'index.js' }));
      writeFileSync(join(stubModules, pkg, 'index.js'), 'module.exports = { chromium: { launch() { throw new Error("stub: no browser"); } }, AxeBuilder: class {} };\n');
    }
  });

  after(async () => {
    await live.close();
    rmSync(scratch, { recursive: true, force: true });
  });

  for (const name of PROBES) {
    it(`${name} exits 2 with "cannot answer:" when no modules folder is given`, async () => {
      const r = await runProbe(name, ['--base-url', live.url], cleanEnv());
      assert.equal(r.code, 2, `stdout: ${r.stdout}`);
      assert.match(r.last, /^cannot answer: .*(--modules|AXE_MODULES)/);
    });

    it(`${name} exits 2 when the modules folder holds neither package`, async () => {
      // Beside the scratch folder, not inside it: a folder under `scratch` would find the stub packages in its parent's node_modules.
      const empty = mkdtempSync(join(tmpdir(), 'a11y-empty-'));
      try {
        const r = await runProbe(name, ['--base-url', live.url, '--modules', empty], cleanEnv());
        assert.equal(r.code, 2, `stdout: ${r.stdout}`);
        assert.match(r.last, /^cannot answer: .*playwright/);
      } finally {
        rmSync(empty, { recursive: true, force: true });
      }
    });

    it(`${name} reads the modules folder from AXE_MODULES too`, async () => {
      const port = await closedLoopbackPort();
      const r = await runProbe(name, ['--base-url', `http://127.0.0.1:${port}`], cleanEnv({ AXE_MODULES: stubModules }));
      assert.equal(r.code, 2, `stdout: ${r.stdout}`);
      // Past the modules step: the answer is about the URL, not the folder.
      assert.match(r.last, /^cannot answer: .*(does not answer|not answer)/);
    });

    it(`${name} exits 2 when the base URL does not answer within the liveness wait`, async () => {
      const port = await closedLoopbackPort();
      const r = await runProbe(name, ['--base-url', `http://127.0.0.1:${port}`, '--modules', stubModules], cleanEnv());
      assert.equal(r.code, 2, `stdout: ${r.stdout}`);
      assert.match(r.last, /^cannot answer: .*does not answer/);
    });

    it(`${name} exits 2 when no base URL is given`, async () => {
      const r = await runProbe(name, ['--modules', stubModules], cleanEnv());
      assert.equal(r.code, 2, `stdout: ${r.stdout}`);
      assert.match(r.last, /^cannot answer: .*--base-url/);
    });

    it(`${name} never prints a token it was given`, async () => {
      const secret = 'ythril_planted-secret-token-value-0123456789';
      const port = await closedLoopbackPort();
      const r = await runProbe(name, ['--base-url', `http://127.0.0.1:${port}`, '--modules', stubModules], cleanEnv({ YTHRIL_TOKEN: secret }));
      assert.equal(r.code, 2);
      assert.ok(!r.stdout.includes(secret) && !r.stderr.includes(secret), 'the token reached the probe output');
    });
  }
});

describe('route derivation reads the router, not a list', () => {
  const PLANTED = `
    import { Routes } from '@angular/router';
    // { path: 'commented-out', loadComponent: () => import('./x') },
    /* { path: 'also-commented', loadComponent: () => import('./y') }, */
    export const routes: Routes = guardEveryPage([
      { path: 'setup', canActivate: [setupGuard], loadComponent: () => import('./setup') },
      { path: 'login', title: 'a, b', loadComponent: () => import('./login') },
      { path: 'oidc-callback', loadComponent: () => import('./cb') },
      {
        path: '',
        loadComponent: () => import('./shell'),
        children: [
          { path: '', redirectTo: 'home', pathMatch: 'full' },
          { path: 'home', loadComponent: () => import('./home') },
          {
            path: 'area',
            loadComponent: () => import('./area'),
            children: [
              { path: '', redirectTo: 'one', pathMatch: 'full' },
              { path: 'one', loadComponent: () => import('./one') },
              { path: 'two/deep', loadComponent: () => import('./two') },
              { path: 'old', redirectTo: 'one', pathMatch: 'full' },
            ],
          },
          { path: 'gone', redirectTo: '/home', pathMatch: 'full' },
        ],
      },
      { path: '**', redirectTo: '' },
    ]);
  `;

  it('joins nested children and lists only pages, from a router written out by hand', () => {
    const { routes, skipped } = deriveRoutes(PLANTED);
    assert.deepEqual(routes, ['login', 'home', 'area/one', 'area/two/deep']);
    assert.deepEqual(skipped, { redirect: 4, wildcard: 1, setup: 1, oidcCallback: 1, layout: 2 });
  });

  it('does not let a comment add a route', () => {
    const { routes } = deriveRoutes(PLANTED);
    assert.ok(!routes.includes('commented-out') && !routes.includes('also-commented'));
  });

  it('reads a router whose strings hold `//` and braces', () => {
    const text = `export const routes = [ { path: 'a', title: 'x // y {', loadComponent: () => import('./a') }, { path: 'b', loadComponent: () => import('http://h/b') } ];`;
    assert.deepEqual(deriveRoutes(text).routes, ['a', 'b']);
  });

  it('refuses a source with no routes array rather than answering an empty list', () => {
    assert.throws(() => deriveRoutes('export const nothing = 1;'), /routes/i);
  });

  it('keeps a URL in a string when it strips comments', () => {
    assert.match(stripSourceComments(`const u = 'http://x.test/a'; // note`), /http:\/\/x\.test\/a/);
    assert.ok(!stripSourceComments(`const u = 1; // note`).includes('note'));
  });

  it('on the real router: the pages, none of the skipped kinds, and the count a second way agrees', () => {
    const source = readFileSync(join(REPO_ROOT, 'client/src/app/app.routes.ts'), 'utf8');
    const { routes, skipped } = readRoutes();
    for (const wanted of ['login', 'brain', 'files/conflicts', 'settings/tokens', 'settings/media-processing']) {
      assert.ok(routes.includes(wanted), `${wanted} is a page the router serves`);
    }
    for (const unwanted of ['setup', 'oidc-callback', '**', 'settings/models', 'settings/duplicates', '', 'settings']) {
      assert.ok(!routes.includes(unwanted), `${JSON.stringify(unwanted)} is not a page to scan`);
    }
    assert.ok(routes.length >= 10, `the router derives only ${routes.length} routes`);
    // Second way: every page and layout carries one loadComponent; take away the layouts, setup and the callback.
    const loaders = (stripComments(source).match(/loadComponent:/g) ?? []).length;
    assert.equal(routes.length, loaders - skipped.layout - skipped.setup - skipped.oidcCallback);
  });
});

describe('theme detection reads the styles with comments stripped', () => {
  it('a prefers-color-scheme media query means more than one scheme', () => {
    const r = detectThemes([{ file: 'a.scss', text: '@media (prefers-color-scheme: dark) { body { color: white; } }' }]);
    assert.equal(r.schemed, true);
    assert.ok(r.evidence.length > 0);
  });

  for (const selector of ["[data-theme='dark'] body {}", '[data-bs-theme="dark"] a {}', ':root.dark { --c: #000; }', 'html.theme-dark a {}']) {
    it(`a theme selector (${selector}) means more than one scheme`, () => {
      assert.equal(detectThemes([{ file: 'a.scss', text: selector }]).schemed, true);
    });
  }

  it('a query that is only commented out does not count', () => {
    const text = '/* @media (prefers-color-scheme: dark) { a {} } */\n// [data-theme="dark"] a {}\nbody { color: black; }';
    assert.equal(detectThemes([{ file: 'a.scss', text }]).schemed, false);
  });

  it('the planted positive control is seen, then the same text commented out is not', () => {
    const live = '@media (prefers-color-scheme: dark) { body { color: white; } }';
    assert.equal(detectThemes([{ file: 'a.css', text: live }]).schemed, true);
    assert.equal(detectThemes([{ file: 'a.css', text: `/*${live}*/` }]).schemed, false);
  });

  it('a stylesheet with no scheme rule says one theme', () => {
    const r = detectThemes([{ file: 'a.scss', text: 'body { color: #111; background: #fff; }' }]);
    assert.equal(r.schemed, false);
    assert.deepEqual(r.evidence, []);
  });

  it('refuses an empty listing rather than reporting one theme about nothing', () => {
    assert.throws(() => detectThemes([]), /no style/i);
  });

  it('the client styles it reads on the real tree are a scan, not an empty list', () => {
    const files = readClientStyleSources();
    assert.ok(files.length >= 20, `only ${files.length} client style files were read`);
    assert.ok(files.some((f) => f.file.endsWith('styles.scss')));
    assert.equal(typeof detectThemes(files).schemed, 'boolean');
  });
});

describe('no module the unit tests import loads playwright up front', () => {
  it('the probes and their module name playwright only through createRequire or a dynamic load', () => {
    const files = readTrackedSources('tools/flow-checks', { ext: ['.mjs'], floor: 4 });
    assert.ok(files.some((f) => f.file.endsWith('_axe.mjs')));
    for (const { file, text } of files) {
      const code = stripComments(text);
      assert.ok(!/^\s*import[^;]*from\s*['"](?:@axe-core\/)?playwright['"]/m.test(code), `${file} imports playwright at the top`);
      assert.ok(!/^\s*import\s*['"](?:@axe-core\/)?playwright['"]/m.test(code), `${file} imports playwright at the top`);
    }
  });
});

/**
 * bundle-441 (Q-1085 R33; design 7, vet g3 S8, vet g2 T4): the deep scan also scans the Graph tab with a record open, as a scene after the
 * routes. A scene that was not scanned is a scan missing, so the verdict counts routes plus scenes; only the deep scan asks for scenes, so the
 * contrast and label probes are unchanged. The modules are loaded in the cases, so a missing one fails these cases, not the whole file.
 */
describe('the deep scan scans the Graph tab with a record open (R33)', () => {
  const scenesModule = () => import('../../tools/flow-checks/_axe-scenes.mjs');
  const SCENE_ROUTE = 'brain#graph, record open';
  const clean = { violations: [], incomplete: 0, passes: 1, extraViolations: [] };
  const ctxWith = (scenes) => ({ routes: ['brain'], scenes, schemes: ['light'], themes: { schemed: false }, token: 'probe-token' });

  it('the scan lists a scene for the Graph tab with a record open', async () => {
    const { SCENES } = await scenesModule();
    const graph = SCENES.find((s) => s.route === 'brain' && s.name === 'graph, record open');
    assert.ok(graph, `scenes: ${SCENES.map((s) => `${s.route}#${s.name}`).join(', ')}`);
    assert.equal(typeof graph.prepare, 'function');
  });

  it('the scan lists a scene for the Data model in its unavailable state, reached by the page refusing WebGL2 before it loads, not by the server (Q-1118 lens D)', async () => {
    const { SCENES } = await scenesModule();
    const scene = SCENES.find((s) => s.route === 'brain' && s.name === 'data model, unavailable');
    assert.ok(scene, `scenes: ${SCENES.map((s) => `${s.route}#${s.name}`).join(', ')}`);
    const steps = [];
    const locator = (selector) => { const l = { first: () => l, waitFor: async () => { steps.push(['waitFor', selector]); } }; return l; };
    const page = {
      addInitScript: async (fn) => { steps.push(['init', fn]); },
      goto: async (url) => { steps.push(['goto', url]); },
      locator,
      evaluate: async () => ({ button: { x: 12, y: 12, width: 280, height: 150 }, overlay: { x: 8, y: 8, width: 300, height: 200 }, words: { scrollHeight: 40, clientHeight: 40 } }),
    };
    await scene.prepare(page, { origin: 'http://probe.invalid', timeoutMs: 1 });
    const order = steps.map((s) => s[0]);
    assert.ok(order.indexOf('init') >= 0 && order.indexOf('init') < order.indexOf('goto'), `the page must refuse WebGL2 before it loads: ${order.join(', ')}`);
    assert.ok(steps.some((s) => s[0] === 'goto' && /tab=data-model/.test(s[1])), 'the scene does not open the Data model tab');
    assert.ok(steps.some((s) => s[0] === 'waitFor' && /app-data-model-tab/.test(s[1]) && /unavailable/.test(s[1])), 'the scene does not wait for the Data model\'s unavailable state');
    // the init script, run where a browser would run it: a canvas answers no WebGL2 context, and every other context as before
    const had = Object.getOwnPropertyDescriptor(globalThis, 'HTMLCanvasElement');
    class FakeCanvas { getContext(kind) { return `context:${kind}`; } }
    globalThis.HTMLCanvasElement = FakeCanvas;
    try {
      steps.find((s) => s[0] === 'init')[1]();
      const canvas = new FakeCanvas();
      assert.equal(canvas.getContext('webgl2'), null, 'the canvas still answers a WebGL2 context');
      assert.equal(canvas.getContext('2d'), 'context:2d', 'the canvas no longer answers a 2D context');
    } finally {
      if (had) Object.defineProperty(globalThis, 'HTMLCanvasElement', had); else delete globalThis.HTMLCanvasElement;
    }
  });

  /**
   * Q-1118 review 5, G-2: a list item scrolled to by a script focus (the canvas gives focus quietly, then the overlay opens) must show its whole ring
   * inside the overlay. A li scroll-margin does nothing (focus scrolls the button), so the browser is what shows it: the unavailable scene script-focuses
   * the item with the most relationships and measures. The page here is a stub that answers the measurement; the scene throws when the focused
   * button's box lies outside the overlay's box inset by the ring (2 px at 1 px out, 3 px).
   */
  it('the unavailable scene script-focuses the item with the most relationships and fails when its button lies outside the overlay inset by the ring (G-2)', async () => {
    const { SCENES } = await scenesModule();
    const scene = SCENES.find((s) => s.route === 'brain' && s.name === 'data model, unavailable');
    assert.ok(scene, 'the unavailable scene is not listed');
    const overlay = { x: 8, y: 8, width: 300, height: 200 }, ringPx = 3;
    const run = async (button) => {
      const measured = [];
      const locator = () => { const l = { first: () => l, waitFor: async () => {} }; return l; };
      const page = { addInitScript: async () => {}, goto: async () => {}, locator, evaluate: async (fn) => { measured.push(String(fn)); return { button, overlay, words: { scrollHeight: 40, clientHeight: 40 } }; } };
      await scene.prepare(page, { origin: 'http://probe.invalid', timeoutMs: 1 });
      return measured;
    };
    const measured = await run({ x: 8 + ringPx, y: 8 + ringPx, width: 300 - 2 * ringPx, height: 200 - 2 * ringPx });
    assert.equal(measured.length, 2, 'the scene did not measure both the longest and the last item against the overlay (D7-2)');
    assert.match(measured[0], /\.blur\(\)[\s\S]*\.focus\(/, 'the scene does not close the overlay before it script-focuses the item (D7-2: the closed-then-open path)');
    assert.match(measured[0], /\.at\(-1\)/, 'the scene does not pick the last item, the one a stale scroll position puts off the overlay (D7-2)');
    assert.match(measured[0], /\.focus\(/, 'the scene does not script-focus the item');
    assert.match(measured[0], /textContent/, 'the scene does not pick the item by the length of its text (the most relationships)');
    assert.match(measured[0], /getBoundingClientRect/, 'the scene does not read boxes');
    for (const [edge, button] of Object.entries({
      top: { x: 20, y: 8 + ringPx - 1, width: 100, height: 100 },
      bottom: { x: 20, y: 20, width: 100, height: 200 - 20 + 8 - ringPx + 1 },
      left: { x: 8 + ringPx - 1, y: 20, width: 100, height: 100 },
      right: { x: 20, y: 20, width: 300 + 8 - ringPx + 1 - 20, height: 100 },
    })) await assert.rejects(run(button), /ring/, `a button whose ${edge} edge is inside the ring's reach of the overlay's edge passed`);
  });

  /**
   * Q-1118 review 6, R6-1 (lens H-1) and lens H-2: the measuring function the scene hands to the browser is run here against a fake document, so what it
   * reads from the elements is tested, not only what the Node side does with a canned answer. The overlay is a `ul` with a 1 px border: its scrollport,
   * the edge a ring is clipped at, is the padding box (clientTop, clientLeft, clientWidth, clientHeight), 1 px inside its border box. The longest item's
   * words are clamped to a whole line, and its "+K more" is last in them: they must fit (scrollHeight <= clientHeight) or the cue is cut off.
   */
  describe('the unavailable scene measures the overlay\'s padding box and the longest item\'s words in the browser (R6-1, H-2)', () => {
    const BORDER = 1, RING = 3;
    const rect = (x, y, width, height) => ({ getBoundingClientRect: () => ({ x, y, width, height }) });
    const fits = { scrollHeight: 40, clientHeight: 40 };
    /**
     * A fake document: the overlay's border box at (8, 8), 300 x 200, with a 1 px border; two items, the longer one's button at `buttonY`. An item has a
     * "+K more" cue when the page gives its shown words aria-hidden (a screen reader's copy follows them): `longWords` / `shortWords` are the words of
     * an item that has the cue, null for an item with none.
     */
    const fakeDocument = ({ buttonY, words = fits, longWords = words, shortWords = null }) => {
      const ul = { ...rect(8, 8, 300, 200), clientTop: BORDER, clientLeft: BORDER, clientWidth: 300 - 2 * BORDER, clientHeight: 200 - 2 * BORDER };
      const item = (text, y, cueWords) => ({
        textContent: text, ...rect(20, y, 100, 100), closest: () => ul, focus() {},
        querySelector: (sel) => (sel === '.dl-words[aria-hidden="true"]' ? cueWords : sel === '.dl-words' ? (cueWords ?? fits) : null),
      });
      const buttons = [item('Short 1 record', 20, shortWords), item('Long-named type 9 records; 40 relationships', buttonY, longWords)];
      return { activeElement: { blur() {} }, querySelectorAll: () => buttons };
    };
    const runIn = async (doc) => {
      const { SCENES } = await scenesModule();
      const scene = SCENES.find((s) => s.route === 'brain' && s.name === 'data model, unavailable');
      const locator = () => { const l = { first: () => l, waitFor: async () => {} }; return l; };
      const page = { addInitScript: async () => {}, goto: async () => {}, locator, evaluate: async (fn, arg) => fn(arg) };
      const had = { document: Object.getOwnPropertyDescriptor(globalThis, 'document'), raf: Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame') };
      Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'requestAnimationFrame', { value: (cb) => cb(0), configurable: true, writable: true });
      try {
        await scene.prepare(page, { origin: 'http://probe.invalid', timeoutMs: 1 });
      } finally {
        for (const [name, d] of [['document', had.document], ['requestAnimationFrame', had.raf]]) { if (d) Object.defineProperty(globalThis, name, d); else delete globalThis[name]; }
      }
    };
    it('a button 3 px inside the border box, so its ring is clipped by the 1 px border, fails at its top edge; 4 px inside passes (R6-1)', async () => {
      await assert.rejects(runIn(fakeDocument({ buttonY: 8 + RING, words: fits })), /top edge/, 'a ring clipped by the overlay\'s border passed: the check measured from the border box');
      await runIn(fakeDocument({ buttonY: 8 + BORDER + RING, words: fits }));
    });

    it('the longest item\'s words fail when they overflow, so the "+K more" is cut, naming the item; words that fit pass (H-2)', async () => {
      await assert.rejects(runIn(fakeDocument({ buttonY: 20, words: { scrollHeight: 60, clientHeight: 40 } })), /Long-named type[\s\S]*\+K more|\+K more[\s\S]*Long-named type/, 'words that overflow their clamp passed');
      await runIn(fakeDocument({ buttonY: 20, words: fits }));
    });

    it('the cue is measured on the item that has one, not on the longest text: a longest item with no "+K more" does not stand in for it (lens I-1)', async () => {
      const overflow = { scrollHeight: 60, clientHeight: 40 };
      // the longest item has 6 or fewer ends (no cue, its words fit); the short-named one has more (a cue, its words overflow): its "+K more" is cut
      await assert.rejects(runIn(fakeDocument({ buttonY: 20, longWords: null, shortWords: overflow })), /Short 1 record[\s\S]*\+K more/, 'the cue of the item that has one was never measured');
      await runIn(fakeDocument({ buttonY: 20, longWords: null, shortWords: fits }));
    });

    it('when no item has a cue the check says so in its output instead of passing silently (lens I-1)', async () => {
      const said = [], write = process.stderr.write;
      process.stderr.write = (chunk) => { said.push(String(chunk)); return true; };
      try { await runIn(fakeDocument({ buttonY: 20, longWords: null })); } finally { process.stderr.write = write; }
      assert.match(said.join(''), /no list item[\s\S]*\+K more/, `the check printed: ${JSON.stringify(said)}`);
    });
  });

  it('the verdict counts the scenes: a scene not scanned is a scan missing, never a pass', async () => {
    const { SCENES } = await scenesModule();
    const { judgeScan, CannotAnswer } = await import('../../tools/flow-checks/_axe.mjs');
    const routeOnly = { scans: [{ route: 'brain', scheme: 'light', result: clean }], unreached: [], colours: { light: 'a on b' } };
    assert.throws(() => judgeScan(ctxWith(SCENES), routeOnly, { what: 'axe' }), CannotAnswer);
    const both = { ...routeOnly, scans: [...routeOnly.scans, ...SCENES.map((s) => ({ route: `${s.route}#${s.name}`, scheme: 'light', result: clean }))] };
    assert.equal(judgeScan(ctxWith(SCENES), both, { what: 'axe' }).verdict, 'holds');
    assert.ok(both.scans.some((s) => s.route === SCENE_ROUTE));
  });

  it('only the deep scan asks for the scenes; the contrast and label probes scan the routes alone', () => {
    const read = (name) => stripSourceComments(readFileSync(probePath(name), 'utf8'));
    assert.match(read('check-i-accessibility-i18n-deep-automated-scan'), /scanPages\([^)]*\bscenes\b/s);
    assert.doesNotMatch(read('check-i-a11y-contrast-both-themes'), /\bscenes\b/);
    assert.doesNotMatch(read('check-i-a11y-form-label-association'), /\bscenes\b/);
  });
});
