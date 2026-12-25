/**
 * The document-conversion image is one version wherever it is named, and the packages Ythril raises in it are pinned by hash.
 *
 * ## What it prevents
 *
 * - Two installs that convert with different images. Compose builds `sidecars/unstructured` on top of the maker's image, while
 *   Kubernetes cannot build and runs the maker's image itself, so the version stands in two files that nothing else compares
 *   (Q-1224).
 * - A text that names a version nobody ships any more: the version and its size stood in four documents, and one bump missed some.
 * - A package that reaches the image unchecked. The image reads files anybody uploads; a raised package without a hash would be
 *   whatever the index serves on the day an operator builds.
 * - An instruction that cannot work: three files told operators to read the licence at `/app/LICENSE`, a path the image never had.
 *
 * Run: node --test testing/standalone/the-conversion-image-is-one-version-with-its-raised-packages-pinned.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './_sources.mjs';
import { loadCompose } from '../_shared/compose-file.mjs';

const SIDECAR = 'sidecars/unstructured';
const MANIFEST = 'kubernetes/manifests/ythril-deployment.yaml';
const PIN = /unstructured-io\/unstructured-api:(\d+\.\d+\.\d+)@(sha256:[0-9a-f]{64})/;

const tracked = execFileSync('git', ['ls-files'], { cwd: REPO_ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);
/** A tracked file's text; one that is not there fails the case that needs it, with its name. */
function textOf(rel) {
  assert.ok(existsSync(join(REPO_ROOT, rel)), `${rel} does not exist`);
  return readFileSync(join(REPO_ROOT, rel), 'utf8');
}
const withoutComments = (text) => text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
/** The one pinned reference of the conversion image in a file's instructions, its comments left out. */
function pinIn(rel) {
  const m = withoutComments(textOf(rel)).match(PIN);
  assert.ok(m, `${rel} does not pin the conversion image by version and digest`);
  return { version: m[1], digest: m[2] };
}
/** The pins of a requirements file: `name==version`, each with the hashes of its continuation lines. */
function pinsOf(text) {
  return withoutComments(text).replace(/\\\r?\n/g, ' ').split('\n').map((l) => l.trim()).filter(Boolean).map((line) => {
    const m = line.match(/^([A-Za-z0-9._-]+)(?:\[[^\]]*\])?==([^\s;#]+)/);
    assert.ok(m, `not an exact pin: ${line}`);
    return { name: m[1], version: m[2], hashes: line.match(/--hash=sha256:[0-9a-f]{64}\b/g) ?? [] };
  });
}

describe('the conversion image is one version, and what is raised in it is pinned', () => {
  it('the image compose builds on and the image Kubernetes runs are the same version and digest', () => {
    assert.deepEqual(pinIn(`${SIDECAR}/Dockerfile`), pinIn(MANIFEST));
  });

  it('compose builds the service from the sidecar folder, under a versioned tag of its own', () => {
    const svc = loadCompose('docker-compose.yml').services.unstructured;
    const context = typeof svc.build === 'string' ? svc.build : svc.build?.context;
    assert.equal(context, `./${SIDECAR}`);
    assert.match(String(svc.image), /^ythril-unstructured:\d+\.\d+\.\d+$/);
  });

  it('every raised package is an exact version with the hash of its file, and the build refuses any other', () => {
    const pins = pinsOf(textOf(`${SIDECAR}/requirements.txt`));
    assert.ok(pins.some((p) => p.name.toLowerCase() === 'pillow'), 'the picture library is not among the raised packages: the list was misread');
    assert.deepEqual(pins.filter((p) => p.hashes.length === 0).map((p) => p.name), [], 'raised without a hash');
    const dockerfile = withoutComments(textOf(`${SIDECAR}/Dockerfile`)).replace(/\\\r?\n/g, ' ');
    const installs = dockerfile.split('\n').filter((l) => /\bpip install\b/.test(l));
    assert.equal(installs.length, 1, 'the sidecar installs its packages in exactly one step');
    for (const flag of ['--require-hashes', '--no-deps', '-r requirements.txt']) {
      assert.ok(installs[0].includes(flag), `the install step lacks ${flag}: ${installs[0].trim()}`);
    }
  });

  it('the build stops on a conflict between packages that is not on the tracked list, and the documents name each one that is', () => {
    const conflicts = textOf(`${SIDECAR}/known-conflicts.txt`).split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
    assert.ok(conflicts.length > 0, 'the list is empty, while the maker\'s own exchange of opencv alone is one conflict');
    const steps = withoutComments(textOf(`${SIDECAR}/Dockerfile`)).replace(/\\\r?\n/g, ' ').split('\n').filter((l) => /\buv pip check\b/.test(l));
    assert.equal(steps.length, 1, 'the build asks exactly once whether the packages fit together');
    assert.match(steps[0], /\bdiff\b[^\n]*known-conflicts\.txt/, 'the answer of `uv pip check` is not compared with the tracked list');
    // On Windows git may write CRLF endings, and then no line of the list equals a line of the answer: the build would stop.
    const eol = execFileSync('git', ['check-attr', 'eol', '--', `${SIDECAR}/known-conflicts.txt`], { cwd: REPO_ROOT, encoding: 'utf8' });
    assert.match(eol, /: eol: lf\s*$/, 'the list needs LF endings on every machine (.gitattributes)');
    const doc = textOf('docs/dependencies.md');
    const required = conflicts.map((l) => l.match(/requires `([A-Za-z0-9._-]+)/)?.[1] ?? `(unreadable) ${l}`);
    assert.deepEqual(required.filter((name) => !doc.includes(`\`${name}\``)), [], 'docs/dependencies.md does not name the package of a known conflict');
  });

  it('the image still ends as the maker\'s own unprivileged user', () => {
    const users = [...withoutComments(textOf(`${SIDECAR}/Dockerfile`)).matchAll(/^USER\s+(\S+)/gm)].map((m) => m[1]);
    assert.equal(users.at(-1), 'notebook-user');
  });

  it('each sidecar\'s licence list names the version of every package its requirements pin', () => {
    const files = tracked.filter((f) => /^sidecars\/[^/]+\/requirements\.txt$/.test(f));
    assert.ok(files.includes(`${SIDECAR}/requirements.txt`), `${SIDECAR}/requirements.txt is not among the tracked requirements files`);
    const wrong = [];
    for (const file of files) {
      const list = file.replace('requirements.txt', 'LICENSES.md');
      const rows = textOf(list).split('\n').filter((l) => l.startsWith('|')).map((l) => l.split('|').map((c) => c.trim().replace(/`/g, '').toLowerCase()));
      for (const { name, version } of pinsOf(textOf(file))) {
        if (!rows.some((c) => c[1]?.split(/[ (,]/)[0] === name.toLowerCase() && c[2]?.split(/[ (,]/)[0] === version)) wrong.push(`${list}: ${name} ${version}`);
      }
    }
    assert.deepEqual(wrong, [], 'a licence list lacks a pinned package or gives another version of it');
  });

  it('no text names another version of the image than the one that is pinned', () => {
    const { version } = pinIn(MANIFEST);
    const named = [];
    for (const f of tracked.filter((x) => !/^(changelog\/|CHANGELOG\.md$|testing\/|package-lock\.json$)/.test(x) && existsSync(join(REPO_ROOT, x)))) {
      for (const m of readFileSync(join(REPO_ROOT, f), 'utf8').matchAll(/unstructured-api`?(?::| )(\d+\.\d+\.\d+)/g)) named.push({ f, v: m[1] });
    }
    for (const f of [MANIFEST, `${SIDECAR}/Dockerfile`, 'NOTICE', 'docs/dependencies.md', 'docs/workstation-mode-guide.md']) {
      assert.ok(named.some((n) => n.f === f), `${f} does not say which version of unstructured-api it means`);
    }
    assert.deepEqual(named.filter((n) => n.v !== version).map((n) => `${n.f}: ${n.v}`), []);
  });

  it('no text sends an operator to a licence file the image does not hold', () => {
    const wrong = tracked.filter((x) => !/^(changelog\/|CHANGELOG\.md$|testing\/)/.test(x) && existsSync(join(REPO_ROOT, x)))
      .filter((f) => readFileSync(join(REPO_ROOT, f), 'utf8').includes('/app/LICENSE'));
    assert.deepEqual(wrong, []);
  });
});
