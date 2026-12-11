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

const VIEW = 'client/src/app/pages/brain/data-model/phone-view.component.ts';
const CHECK = 'testing/data-model-phone-check.mjs';

/** A source with its block and line comments removed (a line comment only where `//` starts the comment, not inside a URL). */
const stripComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1');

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

  it('every pv- class the check names is a class the phone view writes', () => {
    const named = checkClasses(readFileSync(CHECK, 'utf8'));
    assert.ok(named.length >= 4, `${CHECK} names ${named.length} pv- classes; it needs the picker, the drawing, the boxes and the lines`);
    const written = new Set(viewClasses(readFileSync(VIEW, 'utf8')));
    const missing = named.filter((c) => !written.has(c));
    assert.deepEqual(missing, [], `${CHECK} looks for classes ${VIEW} never writes`);
  });
});
