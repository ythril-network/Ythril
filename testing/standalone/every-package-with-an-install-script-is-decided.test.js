/**
 * Every package of the lockfile that has an install script is named in the root `allowScripts`, and every name there still has one.
 *
 * ## The defect this prevents
 *
 * npm 11 runs the install scripts of dependencies and warns that they are "not yet covered by allowScripts"; the next major refuses to run a script
 * that is not allowed. `bcrypt` (the password check), `sharp` (images) and `onnxruntime-node` (the embedder) are native: their install script
 * puts the binary in place. An image built after that switch, from a lockfile whose native package nobody decided, ships without the binary, and the
 * failure is a login or an embedding that fails at run time, never a build error (q961 fix r6b: `npm ci` on Node 26 listed ten packages as not covered).
 *
 * ## What it does
 *
 * Reads `package-lock.json` for every package with `hasInstallScript` (optional and development ones too, whatever platform they install on) and
 * `package.json` for `allowScripts`. A package without an entry is a finding, and an entry whose package has no install script in the lockfile is a
 * finding too (a stale allowance outlives nothing). An entry is the package's name, never a path, and its value is true or false.
 *
 * Run: node --test testing/standalone/every-package-with-an-install-script-is-decided.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const readJson = (name) => JSON.parse(readFileSync(join(ROOT, name), 'utf8'));

/** The names of the lockfile's packages with an install script: `node_modules/a/node_modules/@s/b` is `@s/b`. */
function installScriptPackages(lock) {
  const names = new Set();
  for (const [path, entry] of Object.entries(lock.packages ?? {})) {
    if (!entry.hasInstallScript) continue;
    names.add(path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length));
  }
  return names;
}

describe('every package with an install script is decided in allowScripts', () => {
  const lock = readJson('package-lock.json');
  const allow = readJson('package.json').allowScripts ?? {};

  it('read the lockfile: the packages with an install script include the three native ones the image needs', () => {
    const names = installScriptPackages(lock);
    for (const native of ['bcrypt', 'sharp', 'onnxruntime-node']) assert.ok(names.has(native), `${native} has no install script in the lockfile: the reader is broken`);
  });

  it('names every package with an install script', () => {
    const undecided = [...installScriptPackages(lock)].filter(n => !Object.hasOwn(allow, n)).sort();
    assert.deepEqual(undecided, [], 'these packages have an install script and no allowScripts entry in package.json: `npm install-scripts ls` lists them, `npm install-scripts approve --no-allow-scripts-pin <name>` allows one');
  });

  it('names no package that has lost its install script', () => {
    const names = installScriptPackages(lock);
    assert.deepEqual(Object.keys(allow).filter(n => !names.has(n)).sort(), [], 'these allowScripts entries name a package with no install script in the lockfile: remove them');
  });

  it('allows the native packages the image runs, by name and with true', () => {
    for (const native of ['bcrypt', 'sharp', 'onnxruntime-node']) assert.equal(allow[native], true, `${native} is not allowed to run its install script`);
  });
});
