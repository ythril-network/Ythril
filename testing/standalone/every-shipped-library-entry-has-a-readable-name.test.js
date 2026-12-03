/**
 * Every Schema Library entry the product ships has a readable name in en and de (Q-950).
 *
 * ## What it prevents
 *
 * The client shows a shipped entry under the translation `schemaLib.shipped.<schemaGroup>.<typeName>`. A shipped file added without
 * that key is shown under its spaced type name (`has condition`) in every language, and nothing else goes red: the client's key scan
 * cannot see a key built at runtime. So the shipped files themselves are the list, read from the tracked tree (`git ls-files`), never a
 * hand list, and each must have a non-empty name in en.json and de.json that is not its dotted stored name.
 *
 * Run: node --test testing/standalone/every-shipped-library-entry-has-a-readable-name.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { trackedSources, REPO_ROOT } from './_sources.mjs';

/** The product ships 25 today; fewer than 20 means the listing looked in the wrong place. */
const SHIPPED_FILES = trackedSources('server/src/extractor/conversation/schemas', { ext: ['.json'], floor: 20 });
const LOCALES = ['en', 'de'];
const words = Object.fromEntries(LOCALES.map(l => [l, JSON.parse(readFileSync(join(REPO_ROOT, 'client/public/assets/i18n', `${l}.json`), 'utf8'))]));

describe('every shipped library entry has a readable name', () => {
  it('each shipped file names its group and type, the two parts of its key', () => {
    const unkeyed = SHIPPED_FILES.filter(f => {
      const e = JSON.parse(readFileSync(join(REPO_ROOT, f), 'utf8'));
      return !(typeof e.schemaGroup === 'string' && e.schemaGroup && typeof e.typeName === 'string' && e.typeName);
    });
    assert.deepEqual(unkeyed, [], 'shipped files without a schemaGroup and typeName');
  });

  for (const locale of LOCALES) {
    it(`${locale}.json names every shipped entry, and not by its stored name`, () => {
      const missing = [];
      for (const f of SHIPPED_FILES) {
        const e = JSON.parse(readFileSync(join(REPO_ROOT, f), 'utf8'));
        const key = `schemaLib.shipped.${e.schemaGroup}.${e.typeName}`;
        const text = words[locale][key];
        if (typeof text !== 'string' || !text.trim() || text === e.name) missing.push(`${key}  (${f})`);
      }
      assert.deepEqual(missing, [], `${locale}.json lacks a readable name for these shipped entries`);
    });
  }
});
