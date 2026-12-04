/**
 * No test or helper under `testing/` names a path of the machine it was written on (Q-775 review F3).
 *
 * ## What it prevents
 *
 * Two bundle-276 tests set `process.env['DATA_ROOT'] ??= 'E:/TMP/Ythril/data/...'` before importing a server module. On a machine with no `E:`
 * drive (CI, any other checkout) the module is handed a root it cannot make, or makes one in a place nobody cleans; on this machine it writes
 * into the owner's scratch tree. Each passed where it was written, so only a second machine found it. A test that needs a folder asks the
 * system for one (`os.tmpdir()`, `mkdtempSync`, `tempInstanceDir`).
 *
 * ## The rule, and what counts
 *
 * In the code of a test or helper under `testing/` (comments out):
 * - a string that begins with a path in a `TMP` folder at a drive root (`E:/TMP/...`, `E:\\TMP\\...`) is this machine's scratch tree: refused;
 * - an environment variable (`process.env[...]`) set to a string that begins with a drive letter and a slash is a root a machine may not have:
 *   refused.
 * A drive path that is DATA a test hands a parser (`'C:\\Windows\\x'` in a path-traversal row, a Windows path a reader must refuse) is neither.
 *
 * ## Why the instrument is exercised before it is trusted
 *
 * The truth table runs the detector over snippets (the shapes found, the shapes left alone), and the tree assertion carries a floor of files
 * scanned, so a scan that reads nothing cannot report a clean tree.
 *
 * Run: node --test testing/standalone/a-test-names-no-path-of-the-machine-that-runs-it.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT, trackedSources } from './_sources.mjs';
import { blankComments } from './_strip-comments.mjs';

/** This file holds the shapes it refuses, as snippets. */
const SELF = 'testing/standalone/a-test-names-no-path-of-the-machine-that-runs-it.test.js';

/** A string literal that opens on a drive root's `TMP` folder: the scratch tree of the machine the test was written on. */
const SCRATCH_TREE = /['"`][A-Za-z]:[\\/]+TMP[\\/]/i;
/** An environment variable set to a string that opens on a drive letter and a slash. */
const ENV_ROOT = /process\.env\s*(?:\[[^\]\n]+\]|\.\w+)\s*(?:\?\?|\|\|)?=\s*['"`][A-Za-z]:[\\/]/;

/** The lines of `text` (comments out) that name a path of this machine, as `{ line, why }`. */
function machinePaths(text) {
  const out = [];
  blankComments(text).split('\n').forEach((code, i) => {
    if (SCRATCH_TREE.test(code)) out.push({ line: i + 1, why: 'a path in the TMP folder of a drive root' });
    else if (ENV_ROOT.test(code)) out.push({ line: i + 1, why: 'an environment variable set to a drive path' });
  });
  return out;
}

const src = (...lines) => lines.join('\n');

describe('the detector finds a path of the machine in every spelling it is written in', () => {
  const MUST_BE_FOUND = {
    'the DATA_ROOT default of the two tests this gate was written for': src(
      'before(async () => {', '  process.env[\'DATA_ROOT\'] ??= \'E:/TMP/Ythril/data/summary-gate-unused\';', '});'),
    'a scratch path with backslashes': 'const work = \'E:\\\\TMP\\\\Ythril\\\\data\\\\x\';',
    'a scratch path in a template literal': 'const work = `E:/TMP/Ythril/data/${name}`;',
    'a lower-case drive': 'const work = "e:/tmp/x";',
    'an environment variable set to any drive path': 'process.env.CONFIG_PATH = \'D:/work/config\';',
    'an environment variable with ||=': 'process.env["DATA_ROOT"] ||= "F:\\\\data";',
    // Review Pb, pinned: the rule is the shape of the string, not what follows it. A traversal string that opens on a drive-root TMP folder names that
    // folder (and a test that needs a parser's row picks a root no machine has, such as `Z:/nowhere/../x`); a process setting is a root a machine may
    // lack even when it is written as data (the exemption is for a string handed to a parser, which an assignment to `process.env` is not).
    'a traversal string that opens on a drive-root TMP folder': 'const row = \'c:/tmp/../x\';',
    'an environment variable set to a Windows path, as data': 'process.env.PARSED_PATH = \'C:\\\\Windows\\\\x\';',
  };
  for (const [name, text] of Object.entries(MUST_BE_FOUND)) {
    it(name, () => assert.equal(machinePaths(text).length, 1, text));
  }

  const MUST_BE_LEFT_ALONE = {
    'a folder the system makes': 'process.env[\'DATA_ROOT\'] ??= join(tmpdir(), \'ythril-summary-gate\');',
    'a Windows path a parser must refuse (data, not a location)': 'const hostile = [\'C:\\\\Windows\\\\x\', \'C:/x\', \'Z:/nowhere/../x\'];',
    'a path in a comment': src('// the scratch tree is \'E:/TMP/Ythril/data\'', 'const x = 1;'),
    'a path in a block comment': '/* process.env[\'DATA_ROOT\'] ??= \'E:/TMP/x\' */ const x = 1;',
    'a URL': 'const u = \'https://example.org/TMP/x\';',
    'an environment variable set to a relative path': 'process.env[\'DATA_ROOT\'] = \'./data\';',
  };
  for (const [name, text] of Object.entries(MUST_BE_LEFT_ALONE)) {
    it(name, () => assert.deepEqual(machinePaths(text), [], text));
  }
});

describe('no test or helper names a path of the machine it was written on', () => {
  const files = trackedSources('testing', { ext: ['.js', '.mjs', '.ts'], floor: 300, untracked: true, exclude: [SELF] });

  it('the scan reads a floor of files', () => {
    assert.ok(files.length >= 300, `only ${files.length} files under testing/`);
  });

  it('none of them does', () => {
    const found = files.flatMap(file => machinePaths(readFileSync(join(REPO_ROOT, file), 'utf8')).map(f => `${file}:${f.line} ${f.why}`));
    assert.deepEqual(found, [], 'take a folder from os.tmpdir(), mkdtempSync or tempInstanceDir, or hand the code its path as a parameter');
  });
});
