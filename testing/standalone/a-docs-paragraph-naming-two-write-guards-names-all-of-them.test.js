/**
 * A docs paragraph that names two or more write-guard fields names all of them (Q-1067, lens vet g2 S6).
 *
 * ## What it prevents
 *
 * The write guards (`WRITE_GUARD_FIELDS`, server/src/sync/local-only-fields.ts) are listed in prose across the guides: what is withheld
 * from every answer, what the hash leaves out, what an export and an arrival keep, what an index build thins. Bundle-436 adds a fourth guard
 * (`_bothEndsGuard`) and the design had to find each such list by hand (lens vets g1 S2, g2 S6, challenge C3): a list that names three of
 * four tells its reader the fourth is returned, hashed or carried, which it is not. A paragraph that names one guard talks about that guard;
 * one that names two or more enumerates them, and then must name every one.
 *
 * ## What is derived
 *
 * - **The guards** come from the built classification (`WRITE_GUARD_FIELDS`), never from a list here, so a fifth guard is owed its
 *   name in every enumerating paragraph the day it is classified.
 * - **The docs** are every tracked `.md` under `docs/`, listed by `git ls-files` (`trackedSources`), so a file no clone has is not read.
 * - **A paragraph and a name** are `_doc-paragraphs.mjs`'s: the text between blank lines, a field's literal name as a whole word.
 *
 * ## The planted paragraph, and the red
 *
 * The checker is proven on a LITERAL paragraph copied from docs/integration-guide/04f-write-semantics.md as it stood at 44cc45d21: it names
 * `_functionalGuard`, `_symmetricGuard` and `_inverseFunctionalGuard`, every guard of that day and one fewer than the bundle classifies.
 * The checker must flag it. Expected red at 44cc45d21 (red run by the lead): the classification has no fourth guard, so the planted
 * paragraph names all of them and is not flagged. After the classification lands and before the docs follow, the second case goes red
 * naming each paragraph still listing three.
 *
 * Run: node --test testing/standalone/a-docs-paragraph-naming-two-write-guards-names-all-of-them.test.js   (after the server build)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { readTrackedSources } from './_sources.mjs';
import { docParagraphs, namesField } from './_doc-paragraphs.mjs';
import { loadDistModule, needModule } from './_load-dist-module.mjs';

/** Tracked docs below this count means the listing broke, not that the docs are clean. */
const DOC_FLOOR = 20;

/** Copied from docs/integration-guide/04f-write-semantics.md at 44cc45d21 (the withheld-fields paragraph, its first sentences). */
const PLANTED_THREE = [
  '**`deliveredBy` and an edge\'s write guards (`_functionalGuard`, `_symmetricGuard`,',
  '`_inverseFunctionalGuard`) are withheld the same way**: the first names the peer that delivered a record, the others are',
  'this instance\'s own locks on an edge\'s ends, so no read, webhook or live-view event carries either.',
].join('\r\n');

let guards;
before(async () => {
  const loaded = await loadDistModule('../../server/dist/sync/local-only-fields.js', import.meta.url);
  guards = [...needModule(loaded, ['WRITE_GUARD_FIELDS'], 'the write-guard class').WRITE_GUARD_FIELDS];
});

/** The guards a paragraph does not name, when it names two or more of them; none when it names fewer, or every one. */
function missingFrom(paragraph) {
  const named = guards.filter(g => namesField(paragraph, g));
  return named.length >= 2 && named.length < guards.length ? guards.filter(g => !named.includes(g)) : [];
}

describe('a docs paragraph naming two or more write guards names all of them', () => {
  it('the checker flags the planted paragraph that names the three guards of 44cc45d21, and passes one naming every guard or one', () => {
    assert.ok(guards.length >= 2, `the class holds ${guards.length} guard(s): no paragraph can enumerate them, the derivation is broken`);
    assert.ok(missingFrom(PLANTED_THREE).length > 0,
      `a paragraph naming ${guards.filter(g => namesField(PLANTED_THREE, g)).join(', ')} of the class (${guards.join(', ')}) is not flagged: `
      + 'the class holds no guard that paragraph lacks, or the checker cannot see a missing name');
    assert.deepEqual(missingFrom(`The guards are ${guards.map(g => `\`${g}\``).join(', ')}.`), [], 'a paragraph naming every guard is flagged');
    assert.deepEqual(missingFrom(`Only \`${guards[0]}\` is meant here.`), [], 'a paragraph naming one guard is flagged');
    assert.equal(docParagraphs('a\r\n\r\nb\n \nc').length, 3, 'a CRLF file is read as one paragraph');
  });

  it('every tracked docs paragraph that names two or more guards names every one', () => {
    const docs = readTrackedSources(['docs'], { ext: ['.md'], floor: DOC_FLOOR });
    let enumerating = 0;
    const behind = [];
    for (const { file, text } of docs) {
      docParagraphs(text).forEach((p, i) => {
        if (guards.filter(g => namesField(p, g)).length >= 2) enumerating++;
        const missing = missingFrom(p);
        if (missing.length) behind.push(`${file} paragraph ${i + 1} ("${p.trim().slice(0, 60)}..."): lacks ${missing.join(', ')}`);
      });
    }
    assert.ok(enumerating >= 5, `only ${enumerating} paragraph(s) enumerate the guards: the derivation is broken, not the docs`);
    assert.deepEqual(behind, [], 'these paragraphs list the write guards and leave one out: a reader takes the missing guard for returned, hashed or carried');
  });
});
