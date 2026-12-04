/**
 * The words on a model card's Test or Verify result pill fit the card, in every language the client ships.
 *
 * ## What it prevents
 *
 * A status pill never wraps (`white-space: nowrap`, client/src/app/shared/status-pill.component.ts), so a long label runs
 * past the card's edge and is cut off. bundle-04's drive (2026-12-04) found the decision card's new "Host answers · key not
 * checked until the host is acknowledged" pill clipped at a card about 395 px wide; nothing failed, because no check held
 * a pill label to a length. The explanation belongs in the hint beside the pill, which wraps.
 *
 * ## The rule
 *
 * Every translation key the result-pill label functions of the media-processing state service can return
 * (`testPillLabelKey`, `verifyPillLabelKey`) has, in every tracked locale file, a value of at most MAX_PILL_CHARS
 * characters. The keys are read from the functions' own source (comments stripped), so a label added there is covered
 * without editing this file; the locale files are listed by git, so a new language is covered too.
 *
 * Run: node --test testing/standalone/a-model-result-pill-label-fits-its-card.test.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { trackedSources, REPO_ROOT } from './_sources.mjs';
import { stripComments } from './_strip-comments.mjs';

/** The longest label a result pill may carry: the longest one shipped before bundle-04 fits a narrow card with room. */
const MAX_PILL_CHARS = 32;
const SERVICE = 'client/src/app/pages/settings/media-processing/media-processing-state.service.ts';
const TYPES = 'client/src/app/pages/settings/media-processing/media-processing.types.ts';
const LABEL_FUNCTIONS = ['testPillLabelKey', 'verifyPillLabelKey'];

/** The body of a class method, from its declaration line to the closing brace at its own indentation. */
function methodBody(src, name) {
  const decl = new RegExp(`^( *)${name}\\(`, 'm').exec(src);
  assert.ok(decl, `${SERVICE} has no method ${name}: the label functions moved, so this check reads nothing`);
  const end = src.indexOf(`\n${decl[1]}}`, decl.index);
  assert.ok(end > decl.index, `${name} has no closing brace at its own indentation`);
  return src.slice(decl.index, end);
}

/**
 * The outcomes a Verify result can carry, read from the client's `VerifyResult` type: `verifyPillLabelKey` builds its key
 * from the outcome with a template, so the keys are not literals in its body.
 */
function verifyOutcomes() {
  const types = stripComments(readFileSync(join(REPO_ROOT, TYPES), 'utf8'));
  const decl = /interface VerifyResult\s*\{[^}]*?\boutcome:\s*([^;]+);/.exec(types);
  assert.ok(decl, `${TYPES} has no VerifyResult.outcome union: the verify labels cannot be listed`);
  return [...decl[1].matchAll(/'([\w-]+)'/g)].map(m => m[1]);
}

/** `still-loading` -> `stillLoading`, as the template's ternary and every other key spell it. */
const camel = s => s.replace(/-(\w)/g, (_, c) => c.toUpperCase());

/** Every translation key the label functions can return, read from their source. */
function pillLabelKeys() {
  const src = stripComments(readFileSync(join(REPO_ROOT, SERVICE), 'utf8'));
  const keys = new Set();
  for (const fn of LABEL_FUNCTIONS) {
    const body = methodBody(src, fn);
    for (const m of body.matchAll(/'(mediaProcessing\.[\w.]+)'/g)) keys.add(m[1]);
    // A template key (`mediaProcessing.verify.${...}`) takes every outcome of the result it labels.
    const template = /`(mediaProcessing\.[\w.]+\.)\$\{/.exec(body);
    if (template) for (const outcome of verifyOutcomes()) keys.add(template[1] + camel(outcome));
  }
  return [...keys];
}

test('the label functions are read: they return the credential-rejected and model-answered labels', () => {
  const keys = pillLabelKeys();
  // Identities, not a count: a reader that looked in the wrong place finds neither.
  assert.ok(keys.includes('mediaProcessing.test.authRejected'), `keys read: ${keys.join(', ')}`);
  assert.ok(keys.some(k => k.startsWith('mediaProcessing.verify.')), `no verify label read: ${keys.join(', ')}`);
});

test(`every result-pill label is at most ${MAX_PILL_CHARS} characters in every locale`, () => {
  const keys = pillLabelKeys();
  const locales = trackedSources('client/public/assets/i18n', { ext: ['.json'], floor: 3 });
  const tooLong = [];
  for (const file of locales) {
    const values = JSON.parse(readFileSync(join(REPO_ROOT, file), 'utf8'));
    for (const key of keys) {
      const text = values[key];
      assert.equal(typeof text, 'string', `${file} has no value for ${key}`);
      if ([...text].length > MAX_PILL_CHARS) tooLong.push(`${file} ${key} (${[...text].length}): "${text}"`);
    }
  }
  assert.deepEqual(tooLong, [], `a pill never wraps, so these labels run past the card; shorten them and put the reason in the hint:\n${tooLong.join('\n')}`);
});
