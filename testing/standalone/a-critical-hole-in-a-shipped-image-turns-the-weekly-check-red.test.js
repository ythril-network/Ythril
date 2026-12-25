/**
 * A critical security hole with a published fix, in any image or sidecar package Ythril ships, turns the weekly image check red.
 *
 * ## What it prevents
 *
 * The conversion image stayed at a version from April with critical holes whose fixes had been out for months, and nothing here
 * said so: the weekly check asked only whether each pinned image can still be pulled (Q-1224). The rules below are the ones a
 * search can lose without anyone noticing:
 *
 *  - a search that read nothing counts as "no holes";
 *  - an image is pinned but not on the search's list;
 *  - an accepted hole is accepted for ever, or without a reason;
 *  - a hole our own sidecar closes keeps the check red, or a hole it does not close is taken as closed.
 *
 * `scripts/image-holes.mjs` reads the report of the scanner and decides; the workflow runs the scanner once per target. The
 * decision is tested on reports here, the workflow on its parsed YAML.
 *
 * Run: node --test testing/standalone/a-critical-hole-in-a-shipped-image-turns-the-weekly-check-red.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REPO_ROOT } from './_sources.mjs';
import { importOrFail } from '../_shared/import-or-fail.mjs';
import { loadWorkflow, stepsOf } from '../_shared/ci-workflow.mjs';

const WORKFLOW = '.github/workflows/image-pin-check.yml';
const holes = () => importOrFail('scripts/image-holes.mjs', 'the decision over a search report');
const pinned = () => importOrFail('scripts/pinned-images.mjs', 'the one list of pinned images');

const IMAGE = 'example.org/maker/converter:1.0.0@sha256:' + 'a'.repeat(64);
const hole = (over = {}) => ({ VulnerabilityID: 'CVE-2030-1', PkgName: 'pillow', InstalledVersion: '12.2.0', FixedVersion: '13.0.0', Severity: 'CRITICAL', Title: 'a hole', ...over });
/** A scanner report in the shape trivy writes: one block per package list it found. */
const reportWith = (vulnerabilities, over = {}) => ({ SchemaVersion: 2, ArtifactName: IMAGE, Results: [{ Target: 'Python', Class: 'lang-pkgs', Type: 'python-pkg', Vulnerabilities: vulnerabilities, ...over }] });
const acceptance = (over = {}) => ({ target: 'example.org/maker/converter', id: 'CVE-2030-1', package: 'pillow', reason: 'the function with the hole is never called by the service', reviewBy: '2030-03-02', ...over });
const base = { target: IMAGE, accepted: [], raised: [], today: '2030-01-01' };

