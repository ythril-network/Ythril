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
 *  - a hole counts as closed because Compose raises the package, while Kubernetes runs the maker's image as it is;
 *  - a sidecar's Dockerfile installs a package that no searched file names;
 *  - the job finds an open hole and ends green all the same.
 *
 * `scripts/image-holes.mjs` reads the report of the scanner and decides; the workflow runs the scanner once per target. The
 * decision is tested on reports here, the workflow on its parsed YAML, and its search step is run with a `docker` that writes
 * a report instead of searching.
 *
 * Run: node --test testing/standalone/a-critical-hole-in-a-shipped-image-turns-the-weekly-check-red.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REPO_ROOT } from './_sources.mjs';
import { importOrFail } from '../_shared/import-or-fail.mjs';
import { loadWorkflow, stepsOf } from '../_shared/ci-workflow.mjs';

const WORKFLOW = '.github/workflows/image-pin-check.yml';
const holes = () => importOrFail('scripts/image-holes.mjs', 'the decision over a search report');
const pinned = () => importOrFail('scripts/pinned-images.mjs', 'the one list of pinned images');

const IMAGE = 'example.org/maker/converter:1.0.0@sha256:' + 'a'.repeat(64);
/** Another build behind the same name and tag. */
const OTHER_BUILD = 'example.org/maker/converter:1.0.0@sha256:' + 'b'.repeat(64);
const hole = (over = {}) => ({ VulnerabilityID: 'CVE-2030-1', PkgName: 'pillow', InstalledVersion: '12.2.0', FixedVersion: '13.0.0', Severity: 'CRITICAL', Title: 'a hole', ...over });
/** A scanner report in the shape trivy writes: one block per package list it found. */
const reportWith = (vulnerabilities, over = {}) => ({ SchemaVersion: 2, ArtifactName: IMAGE, Results: [{ Target: 'Python', Class: 'lang-pkgs', Type: 'python-pkg', Packages: [{ Name: 'pillow', Version: '12.2.0' }], Vulnerabilities: vulnerabilities, ...over }] });
const acceptance = (over = {}) => ({ target: IMAGE, id: 'CVE-2030-1', package: 'pillow', reason: 'the function with the hole is never called by the service', reviewBy: '2030-03-02', ...over });
const base = { target: IMAGE, accepted: [], today: '2030-01-01' };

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

  it('a report in which the scanner found no package at all is refused, never read as clean', async () => {
    const { judge } = await holes();
    const empty = [null, {}, { SchemaVersion: 2, ArtifactName: IMAGE }, { SchemaVersion: 2, ArtifactName: IMAGE, Results: [] },
      reportWith([], { Packages: undefined }), reportWith([], { Packages: [] })];
    for (const report of empty) {
      assert.throws(() => judge({ ...base, report }), /names no package/, JSON.stringify(report));
    }
  });

  it('a hole rated high with a fix is listed beside the critical ones', async () => {
    const { judge } = await holes();
    const report = reportWith([hole({ Severity: 'HIGH' }), hole({ Severity: 'HIGH', VulnerabilityID: 'CVE-2030-2', FixedVersion: '' })]);
    const verdict = judge({ ...base, report });
    assert.deepEqual([verdict.open, verdict.high.map((h) => h.id)], [[], ['CVE-2030-1']]);
  });

  it('an accepted hole passes until its day, for its own image, package and id only', async () => {
    const { judge } = await holes();
    const report = reportWith([hole()]);
    const verdict = (over, today = '2030-01-01') => judge({ ...base, today, report, accepted: [acceptance(over)] });
    assert.deepEqual([verdict({}).open.length, verdict({}).accepted.length], [0, 1]);
    assert.equal(verdict({}, '2030-03-02').open.length, 0, 'the day itself still counts');
    assert.equal(verdict({}, '2030-03-03').open.length, 1, 'past its day the hole is open again');
    for (const other of [{ target: OTHER_BUILD }, { target: IMAGE.split('@')[0] }, { package: 'anyio' }, { id: 'CVE-2030-2' }]) {
      assert.equal(verdict(other).open.length, 1, `${JSON.stringify(other)} must accept nothing here`);
    }
  });

  it('an acceptance that no longer matches a hole of its target is named, so the list does not keep dead rows', async () => {
    const { judge } = await holes();
    const verdict = judge({ ...base, report: reportWith([]), accepted: [acceptance(), acceptance({ id: 'CVE-2030-2', target: OTHER_BUILD })] });
    assert.deepEqual(verdict.unused.map((a) => a.id), ['CVE-2030-1']);
  });

  it('an open hole whose acceptance has ended says so with its day, and one nobody accepted does not', async () => {
    const { judge, verdictLines } = await holes();
    const report = reportWith([hole(), hole({ PkgName: 'anyio' })]);
    const lines = verdictLines(IMAGE, judge({ ...base, today: '2030-03-03', report, accepted: [acceptance()] })).filter((l) => l.startsWith('OPEN'));
    assert.deepEqual(lines.map((l) => [/pillow/.test(l), /its acceptance ended after 2030-03-02/.test(l)]), [[true, true], [false, false]]);
  });

  it('a hole that is rated high now is not called gone: its acceptance says that it is no critical one any more', async () => {
    const { judge, verdictLines } = await holes();
    const lines = verdictLines(IMAGE, judge({ ...base, report: reportWith([hole({ Severity: 'HIGH' })]), accepted: [acceptance()] }));
    assert.equal(lines.filter((l) => /^no critical hole with a fix any more: CVE-2030-1 pillow/.test(l)).length, 1, lines.join('\n'));
  });
});

