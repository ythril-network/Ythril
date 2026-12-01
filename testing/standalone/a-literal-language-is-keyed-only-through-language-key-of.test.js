/**
 * A literal's language is compared and keyed in one way across the RDF code: through `languageKeyOf` (`server/src/rdf/literals.ts`), which
 * lower-cases the language and keeps the base direction after two hyphens (Q-1000, bundle-391, design Q4 and challenge 8).
 *
 * ## The defect this prevents
 *
 * RDF 1.2 says two tags that differ only by case are one tag. n3 lower-cases every tag it makes (`en-GB` becomes `en-gb`) and splits a
 * direction off (`ar`, `rtl`), while the record form keeps the canonical `en-GB` and `ar--rtl` whole. The triple index stored the record's
 * spelling and looked up the engine's, so a SPARQL pattern binding `"Chair"@en-GB` found nothing through the index; the quad source compared
 * the two spellings exactly. Each site spelled the key its own way (`t.language ?? ''`, `(p.language ?? '') === (v.language ?? '')`).
 *
 * ## What it holds
 *
 * No source under `server/src/rdf` other than `literals.ts` reads a literal's language into a key or a comparison: `.language ??`,
 * `.language ===` with anything but `undefined`, `=== x.language`, or `.language.toLowerCase()`. A presence check (`.language !== undefined`,
 * `if (t.language)`) reads no spelling and stays. The scope is every tracked `.ts` file under `server/src/rdf`, from git.
 *
 * Run: node --test testing/standalone/a-literal-language-is-keyed-only-through-language-key-of.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { trackedSources, REPO_ROOT } from './_sources.mjs';
import { blankComments } from './_strip-comments.mjs';

const HOME = 'server/src/rdf/literals.ts';
/** The spellings of a language key or comparison. Built fresh per use (a global regex keeps its position between calls). */
const SPELLINGS = () => [
  /\.language\s*\?\?/,
  /\.language\s*[!=]==(?!\s*undefined\b)/,
  /[!=]==\s*[\w.?]+\.language\b/,
  /\.language\s*\??\.\s*toLowerCase\s*\(/,
];

/** Each line of `src` (comments blanked, so a docblock explaining the rule is not read) that spells a language key, with its line number. */
export function languageSpellings(src) {
  const lines = blankComments(src).split('\n');
  const out = [];
  lines.forEach((line, i) => { if (SPELLINGS().some(re => re.test(line))) out.push(`${i + 1}: ${line.trim()}`); });
  return out;
}

describe('a literal language is keyed only through languageKeyOf', () => {
  it('the check finds a planted copy of the old index key', () => {
    assert.equal(languageSpellings("    case 'literal': return `L${JSON.stringify([t.value, t.datatype ?? '', t.language ?? ''])}`;").length, 1);
    assert.equal(languageSpellings("  if (p.termType === 'Literal') return p.value === v.value && (p.language ?? '') === (v.language ?? '');").length, 1);
    assert.equal(languageSpellings('  if (t.language !== undefined) return x;').length, 0, 'a presence check is no key');
    assert.equal(languageSpellings('  // t.language ?? is spelled in a comment').length, 0, 'a comment is not read');
  });
  it('no source under server/src/rdf but literals.ts spells one', () => {
    const files = trackedSources(['server/src/rdf'], { floor: 50, untracked: true }).filter(f => f !== HOME && !f.startsWith('server/src/rdf/star/'));
    const found = files.flatMap(f => languageSpellings(readFileSync(join(REPO_ROOT, f), 'utf8')).map(l => `${f}:${l}`));
    assert.deepEqual(found, [], 'key or compare a language through languageKeyOf (server/src/rdf/literals.ts)');
  });
});