describe('the decision over one search report', () => {
  it('a critical hole with a fix is open, and a report without one is not', async () => {
    const { judge } = await holes();
    const found = judge({ ...base, report: reportWith([hole()]) });
    assert.deepEqual(found.open.map((h) => [h.id, h.package, h.installed, h.fixed]), [['CVE-2030-1', 'pillow', '12.2.0', '13.0.0']]);
    assert.deepEqual(judge({ ...base, report: reportWith(undefined) }).open, []);
  });

  it('a hole without a fix, and one that is not critical, are not this check\'s to name', async () => {
    const { judge } = await holes();
    const report = reportWith([hole({ FixedVersion: '' }), hole({ FixedVersion: undefined }), hole({ Severity: 'HIGH' })]);
    assert.deepEqual(judge({ ...base, report }).open, []);
  });

  it('a report in which the scanner found no package list at all is refused, never read as clean', async () => {
    const { judge } = await holes();
    for (const report of [null, {}, { SchemaVersion: 2, ArtifactName: IMAGE }, { SchemaVersion: 2, ArtifactName: IMAGE, Results: [] }]) {
      assert.throws(() => judge({ ...base, report }), /no package list/, JSON.stringify(report));
    }
  });

  it('a hole in a package our sidecar raises is closed by it; the same name among the system packages is not', async () => {
    const { judge } = await holes();
    const raised = ['Pillow'];
    const python = judge({ ...base, raised, report: reportWith([hole()]) });
    assert.deepEqual([python.open.length, python.closedByOurs.length], [0, 1]);
    const system = judge({ ...base, raised, report: reportWith([hole()], { Class: 'os-pkgs', Type: 'wolfi' }) });
    assert.deepEqual([system.open.length, system.closedByOurs.length], [1, 0]);
  });

  it('a hole rated high with a fix is listed beside the critical ones, unless our sidecar closes it', async () => {
    const { judge } = await holes();
    const report = reportWith([hole({ Severity: 'HIGH' }), hole({ Severity: 'HIGH', VulnerabilityID: 'CVE-2030-2', FixedVersion: '' })]);
    const verdict = judge({ ...base, report });
    assert.deepEqual([verdict.open, verdict.high.map((h) => h.id)], [[], ['CVE-2030-1']]);
    assert.deepEqual(judge({ ...base, report, raised: ['pillow'] }).high, []);
  });

  it('an accepted hole passes until its day, for its own image, package and id only', async () => {
    const { judge } = await holes();
    const report = reportWith([hole()]);
    const verdict = (over, today = '2030-01-01') => judge({ ...base, today, report, accepted: [acceptance(over)] });
    assert.deepEqual([verdict({}).open.length, verdict({}).accepted.length], [0, 1]);
    assert.equal(verdict({}, '2030-03-02').open.length, 0, 'the day itself still counts');
    assert.equal(verdict({}, '2030-03-03').open.length, 1, 'past its day the hole is open again');
    for (const other of [{ target: 'example.org/maker/other' }, { package: 'anyio' }, { id: 'CVE-2030-2' }]) {
      assert.equal(verdict(other).open.length, 1, `${JSON.stringify(other)} must accept nothing here`);
    }
  });

  it('an acceptance that no longer matches a hole of its target is named, so the list does not keep dead rows', async () => {
    const { judge } = await holes();
    const verdict = judge({ ...base, report: reportWith([]), accepted: [acceptance(), acceptance({ target: 'example.org/maker/other' })] });
    assert.deepEqual(verdict.unused.map((a) => a.target), ['example.org/maker/converter']);
  });
});

describe('the list of accepted holes', () => {
  it('an entry without a reason, a day or a name is refused, and so is a day more than 60 days ahead', async () => {
    const { acceptanceFaults } = await holes();
    const today = '2030-01-01';
    assert.deepEqual(acceptanceFaults([acceptance()], today), []);
    for (const bad of [{ reason: 'known' }, { reason: undefined }, { reviewBy: 'soon' }, { reviewBy: undefined }, { reviewBy: '2030-03-03' }, { id: '' }, { package: undefined }, { target: '' }]) {
      assert.equal(acceptanceFaults([acceptance(bad)], today).length, 1, JSON.stringify(bad));
    }
  });

  it('the repository\'s own list has no such entry', async () => {
    const { acceptanceFaults, readAccepted } = await holes();
    assert.deepEqual(acceptanceFaults(readAccepted(), new Date().toISOString().slice(0, 10)), []);
  });
});

describe('what is searched', () => {
  it('every pinned upstream image, the requirements file of every sidecar, and the lock file of our own packages', async () => {
    const { searchTargets } = await holes();
    const { pinnedImages } = await pinned();
    const targets = searchTargets(REPO_ROOT);
    const { upstream } = pinnedImages(REPO_ROOT);
    assert.ok(upstream.length >= 5, `only ${upstream.length} pinned upstream image(s) found: the reading is wrong, not the repository`);
    const files = execFileSync('git', ['ls-files', 'sidecars'], { cwd: REPO_ROOT, encoding: 'utf8' }).split('\n').filter((f) => /\/requirements\.txt$/.test(f));
    assert.ok(files.length >= 4, `only ${files.length} requirements file(s) of sidecars found`);
    assert.deepEqual([...targets].sort(), [...upstream, ...files, 'package-lock.json'].sort());
  });

  it('a target\'s raised packages come from the sidecar that is built on it, and other images have none', async () => {
    const { raisedOn } = await holes();
    const { pinnedImages } = await pinned();
    const converter = pinnedImages(REPO_ROOT).upstream.find((r) => r.includes('unstructured-api'));
    assert.ok(raisedOn(converter, REPO_ROOT).map((n) => n.toLowerCase()).includes('pillow'), 'the conversion sidecar raises pillow');
    assert.deepEqual(raisedOn('mongodb/mongodb-atlas-local:latest', REPO_ROOT), []);
  });
});

