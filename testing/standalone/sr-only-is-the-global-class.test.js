/**
 * The visually hidden class is declared once, in client/src/styles.scss; no component or style file writes its own `.sr-only` rule.
 *
 * ## Why this gate exists
 *
 * `.sr-only` is a global class (styles.scss): it keeps text for a screen reader and takes it off the screen with a 1 px box and a clip. A
 * component that declares its own copy of the rule shadows the global one inside its view, so a change to the global class (the Data model
 * list's overlay, which undoes the clip while the list holds focus, bundle-431 Q-1059, design 4 and 10.9) misses it, and two copies drift
 * (the media-processing tools tab carried one written with another clip spelling and another border declaration). Bundle-431 found that copy
 * and bought this gate.
 *
 * ## The rule
 *
 * In every tracked client source and style file (`.ts`, `.scss`, `.css`, `.html` under client/src, through `git ls-files`), other than
 * styles.scss, a CSS rule whose selector names the class `.sr-only` and whose body declares a clip and a 1 px width or height is refused. A use
 * of the class in markup (`class="sr-only"`), a rule for another class, and a rule that undoes the clip are not. A copy that is legitimate is
 * named in `sr-only-is-the-global-class.allow.json` with its reason and a reviewBy date; the count of entries is part of the run.
 *
 * ## It cannot pass vacuously
 *
 * The files come from `git ls-files` through `_sources.mjs` (floor included). The detector is proven first on planted copies of the rule styles.scss
 * holds (read from that file, never typed here): as a component's style block, written on one line as a hand copy was, renamed to another class,
 * and inside a comment. Comments are blanked before matching (TS and CSS block comments, HTML comments), and a reported line is the original's.
 *
 * Run: node --test testing/standalone/sr-only-is-the-global-class.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT, trackedSources } from './_sources.mjs';
import { blankComments } from './_strip-comments.mjs';

const ALLOW = JSON.parse(readFileSync(new URL('./sr-only-is-the-global-class.allow.json', import.meta.url), 'utf8'));
const ENTRIES = ALLOW.entries;
const GLOBAL = 'client/src/styles.scss';
const FILE_FLOOR = 500;
const EXT = ['.ts', '.scss', '.css', '.html'];

/** Every character of a match blanked, newlines kept, so line numbers stay the original's. */
const blankMatch = (m) => m.replace(/[^\n]/g, ' ');

/** The source with its comments blanked: TS and SCSS comments by the shared tokenizer, then CSS block comments inside strings, and HTML comments. */
function codeOf(src, file) {
  const text = src.replace(/\r\n/g, '\n');
  const tokens = file.endsWith('.html') ? text : blankComments(text);
  return tokens.replace(new RegExp('/\\*[\\s\\S]*?\\*/', 'g'), blankMatch).replace(new RegExp('<!--[\\s\\S]*?-->', 'g'), blankMatch);
}

/**
 * The hand copies of the `.sr-only` rule in one file: [{ line }], the line of the class in its selector. A rule is the innermost `selector { body }`;
 * it is a copy when its selector names the class `.sr-only` (not `.sr-only-x`) and its body declares a clip and a 1 px width or height.
 */
export function srOnlyCopies(src, file = 'planted.ts') {
  const code = codeOf(src, file);
  const found = [];
  for (const m of code.matchAll(new RegExp('([^{}]*)\\{([^{}]*)\\}', 'g'))) {
    const [, selector, body] = m;
    const cls = new RegExp('\\.sr-only(?![\\w-])').exec(selector);
    if (!cls) continue;
    const clips = new RegExp('(^|[\\s;{])clip(-path)?\\s*:').test(body);
    const tiny = new RegExp('(^|[\\s;{])(width|height)\\s*:\\s*1px\\b').test(body);
    if (clips && tiny) found.push({ line: code.slice(0, m.index + cls.index).split('\n').length });
  }
  return found;
}

/** The global rule as styles.scss writes it: from its selector to the closing brace. The plants below are made from it. */
function globalRule() {
  const text = readFileSync(join(REPO_ROOT, GLOBAL), 'utf8').replace(/\r\n/g, '\n');
  const at = text.search(new RegExp('^\\.sr-only\\s*\\{', 'm'));
  assert.ok(at >= 0, `${GLOBAL} declares no .sr-only rule at the start of a line: the plants have nothing to copy`);
  return text.slice(at, text.indexOf('}', at) + 1);
}

