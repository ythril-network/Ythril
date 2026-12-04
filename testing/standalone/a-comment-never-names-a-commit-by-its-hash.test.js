/**
 * No comment of the product's code, its scripts or its tests names a commit by its hash.
 *
 * ## The rule
 *
 * A comment in `client/src`, the server's code roots (`server/src` and `schema/src`), `testing` or `scripts` never reads `commit <hash>`, in any case of "commit" (seven to forty hex characters,
 * letters only included, so a word spelt with the letters a to f after "commit" is read as a hash too): it says the reason instead ("a write still landing", "the release before the field"). A branch lands by a rebase merge, which rewrites every
 * hash on it, so a hash in a comment names a commit that no longer exists in the history anyone clones, and the sentence stops saying anything.
 * Code that needs a ref says so in a constant, not a comment.
 *
 * ## The failure that bought it
 *
 * The graph cloud bundle (D-97) had two comments, in its cache and in its spec, that cited the commit of a server fix by hash, and a third sat
 * in a schema test's run note. The review that found them read them by eye; a rebase merge would have left all three pointing nowhere.
 *
 * ## How it is proven
 *
 * The reader runs on planted comments (a line comment, a docblock line and a shell comment, each with a hash built here; a capitalised "Commit";
 * a hash of letters only) and must name each one and nothing else: not the word "commit" with a word after it, not a hash with no "commit" before
 * it, not one too short or too long, not a code line. Then it runs on the tracked tree, where it must find nothing.
 *
 * Run: node --test testing/standalone/a-comment-never-names-a-commit-by-its-hash.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readTrackedTextSources, SERVER_CODE_ROOTS } from './_sources.mjs';

const ROOTS = ['client/src', ...SERVER_CODE_ROOTS, 'testing', 'scripts'];

/**
 * The lines of `files` that are a comment (`//`, `*` or `#` before it) naming a commit by a hash, as `file:line: text`. The pattern is built per
 * call: a shared global one keeps its position between lines.
 */
function commitCitations(files) {
  const out = [];
  for (const { file, text } of files) {
    text.split('\n').forEach((line, i) => {
      const cited = /(?:\/\/|\*|#).*\bcommit [0-9a-f]{7,40}\b/i;
      if (cited.test(line)) out.push(`${file}:${i + 1}: ${line.trim()}`);
    });
  }
  return out;
}

describe('a comment never names a commit by its hash', () => {
  const tree = readTrackedTextSources(ROOTS, { floor: 500 });

  it('names a planted citation in a line comment, a docblock and a shell comment, and nothing that only looks like one', () => {
    const hash = ['daa8ad', '3a3'].join('');
    const planted = [
      { file: 'a.ts', text: [`const x = 1; // the write landing, commit ${hash}`, ` * (it was fixed in commit ${hash}.)`, `/** see commit ${hash} */`].join('\n') },
      { file: 'b.sh', text: `# the fix of commit ${hash}\nconst commit = '${hash}';` },
      { file: 'c.ts', text: ['// the commit message says why', `// a hash alone: ${hash}`, '// commit history is a word, not a hash', `commit ${hash}`].join('\n') },
    ];
    const found = commitCitations(planted);
    assert.deepEqual(found.map((l) => l.split(': ')[0]), ['a.ts:1', 'a.ts:2', 'a.ts:3', 'b.sh:1']);
  });

  it('names a citation whose "Commit" is capitalised, and one whose hash is letters only', () => {
    const lettersOnly = ['abcdef', 'fedcba'].join('');
    const planted = [
      { file: 'd.ts', text: [`// Commit ${['daa8ad', '3a3'].join('')} fixed it`, `// COMMIT ${['daa8ad', '3a3'].join('')}`, `// fixed in commit ${lettersOnly}`, `// fixed in Commit ${lettersOnly.slice(0, 7)}`].join('\n') },
      { file: 'e.ts', text: ['// commit abcdef is six letters, too short for a hash', `// a commit ${'f'.repeat(41)} is too long to be one`].join('\n') },
    ];
    const found = commitCitations(planted);
    assert.deepEqual(found.map((l) => l.split(': ')[0]), ['d.ts:1', 'd.ts:2', 'd.ts:3', 'd.ts:4']);
  });

  it('finds none in the tracked code, scripts and tests', () => {
    const found = commitCitations(tree);
    console.log(`${tree.length} tracked files under ${ROOTS.join(', ')}, ${found.length} comments naming a commit by its hash`);
    assert.deepEqual(found, []);
  });
});