describe('the command the workflow calls', () => {
  /** Run `judge` on a report file; the exit code is what turns the job red. */
  function judgeFile(text) {
    const dir = mkdtempSync(join(tmpdir(), 'image-holes-'));
    try {
      const file = join(dir, 'report.json');
      writeFileSync(file, text);
      return spawnSync(process.execPath, ['scripts/image-holes.mjs', 'judge', '--target', IMAGE, '--report', file], { cwd: REPO_ROOT, encoding: 'utf8' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it('exits 0 on a clean report, 1 on an open hole with its id and package, 2 when it cannot tell', () => {
    assert.equal(judgeFile(JSON.stringify(reportWith([]))).status, 0);
    const red = judgeFile(JSON.stringify(reportWith([hole()])));
    assert.equal(red.status, 1, red.stderr);
    assert.match(red.stdout, /CVE-2030-1.*pillow.*12\.2\.0.*13\.0\.0/);
    assert.equal(judgeFile('').status, 2);
    assert.equal(judgeFile(JSON.stringify({ SchemaVersion: 2, Results: [] })).status, 2);
  });

  it('names the packages rated high in one warning line, and stays green on them', () => {
    const high = (over) => hole({ Severity: 'HIGH', ...over });
    const said = judgeFile(JSON.stringify(reportWith([high({ PkgName: 'zlib' }), high(), high({ VulnerabilityID: 'CVE-2030-2' })])));
    assert.equal(said.status, 0, said.stdout + said.stderr);
    assert.deepEqual(said.stdout.split('\n').filter((l) => l.startsWith('warning')),
      [`warning   3 hole(s) rated high with a fix, in 2 package(s) of ${IMAGE}: pillow, zlib`]);
  });
});

describe('the weekly workflow', () => {
  /** The job that runs the scanner, found by what it runs. */
  function searchJob() {
    const doc = loadWorkflow(WORKFLOW);
    const found = Object.entries(doc.jobs).filter(([, j]) => stepsOf(j).some((s) => /\btrivy\b/.test(s.run ?? '')));
    assert.equal(found.length, 1, `${WORKFLOW} has ${found.length} jobs that search the images for holes, not one`);
    return { doc, name: found[0][0], job: found[0][1], script: stepsOf(found[0][1]).map((s) => s.run ?? '').join('\n') };
  }

  it('runs once per target of the one list, and a red target does not stop the others', () => {
    const { doc, job } = searchJob();
    assert.equal(job.strategy?.['fail-fast'], false);
    const source = String(job.strategy?.matrix?.target ?? '').match(/^\$\{\{\s*fromJSON\(needs\.([\w-]+)\.outputs\.([\w-]+)\)\s*\}\}$/);
    assert.ok(source, `the targets are not read from another job's output: ${JSON.stringify(job.strategy?.matrix)}`);
    const lister = doc.jobs[source[1]];
    assert.ok([job.needs].flat().includes(source[1]), `the search does not wait for ${source[1]}`);
    assert.match(stepsOf(lister).map((s) => s.run ?? '').join('\n'), /scripts\/image-holes\.mjs targets/);
  });

  it('never runs on a pull request: a hole published today must not stop a change that has nothing to do with it', () => {
    assert.match(String(searchJob().job.if ?? ''), /github\.event_name\s*!=\s*'pull_request'/);
  });

  it('runs a scanner pinned by digest, for critical and high holes with a fix, and hands its report to the decision', () => {
    const { script } = searchJob();
    assert.match(script, /aquasec\/trivy:\d+\.\d+\.\d+@sha256:[0-9a-f]{64}/);
    assert.match(script, /--severity HIGH,CRITICAL\b/);
    assert.match(script, /::warning::/, 'the line about the holes rated high does not reach the run\'s page as a warning');
    assert.match(script, /--ignore-unfixed\b/);
    assert.match(script, /scripts\/image-holes\.mjs judge/);
  });

  it('the pullable check and the search read the same list', () => {
    const doc = loadWorkflow(WORKFLOW);
    const check = stepsOf(doc.jobs.check).map((s) => s.run ?? '').join('\n');
    assert.match(check, /scripts\/pinned-images\.mjs/);
  });
});
