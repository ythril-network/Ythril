/**
 * A browser profile a script makes is removed with its browser, and the bench guards are defined once (bundle-432 lens sweeps A2, C3, D1).
 *
 * ## What it prevents
 *
 * - **A profile that outlives its run (D1).** `browser()` made a profile directory with `mkdtempSync` and never removed it. The profile holds
 *   the scratch admin token's session and the seeded data, in the system temp folder. `openSession` (testing/_shared/bench-browser.mjs)
 *   removes the directory when the context closes, when the launch fails, and when the sign-in fails (C3: the failed login left the browser
 *   open). This runs it with a stand-in context and sees the directory made, then gone, on each path.
 * - **A second copy of a guard (A2).** The phone check carried its own `Unmeasured` and its own loopback and port 3210 test beside the shared
 *   ones, and a copy drifts. Over every tracked `testing/**` `.mjs`:
 *   - a `mkdtempSync` has an `rmSync` in the same file (a helper that hands the directory back to its caller is a row of the allowlist beside
 *     this file, with its reason and a review date);
 *   - `class Unmeasured` is written only under testing/_shared/;
 *   - the loopback and port 3210 test of a base is written only under testing/_shared/ (it is `unsafeBase`).
 *   Each rule is proven on a planted copy of a line the repository holds.
 *
 * Run: node --test testing/standalone/a-bench-profile-is-removed-and-its-guards-are-defined-once.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as benchBrowser from '../_shared/bench-browser.mjs';
import { readTrackedSources } from './_sources.mjs';
import { stripComments } from './_strip-comments.mjs';

const ALLOW = JSON.parse(readFileSync(new URL('./a-bench-profile-is-removed-and-its-guards-are-defined-once.allow.json', import.meta.url), 'utf8')).entries;
const SHARED = 'testing/_shared/';

/** What a `.mjs` under testing/ may not do, each as `{ rule, applies(src) }`; a rule is judged on the source with its comments stripped. */
const RULES = [
  { rule: 'mkdtempSync-without-rmSync', applies: (src) => /\bmkdtempSync\b/.test(src) && !/\brmSync\b/.test(src), outsideSharedOnly: false },
  { rule: 'class-Unmeasured', applies: (src) => /\bclass\s+Unmeasured\b/.test(src), outsideSharedOnly: true },
  // the shape of the loopback list and of the port test; a fixture that merely binds 127.0.0.1 has neither
  { rule: 'loopback-or-3210-base-check', applies: (src) => /(['"])localhost\1[^;\n]*\1\[::1\]\1|\.port\s*={2,3}\s*['"]3210['"]/.test(src), outsideSharedOnly: true },
];

/** The violations in `files` ({ file, text }): `file: rule`, less the allowlisted rows. */
export function violationsIn(files) {
  const allowed = new Set(ALLOW.map((e) => `${e.file}: ${e.rule}`));
  const out = [];
  for (const { file, text } of files) {
    const src = stripComments(text);
    for (const r of RULES) {
      if (r.outsideSharedOnly && file.startsWith(SHARED)) continue;
      if (r.applies(src) && !allowed.has(`${file}: ${r.rule}`)) out.push(`${file}: ${r.rule}`);
    }
  }
  return out.sort();
}

describe('a browser profile is removed with its browser', () => {
  /** A stand-in for a Playwright persistent context: it counts its closes, and can fail to close. */
  const fakeContext = ({ closeFails = false } = {}) => ({ closed: 0, async close() { this.closed++; if (closeFails) throw new Error('the browser would not close'); } });
  const open = (launch, signIn) => benchBrowser.openSession({ launch, signIn, profileRoot: tmpdir(), prefix: 'bench-session-test-' });

  it('the directory exists while the session is open and is gone once its context is closed, and the context is closed once', async () => {
    const ctx = fakeContext();
    let dir = '';
    const session = await open(async (d) => { dir = d; return ctx; }, async () => ({ page: 'p', errors: [] }));
    assert.ok(existsSync(dir), 'no profile directory while the session is open');
    assert.ok(path.basename(dir).startsWith('bench-session-test-'));
    assert.equal(session.page, 'p');
    await session.context.close();
    assert.equal(ctx.closed, 1, 'the browser was not closed once');
    assert.equal(existsSync(dir), false, 'the profile outlived its browser');
  });

  it('the directory is removed even when the browser fails to close', async () => {
    const ctx = fakeContext({ closeFails: true });
    let dir = '';
    const session = await open(async (d) => { dir = d; return ctx; }, async () => ({}));
    await assert.rejects(session.context.close(), /would not close/);
    assert.equal(existsSync(dir), false, 'a failed close left the profile');
  });

  it('a failed sign-in closes the context and removes the directory, and the caller gets the sign-in\'s own error (lens C3)', async () => {
    const ctx = fakeContext();
    let dir = '';
    await assert.rejects(open(async (d) => { dir = d; return ctx; }, async () => { throw new Error('the token was refused'); }), /the token was refused/);
    assert.equal(ctx.closed, 1, 'the browser stayed open after a failed sign-in');
    assert.equal(existsSync(dir), false, 'a failed sign-in left the profile');
  });

  it('a failed launch removes the directory it made', async () => {
    let dir = '';
    await assert.rejects(open(async (d) => { dir = d; throw new Error('no browser installed'); }, async () => ({})), /no browser installed/);
    assert.equal(existsSync(dir), false, 'a failed launch left the profile');
  });
});

describe('the bench guards are defined once, and a profile has its removal', () => {
  const files = readTrackedSources(['testing'], { ext: ['.mjs'], floor: 100 });

  it('the scan reads the mkdtempSync users it is about, and the shared guards stand under testing/_shared/ (floor)', () => {
    assert.ok(files.filter((f) => /\bmkdtempSync\b/.test(stripComments(f.text))).length >= 8, 'fewer than eight scripts make a temp directory: re-anchor the scan');
    assert.ok(files.some((f) => f.file === `${SHARED}bench-browser.mjs` && /\bclass\s+Unmeasured\b/.test(stripComments(f.text))), 'Unmeasured is not defined in the shared module');
    assert.ok(files.some((f) => f.file === `${SHARED}scratch-base.mjs` && /\.port\s*={2,3}\s*['"]3210['"]|OWNER_INSTANCE_PORT/.test(stripComments(f.text))), 'the port test is not in the shared module');
  });

  it('no script makes a temp directory it never removes, writes its own Unmeasured, or tests a base for loopback and 3210 itself', () => {
    assert.deepEqual(violationsIn(files), [], 'use openSession for a browser profile, Unmeasured from bench-browser.mjs and unsafeBase from scratch-base.mjs');
  });

  it('each rule fails on a planted copy of a line the repository holds, and not on the file it was copied from', () => {
    const text = (file) => files.find((f) => f.file === file).text;
    // a temp directory with its removal, the removal taken out
    const merkle = text('testing/bench/merkle-root-reuse.mjs');
    assert.match(merkle, /rmSync/, 'premise: the file removes its directory');
    assert.deepEqual(violationsIn([{ file: 'testing/bench/merkle-root-reuse.mjs', text: merkle }]), []);
    assert.deepEqual(violationsIn([{ file: 'testing/bench/planted-a.mjs', text: merkle.replace(/rmSync/g, 'noop') }]), ['testing/bench/planted-a.mjs: mkdtempSync-without-rmSync']);
    // the shared error class and the shared base test, written outside the shared folder
    const shared = text(`${SHARED}bench-browser.mjs`), scratch = text(`${SHARED}scratch-base.mjs`);
    const klass = shared.split('\n').find((l) => /^export class Unmeasured\b/.test(l)), ports = scratch.split('\n').filter((l) => /includes\(u\.hostname\)|u\.port ===/.test(l));
    assert.ok(klass && ports.length === 2, 'premise: the shared modules hold the lines');
    assert.deepEqual(violationsIn([{ file: 'testing/planted-b.mjs', text: klass }]), ['testing/planted-b.mjs: class-Unmeasured']);
    assert.deepEqual(violationsIn([{ file: 'testing/planted-c.mjs', text: ports.join('\n') }]), ['testing/planted-c.mjs: loopback-or-3210-base-check']);
    assert.deepEqual(violationsIn([{ file: `${SHARED}planted-d.mjs`, text: `${klass}\n${ports.join('\n')}` }]), [], 'the shared folder may define them');
  });

  it('every allowlist row has a reason, a review date not passed, and still names a violation', () => {
    const today = new Date().toISOString().slice(0, 10);
    for (const e of ALLOW) {
      assert.ok(typeof e.reason === 'string' && e.reason.length > 20, `${e.file}: no reason`);
      assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(e.reviewBy ?? '') && e.reviewBy >= today, `${e.file}: past its review date (${e.reviewBy})`);
      const still = files.find((f) => f.file === e.file);
      assert.ok(still && RULES.find((r) => r.rule === e.rule)?.applies(stripComments(still.text)), `${e.file}: ${e.rule} no longer applies: remove its row`);
    }
    console.log(`allowlist rows: ${ALLOW.length}`);
  });
});
