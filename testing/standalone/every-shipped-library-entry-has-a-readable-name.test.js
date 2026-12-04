/**
 * Every Schema Library entry the product ships has a readable name in every shipped locale (Q-950).
 *
 * ## What it prevents
 *
 * The client shows a shipped entry under the translation `schemaLib.shipped.<stored name>` (the stored name is
 * `<schemaGroup>.<typeName>` for a shipped file; the key is the stored name because the type name and group are editable). A shipped file
 * added without that key is shown under its spaced name (`has condition`) in every language, and nothing else goes red: the client's key scan
 * cannot see a key built at runtime. So the shipped files themselves are the list, read from the tracked tree (`git ls-files`), never a
 * hand list, and each must have a non-empty name in every locale file under client/public/assets/i18n (listed from the tracked tree, never by
 * hand, so a locale added later is held to it) that is not its dotted stored name. The name of a relation keeps its direction: pl
 * `member_of` and `part_of` are verbs ("Jest członkiem"), not the bare noun "Członek" that no longer says which end is the member.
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
/** Every locale file the client ships, from the tracked tree: en, de and pl today, and any later one is held to the same rule. */
const LOCALE_FILES = trackedSources('client/public/assets/i18n', { ext: ['.json'], floor: 3 });
const LOCALES = LOCALE_FILES.map(f => f.slice(f.lastIndexOf('/') + 1, -'.json'.length)).sort();
const words = Object.fromEntries(LOCALE_FILES.map(f => [f.slice(f.lastIndexOf('/') + 1, -'.json'.length), JSON.parse(readFileSync(join(REPO_ROOT, f), 'utf8'))]));

describe('every shipped library entry has a readable name', () => {
  it('the locale list is read from the tracked tree and holds en, de and pl', () => {
    assert.ok(['en', 'de', 'pl'].every(l => LOCALES.includes(l)), `locales found: ${LOCALES.join(', ')}`);
  });

  it('pl names the member_of and part_of edges with their direction, not as a bare noun', () => {
    assert.equal(words.pl['schemaLib.shipped.conversation.member_of'], 'Jest członkiem');
    assert.equal(words.pl['schemaLib.shipped.conversation.part_of'], 'Jest częścią');
  });

  it('each shipped file is named `<schemaGroup>.<typeName>`, the stored name its key is built from', () => {
    const unkeyed = SHIPPED_FILES.filter(f => {
      const e = JSON.parse(readFileSync(join(REPO_ROOT, f), 'utf8'));
      return !(typeof e.name === 'string' && e.name && e.name === `${e.schemaGroup}.${e.typeName}`);
    });
    assert.deepEqual(unkeyed, [], 'shipped files whose name is not <schemaGroup>.<typeName>');
  });

  for (const locale of LOCALES) {
    it(`${locale}.json names every shipped entry, and not by its stored name`, () => {
      const missing = [];
      for (const f of SHIPPED_FILES) {
        const e = JSON.parse(readFileSync(join(REPO_ROOT, f), 'utf8'));
        const key = `schemaLib.shipped.${e.name}`;
        const text = words[locale][key];
        if (typeof text !== 'string' || !text.trim() || text === e.name) missing.push(`${key}  (${f})`);
      }
      assert.deepEqual(missing, [], `${locale}.json lacks a readable name for these shipped entries`);
    });
  }
});