const asComponent = (css) => `import { Component } from '@angular/core';\n@Component({\n  selector: 'app-planted',\n  styles: [\`\n    ${css}\n  \`],\n  template: '',\n})\nexport class PlantedComponent {}\n`;
const read = (file) => readFileSync(join(REPO_ROOT, file), 'utf8');
const sources = () => trackedSources('client/src', { ext: EXT, floor: FILE_FLOOR, exclude: [GLOBAL] });

describe('the detector, on planted copies of the global rule', () => {
  const rule = globalRule();

  it('finds the rule in styles.scss itself, where it belongs', () => {
    assert.equal(srOnlyCopies(read(GLOBAL), GLOBAL).length, 1, 'the detector does not see the very rule it guards');
  });

  it('flags the rule copied into a component\'s styles, at the line of its selector', () => {
    assert.deepEqual(srOnlyCopies(asComponent(rule)), [{ line: 5 }]);
  });

  it('flags the rule written on one line, as a hand copy is', () => {
    assert.deepEqual(srOnlyCopies(asComponent(rule.replace(/\s+/g, ' '))), [{ line: 5 }]);
  });

  it('flags the rule in a style file', () => {
    assert.deepEqual(srOnlyCopies(`.x { color: red; }\n${rule}\n`, 'planted.scss'), [{ line: 2 }]);
  });

  it('does not flag the rule renamed to another class, or inside a comment', () => {
    assert.deepEqual(srOnlyCopies(asComponent(rule.replace('.sr-only', '.sr-only-label'))), []);
    assert.deepEqual(srOnlyCopies(asComponent(`/* ${rule} */`)), []);
    assert.deepEqual(srOnlyCopies(`<!-- ${rule} -->\n<span class="sr-only">x</span>\n`, 'planted.html'), []);
  });

  it('does not flag the class used in markup, or a rule that undoes the clip', () => {
    assert.deepEqual(srOnlyCopies("@Component({ template: '<span class=\"sr-only\">{{ x }}</span>' })\nexport class A {}\n"), []);
    assert.deepEqual(srOnlyCopies(asComponent('.sr-only.sr-overlay { position: absolute; width: auto; height: auto; clip: auto; }')), []);
  });
});

describe('the client', () => {
  const files = sources();

  it(`reads at least ${FILE_FLOOR} tracked client sources and styles (read ${files.length}), so an empty listing cannot pass`, () => {
    assert.ok(files.length >= FILE_FLOOR, `only ${files.length} files were read`);
    for (const f of ['client/src/app/pages/settings/media-processing/tools-tab.component.ts', 'client/src/app/pages/graph/graph-cloud-sr-list.component.ts']) {
      assert.ok(files.includes(f), `${f} is not among the files read: it moved, and this gate would pass over it`);
    }
  });

  it('no file but styles.scss declares the .sr-only rule, unless the allowlist names it', (t) => {
    t.diagnostic(`exceptions: ${ENTRIES.length}`);
    const open = [];
    for (const file of files) {
      for (const c of srOnlyCopies(read(file), file)) if (!ENTRIES.some((e) => e.file === file)) open.push(`${file}:${c.line}`);
    }
    assert.deepEqual(open, [],
      'a hand copy of .sr-only shadows the global class in its view and drifts from it. Use the global class (client/src/styles.scss) and delete '
      + 'the copy; a copy that must stay goes in sr-only-is-the-global-class.allow.json with a reason and a reviewBy date.');
  });
});

describe(`the allowlist (${ENTRIES.length} entries)`, () => {
  const today = new Date().toISOString().slice(0, 10);

  it('every entry has a file, a reason of three words or more and a reviewBy date, none past it', () => {
    const bad = ENTRIES.filter((e) => !(typeof e.file === 'string' && e.file
      && typeof e.reason === 'string' && e.reason.trim().split(/\s+/).length >= 3
      && typeof e.reviewBy === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(e.reviewBy) && e.reviewBy >= today));
    assert.deepEqual(bad.map((e) => e.file), [], 'each entry needs file, reason (3+ words) and a reviewBy (YYYY-MM-DD) not in the past');
  });

  it('every entry is a file this gate reads and still holds a copy', () => {
    const files = sources();
    const stale = ENTRIES.filter((e) => !files.includes(e.file) || srOnlyCopies(read(e.file), e.file).length === 0);
    assert.deepEqual(stale.map((e) => e.file), [], 'the file moved or holds no copy any more: remove the entry');
  });
});
