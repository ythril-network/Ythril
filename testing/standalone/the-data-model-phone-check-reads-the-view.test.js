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
import * as phone from '../data-model-phone-check.mjs';
import { Unmeasured } from '../_shared/bench-browser.mjs';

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

  it('the panel bar row fails a bar another element covers at its centre, one off the screen and one not measured (drive DR1)', () => {
    const bar = { top: 700, bottom: 744, width: 295, height: 44 };
    assert.equal(phone.barTappable({ box: bar, viewportHeight: 844, topmostInBar: true }), true);
    // the trigger: the Details bar drawn over the Statistics bar, so the element at the centre of Statistics was Details'
    assert.equal(phone.barTappable({ box: bar, viewportHeight: 844, topmostInBar: false }), false, 'a covered bar held');
    assert.equal(phone.barTappable({ box: bar, viewportHeight: 844, topmostInBar: undefined }), false, 'a bar whose top element was not read held');
    assert.equal(phone.barTappable({ box: { ...bar, top: 900, bottom: 944 }, viewportHeight: 844, topmostInBar: true }), false, 'a bar below the screen held');
    assert.equal(phone.barTappable({ box: { ...bar, width: 0 }, viewportHeight: 844, topmostInBar: true }), false, 'a bar with no width held');
    assert.equal(phone.barTappable({ box: null, viewportHeight: 844, topmostInBar: true }), false, 'a missing bar held');
  });

  it('the line-end row holds on a type with no joins, and fails on lines missing between two boxes or on an end off its box (drive DR2)', () => {
    assert.equal(phone.lineEndsHold({ lines: 0, boxes: 1, off: [] }), true, 'a single type, no lines, failed');
    assert.equal(phone.lineEndsHold({ lines: 0, boxes: 2, off: [] }), false, 'two boxes drawn with no line between them held');
    assert.equal(phone.lineEndsHold({ lines: 0, boxes: 0, off: [] }), false, 'a drawing with no box held');
    assert.equal(phone.lineEndsHold({ lines: 3, boxes: 4, off: [] }), true);
    assert.equal(phone.lineEndsHold({ lines: 3, boxes: 4, off: ['12,40'] }), false, 'an end off its box held');
  });

  it('the check reads lines only once routing has ended, and a line with no points is a failed row, not a crash (drive D4)', () => {
    // the trigger: a polyline whose shot had not left carried no points attribute, and the read of its end threw
    assert.equal(typeof phone.routingEnded, 'function', `${CHECK} exports no routingEnded`);
    assert.equal(phone.routingEnded({ hairs: 0, moving: 0 }), true);
    assert.equal(phone.routingEnded({ hairs: 1, moving: 0 }), false, 'a routing still going held');
    assert.equal(phone.routingEnded({ hairs: 0, moving: 2 }), false, 'a line still moving held');
    assert.equal(phone.routingEnded({ hairs: undefined, moving: 0 }), false, 'an unread hairline held');
    assert.equal(phone.lineEndsHold({ lines: 2, boxes: 3, off: ['no points'] }), false, 'a line with no points held');
  });

  it('the focus row fails a focused box drawn no thicker than the unfocused one, or not measured (lens B1)', () => {
    assert.equal(phone.focusRingShows({ before: 1.5, after: 2.5 }), true);
    // the trigger: the selected rule came after the focus rule, so focusing the selected box changed nothing
    assert.equal(phone.focusRingShows({ before: 1.5, after: 1.5 }), false, 'a focus that changed nothing held');
    assert.equal(phone.focusRingShows({ before: 2.5, after: 1.5 }), false);
    assert.equal(phone.focusRingShows({ before: Number.NaN, after: 2.5 }), false);
    assert.equal(phone.focusRingShows({ before: 1.5, after: undefined }), false);
  });

  it('the check refuses a base the owner\'s way: through the shared guard, as a measurement not taken', () => {
    assert.equal(phone.checkedBase('http://127.0.0.1:3270', ''), 'http://127.0.0.1:3270');
    for (const bad of ['http://127.0.0.1:3210', 'https://ythril.home.example', '']) {
      assert.throws(() => phone.checkedBase(bad, ''), Unmeasured, `${bad || 'no base'} was let through`);
    }
    assert.equal(phone.checkedBase('http://127.0.0.1:3210', 'http://127.0.0.1:3210'), 'http://127.0.0.1:3210', 'the override naming the base did not admit it');
  });

  it('the check applies each of those rules in its rows', () => {
    const src = stripComments(readFileSync(CHECK, 'utf8'));
    for (const fn of ['barTappable', 'lineEndsHold', 'focusRingShows', 'checkedBase', 'routingEnded']) {
      assert.ok(new RegExp(`\\b${fn}\\(`).test(src.replace(new RegExp(`export function ${fn}\\(`), '')), `${CHECK} never calls ${fn}`);
    }
  });

  it('every pv- class the check names is a class the phone view writes', () => {
    const named = checkClasses(readFileSync(CHECK, 'utf8'));
    assert.ok(named.length >= 4, `${CHECK} names ${named.length} pv- classes; it needs the picker, the drawing, the boxes and the lines`);
    const written = new Set(viewClasses(readFileSync(VIEW, 'utf8')));
    const missing = named.filter((c) => !written.has(c));
    assert.deepEqual(missing, [], `${CHECK} looks for classes ${VIEW} never writes`);
  });
});