describe('the list of accepted holes', () => {
  it('an entry without a reason, a day or a name is refused, and so is a day more than 60 days ahead', async () => {
    const { acceptanceFaults } = await holes();
    const today = '2030-01-01';
    assert.deepEqual(acceptanceFaults([acceptance()], today), []);
    for (const bad of [{ reason: 'known' }, { reason: undefined }, { reviewBy: 'soon' }, { reviewBy: undefined }, { reviewBy: '2030-03-03' }, { id: '' }, { package: undefined }, { target: '' }, { target: undefined }, { target: IMAGE.split('@')[0] }]) {
      assert.equal(acceptanceFaults([acceptance(bad)], today).length, 1, JSON.stringify(bad));
    }
    for (const file of ['sidecars/any/requirements.txt', 'package-lock.json']) assert.deepEqual(acceptanceFaults([acceptance({ target: file })], today), []);
  });

  it('the repository\'s own list has no such entry', async () => {
    const { acceptanceFaults, readAccepted } = await holes();
    assert.deepEqual(acceptanceFaults(readAccepted(), new Date().toISOString().slice(0, 10)), []);
  });

  it('it accepts holes only in versions that are searched: whoever raises an image looks at its holes again', async () => {
    const { readAccepted, searchTargets } = await holes();
    const searched = new Set(searchTargets(REPO_ROOT));
    const gone = readAccepted().filter((a) => !searched.has(a.target)).map((a) => `${a.id} ${a.package}: ${a.target}`);
    assert.deepEqual(gone, [], `search the new version (run ${WORKFLOW} with it as its input "image"), then name it in scripts/image-holes.allow.json, or take the entry out there`);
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

  it('no sidecar\'s Dockerfile installs a Python package by name: the search reads only the requirements files', () => {
    // A language model with its loader, published on no package index, so no scanner knows it. docs/dependencies.md names it.
    const MODEL = 'https://github.com/explosion/spacy-models/releases/download/en_core_web_trf-3.8.0/en_core_web_trf-3.8.0-py3-none-any.whl';
    const TAKES_A_VALUE = new Set(['-r', '--python', '--index-url']);
    const files = execFileSync('git', ['ls-files', 'sidecars'], { cwd: REPO_ROOT, encoding: 'utf8' }).split('\n').filter((f) => /\/Dockerfile$/.test(f));
    const installs = files.flatMap((f) => {
      const text = readFileSync(join(REPO_ROOT, f), 'utf8').replace(/^\s*#.*\n/gm, '').replace(/\\\r?\n/g, ' ');
      return [...text.matchAll(/\bpip3? install\b([^\n;&|]*)/g)].map((m) => ({ f, words: m[1].trim().split(/\s+/) }));
    });
    assert.ok(installs.length >= 5, `only ${installs.length} install step(s) found in the sidecars`);
    const byName = installs.flatMap(({ f, words }) => words.filter((w, i) => !w.startsWith('-') && !TAKES_A_VALUE.has(words[i - 1])).map((w) => `${f}: ${w}`));
    assert.deepEqual(byName, [`sidecars/doc-nlp/Dockerfile: ${MODEL}`], 'name packages in the requirements.txt of their folder');
  });

  it('every package in a sidecar\'s requirements file has one exact version: the search passes over a line without one', () => {
    const files = execFileSync('git', ['ls-files', 'sidecars'], { cwd: REPO_ROOT, encoding: 'utf8' }).split('\n').filter((f) => /requirements[^/]*\.txt$/.test(f));
    assert.ok(files.length >= 4, `only ${files.length} requirements file(s) found`);
    const loose = files.flatMap((f) => readFileSync(join(REPO_ROOT, f), 'utf8').replace(/\\\r?\n/g, ' ').split('\n').map((l) => l.trim())
      .filter((l) => l && !/^[#-]/.test(l) && !/^[\w.-]+(\[[\w,.-]+\])?==\d[\w.+!-]*(\s|;|$)/.test(l)).map((l) => `${f}: ${l}`));
    assert.deepEqual(loose, []);
  });
});

describe('the command the workflow calls', () => {
  /** Run `judge` on a report file; the exit code is what turns the job red. */
  function judgeFile(text, target = IMAGE) {
    const dir = mkdtempSync(join(tmpdir(), 'image-holes-'));
    try {
      const file = join(dir, 'report.json');
      writeFileSync(file, text);
      return spawnSync(process.execPath, ['scripts/image-holes.mjs', 'judge', '--target', target, '--report', file], { cwd: REPO_ROOT, encoding: 'utf8' });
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

  it('a new hole in an image a manifest runs as it is stays open, also in a package our sidecar on that image raises', async () => {
    const { pinnedImages } = await pinned();
    const manifests = execFileSync('git', ['grep', '-hE', '^ *image:', '--', 'kubernetes/manifests'], { cwd: REPO_ROOT, encoding: 'utf8' });
    const run = pinnedImages(REPO_ROOT).upstream.filter((ref) => manifests.includes(`image: ${ref}`));
    assert.ok(run.length >= 2, `only ${run.length} upstream image(s) found in the manifests`);
    const raised = [...readFileSync(join(REPO_ROOT, 'sidecars/unstructured/requirements.txt'), 'utf8').matchAll(/^([\w.-]+)==/gm)].map((m) => m[1]);
    assert.ok(raised.length >= 5, `only ${raised.length} raised package(s) found`);
    for (const ref of run) {
      const said = judgeFile(JSON.stringify(reportWith(raised.map((name) => hole({ PkgName: name })))), ref);
      assert.equal(said.status, 1, `${ref}: ${said.stdout}${said.stderr}`);
      assert.deepEqual(said.stdout.split('\n').filter((l) => l.startsWith('OPEN')).length, raised.length, `${ref}: ${said.stdout}`);
    }
  });

  it('a hole accepted in a maker\'s image is open in every other target, our sidecar on that image included', async () => {
    const { readAccepted, searchTargets } = await holes();
    const accepted = readAccepted();
    const today = new Date().toISOString().slice(0, 10);
    const names = new Set(accepted.map((a) => `${a.id} ${a.package}`));
    assert.ok(names.size > 0, 'the list is empty, so this test shows nothing');
    const report = JSON.stringify(reportWith(accepted.map((a) => hole({ VulnerabilityID: a.id, PkgName: a.package }))));
    for (const target of searchTargets(REPO_ROOT)) {
      const here = accepted.filter((a) => a.target === target && a.reviewBy >= today).length; // past its day an entry accepts nothing
      const said = judgeFile(report, target);
      const open = said.stdout.split('\n').filter((l) => l.startsWith('OPEN'));
      assert.equal(open.length, names.size - here, `${target}: ${said.stdout}${said.stderr}`);
    }
  });

  it('a line break in a hole\'s text starts no line of its own, so it cannot become a command to the runner', () => {
    const text = 'x\n::notice::y\r::error::z ##[error]w';
    const isCommand = (l) => l.startsWith('::') || l.includes('##[');
    const said = judgeFile(JSON.stringify(reportWith([hole({ Title: text }), hole({ Severity: 'HIGH', PkgName: text })])));
    assert.equal(said.status, 1, said.stderr);
    assert.match(said.stdout, /notice::y/, 'the text itself is still printed');
    assert.deepEqual(said.stdout.split(/[\r\n]/).filter(isCommand), []);
    const broken = judgeFile('x\n::error::y');
    assert.equal(broken.status, 2);
    assert.match(broken.stderr, /error::y/, 'the error quotes the report');
    assert.deepEqual(broken.stderr.split(/[\r\n]/).filter(isCommand), []);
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

  it('its search step ends red on an open hole and on a report that names no package, and green on a clean one', () => {
    const step = stepsOf(searchJob().job).find((s) => /\btrivy\b/.test(s.run ?? ''));
    // Shell functions, not files on PATH: a system that starts only its own kind of program would pass over such a file and
    // start the real docker. The retry script is a program of its own, so its call is taken apart here; its own test covers it.
    const STAND_INS = [
      'docker() { [ "$1" = run ] || return 0; cp "$RUNNER_TEMP/given.json" "$RUNNER_TEMP/holes/report.json"; }',
      'node() { if [ "$1 $2" = "scripts/retry-on-registry-failure.mjs --" ]; then shift 2; "$@"; else command node "$@"; fi; }',
    ].join('\n');
    /** Run the step as the runner does, with a `docker` that writes `report` where the scanner would. */
    const stepOn = (report) => {
      const dir = mkdtempSync(join(tmpdir(), 'image-holes-step-'));
      try {
        writeFileSync(join(dir, 'given.json'), JSON.stringify(report));
        const ran = spawnSync('bash', ['-e', '-c', `${STAND_INS}\n${step.run}`], { cwd: REPO_ROOT, encoding: 'utf8',
          env: { ...process.env, RUNNER_TEMP: dir, GITHUB_STEP_SUMMARY: join(dir, 'summary.md'), TARGET: IMAGE } });
        return { status: ran.status, said: ran.stdout + ran.stderr, summary: readFileSync(join(dir, 'summary.md'), 'utf8') };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };
    const clean = stepOn(reportWith([hole({ Severity: 'HIGH' })]));
    assert.equal(clean.status, 0, clean.said);
    assert.match(clean.said, /^::warning::1 hole\(s\) rated high/m);
    const red = stepOn(reportWith([hole()]));
    assert.equal(red.status, 1, red.said);
    assert.match(red.summary, /OPEN +CVE-2030-1/);
    assert.equal(stepOn(reportWith([], { Packages: [] })).status, 2);
  });

  it('the pullable check and the search read the same list', () => {
    const doc = loadWorkflow(WORKFLOW);
    const check = stepsOf(doc.jobs.check).map((s) => s.run ?? '').join('\n');
    assert.match(check, /scripts\/pinned-images\.mjs/);
  });
});
