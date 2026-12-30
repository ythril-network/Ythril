/**
 * The user guide names the record kind "fact" by that name, never by its name before version 5, "memory" (Q-631).
 *
 * ## The defect it prevents
 *
 * The app's tab says "Facts" while the guide tells the reader to press "Memories": they look for a second kind of record that does not exist.
 *
 * ## The rule
 *
 * The kind is met in a sentence as "memories" or as "a memory", "each memory", "a new memory". The memory of a computer is not: "in memory" and
 * "2 GB of memory" stay. Code spans are left out, because a name that a request is refused for is quoted there on purpose. Every page of the guide
 * is read, as git lists them.
 *
 * The app's own texts are held to the same by `client/src/app/testing/locale-false-friends.spec.ts`, which reads the language files.
 *
 * Run: node --test testing/standalone/the-user-guide-calls-a-fact-a-fact.test.js
 */
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { readTrackedSources } from './_sources.mjs';

const KIND_IN_PROSE = /\bmemories\b|\b(?:a|an|each|every)(?: new)? memory\b/i;

it('no sentence of the user guide names a fact by its old name', () => {
  const wrong = [];
  for (const { file, text } of readTrackedSources('docs/userguide', { ext: ['.md'], floor: 10 })) {
    text.split('\n').forEach((line, i) => {
      const met = KIND_IN_PROSE.exec(line.replace(/`[^`]*`/g, ''));
      if (met) wrong.push(`${file}:${i + 1}: "${met[0]}"`);
    });
  }
  assert.deepEqual(wrong, []);
});
