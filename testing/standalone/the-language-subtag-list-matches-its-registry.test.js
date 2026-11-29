/**
 * `schema/src/language-subtags.ts`, the list a language tag is checked against, is exactly what the generator makes of the IANA
 * Language Subtag Registry text committed at `scripts/data/language-subtag-registry.txt` (Q-989).
 *
 * ## The defect this prevents
 *
 * A generated list that is edited by hand, or regenerated from another registry version than the one committed, says it follows the
 * registry and does not: a registered language refused, a typo accepted, and no way to tell which registry the list is. The test
 * regenerates the module in memory and compares it byte for byte (line endings normalised, the checkout may be CRLF), offline.
 *
 * ## The floor
 *
 * A parse that read nothing (a truncated file, a changed separator) generates an empty list, and an empty list compared with an empty
 * regeneration is equal. So the list must carry more than 8,000 language subtags (the registry of 2026-11-18 carries 8,795 counting
 * ranges expanded; a few thousand fewer as written), and its `fileDate` must be the registry text's `File-Date`.
 *
 * Run: node --test testing/standalone/the-language-subtag-list-matches-its-registry.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { trackedSources } from './_sources.mjs';

const ROOT = process.cwd();
const REGISTRY = join(ROOT, 'scripts/data/language-subtag-registry.txt');
const MODULE = join(ROOT, 'schema/src/language-subtags.ts');
const lf = text => text.replace(/\r\n?/g, '\n');

describe('the language subtag list matches its registry', () => {
  it('the registry text is tracked by git, not only on disk, and is the IANA registry', () => {
    // Asked of git, not the filesystem: `*.txt` is ignored by a catch-all rule, so a file left untracked passes an existsSync here
    // and fails in every clone (the first build of this list did exactly that).
    assert.ok(trackedSources(['scripts/data'], { ext: null, floor: 1, untracked: false }).includes('scripts/data/language-subtag-registry.txt'),
      'scripts/data/language-subtag-registry.txt is not tracked by git');
    assert.match(readFileSync(REGISTRY, 'utf8'), /^File-Date: \d{4}-\d{2}-\d{2}\r?\n%%\r?\n/);
  });

  it('the committed module is the generator\'s output, byte for byte', async () => {
    const { languageSubtagsModule } = await import('../../scripts/generate-language-subtags.mjs');
    assert.ok(existsSync(MODULE), 'schema/src/language-subtags.ts is missing');
    const want = languageSubtagsModule(readFileSync(REGISTRY, 'utf8'));
    assert.equal(lf(readFileSync(MODULE, 'utf8')), want, 'regenerate with: node scripts/generate-language-subtags.mjs');
  });

  it('carries more than 8,000 languages and the registry\'s File-Date, so an empty parse fails', async () => {
    const { LANGUAGE_SUBTAGS } = await import('../../schema/dist/language-subtags.js');
    const languages = LANGUAGE_SUBTAGS.language.split(' ').filter(Boolean);
    assert.ok(languages.length > 8000, `the list carries ${languages.length} languages`);
    assert.ok(languages.includes('en') && languages.includes('de'), 'en and de are registered languages');
    const fileDate = /^File-Date: (\S+)/.exec(readFileSync(REGISTRY, 'utf8'))[1];
    assert.equal(LANGUAGE_SUBTAGS.fileDate, fileDate);
  });

  it('the generator refuses a text that is not the registry rather than generating an empty list', async () => {
    const { languageSubtagsModule } = await import('../../scripts/generate-language-subtags.mjs');
    assert.throws(() => languageSubtagsModule(''), /File-Date/);
    assert.throws(() => languageSubtagsModule('<html>not found</html>'), /File-Date/);
  });
});
