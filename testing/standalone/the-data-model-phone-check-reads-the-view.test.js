/**
 * The Data model phone check reads the classes the phone view draws (Q-1060, vet A6).
 *
 * ## What it prevents
 *
 * testing/data-model-phone-check.mjs drives a browser at phone sizes and finds the phone view's picker, drawing, boxes and lines by their
 * `pv-` classes. It is plain JavaScript run against a browser, so it cannot import the component and repeats the names. A class renamed in
 * client/src/app/pages/brain/data-model/phone-view.component.ts only would leave the check finding no box and no line, and "every line end on a
 * box face" would hold over nothing. This reads both files, comments stripped, and holds every `pv-` class the check names to one the
 * component's template writes.
 *
 * Run: node --test testing/standalone/the-data-model-phone-check-reads-the-view.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { namesPastTheirCard, textScale, TEXT_FLOOR_PX } from '../data-model-phone-check.mjs';

const VIEW = 'client/src/app/pages/brain/data-model/phone-view.component.ts';
const CHECK = 'testing/data-model-phone-check.mjs';

/**
 * A source with its block, line and HTML comments removed (a line comment only where `//` starts the comment, not inside a URL): a class in a
 * template's `<!-- … -->` is not written, so it must not count as written.
 */
const stripComments = (text) => text.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1');

/** The `pv-` classes a selector string of the check names: `.pv-box` in any quoted string. */
const checkClasses = (text) => [...new Set([...stripComments(text).matchAll(/['"`][^'"`\n]*['"`]/g)]
  .flatMap((m) => [...m[0].matchAll(/\.(pv-[a-z-]+)/g)].map((c) => c[1])))].sort();

/** The `pv-` classes a template writes: in a `class="…"` attribute, or bound as `[class.pv-…]`. */
const viewClasses = (text) => {
  const src = stripComments(text), out = new Set();
  for (const m of src.matchAll(/\sclass="([^"]*)"/g)) for (const c of m[1].split(/\s+/)) if (c.startsWith('pv-')) out.add(c);
  for (const m of src.matchAll(/\[class\.(pv-[a-z-]+)\]/g)) out.add(m[1]);
  return [...out].sort();
};

describe('the Data model phone check reads the view', () => {
  it('the readers find the classes in a selector and in a template, and none in a comment', () => {
    assert.deepEqual(checkClasses(`const S = { box: 'svg g.pv-box', line: "polyline.pv-line" }; // '.pv-gone'\n/* '.pv-old' */`), ['pv-box', 'pv-line']);
    assert.deepEqual(viewClasses(`<g class="pv-box other" [class.pv-sel]="x"><!-- --> /* class="pv-old" */`), ['pv-box', 'pv-sel']);
  });

  it('a class inside an HTML comment of the template is not counted as written (review 1060 #4)', () => {
    assert.deepEqual(viewClasses(`<g class="pv-box"></g><!-- <g class="pv-ghost"> was the box --><!--\n<p class="pv-old"></p>\n-->`), ['pv-box']);
  });

  it('the text-scale row fails a drawing whose name text is drawn below the floor, and holds one at or above it (review 1060 #3)', () => {
    // y-flows' widest drawing, 376 px, at the three widths the check opens: 12 px names drawn at about 11.9, 11.5 and 10.2 px
    for (const w of [374, 360, 320]) assert.equal(textScale({ drawnWidth: w, viewBoxWidth: 376 }).ok, true, `${w} px`);
    // a drawing three times as wide shrinks the names to 4 px: the row the old "ends inside the viewport" never failed
    const small = textScale({ drawnWidth: 374, viewBoxWidth: 1128 });
    assert.equal(small.ok, false);
    assert.ok(small.px < TEXT_FLOOR_PX);
    for (const bad of [{ drawnWidth: 0, viewBoxWidth: 376 }, { drawnWidth: 374, viewBoxWidth: 0 }, { drawnWidth: Number.NaN, viewBoxWidth: 376 }]) {
      assert.equal(textScale(bad).ok, false, `an unmeasured drawing ${JSON.stringify(bad)} holds`);
    }
  });

  it('the name-length row names each name whose drawn length passes its card\'s room, and an unmeasured one (review 1060 #2)', () => {
    const cards = [
      { name: 'Phase', length: 34.2, room: 128 },
      { name: '東京数据模型東京数据…', length: 131, room: 128 },
      { name: 'edge', length: 128.4, room: 128 },
      { name: 'gone', length: Number.NaN, room: 128 },
    ];
    assert.deepEqual(namesPastTheirCard(cards), ['東京数据模型東京数据…', 'gone']);
    assert.deepEqual(namesPastTheirCard([]), []);
  });

  it('every pv- class the check names is a class the phone view writes', () => {
    const named = checkClasses(readFileSync(CHECK, 'utf8'));
    assert.ok(named.length >= 4, `${CHECK} names ${named.length} pv- classes; it needs the picker, the drawing, the boxes and the lines`);
    const written = new Set(viewClasses(readFileSync(VIEW, 'utf8')));
    const missing = named.filter((c) => !written.has(c));
    assert.deepEqual(missing, [], `${CHECK} looks for classes ${VIEW} never writes`);
  });
});
