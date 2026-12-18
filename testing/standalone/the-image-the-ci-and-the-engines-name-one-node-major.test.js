/**
 * The image, every workflow and every `engines` field name one Node major (Q-961 S13k).
 *
 * ## What it prevents
 *
 * The server's Node major is named in four kinds of place: the `FROM node:<major>-slim` lines of the Dockerfile, the `node-version` of
 * every `actions/setup-node` step of every workflow, the `engines.node` range of every tracked `package.json`, and the docs. A major moved
 * in one and not in another builds one thing and tests another: the image ran Node 22 and `publish.yml` set up Node 24 while `ci.yml`
 * tested on 22, so what CI proved was not what shipped. Node 24 is the major where async-context tracking costs 95 ns per await instead of
 * 790 ns (S13i probe C), so the engine's timings only hold on the major the image runs.
 *
 * ## What it checks
 *
 * It reads the three kinds from the repository (the Dockerfile as text with comments gone, the workflows as PARSED YAML through
 * `loadAllWorkflows`, the `package.json` files as listed by git) and fails when the majors they name are not exactly one. A value it cannot
 * read as a major (`lts/*`, a `node-version-file`, an unpinned `FROM node`, a range with `||`) is the gate's failure, never a skipped source:
 * an unreadable pin is how a second major hides. Each kind has a floor, so a scan that found nothing cannot pass.
 *
 * The proof that the reader sees a second major takes a real line of each kind, changes its major and reads the copy.
 *
 * Run: node --test testing/standalone/the-image-the-ci-and-the-engines-name-one-node-major.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT, trackedSources } from './_sources.mjs';
import { stripComments } from './_strip-comments.mjs';
import { loadAllWorkflows, jobEntries, stepsOf, usesOf } from '../_shared/ci-workflow.mjs';

/** The major a version string names: `24`, `'24'`, `24.x`, `24.11.0`, `v24`. Anything else throws. */
function majorOf(value, where) {
  const parts = String(value).trim().replace(/^v/, '').split('.');
  if (parts.length > 3 || !/^\d+$/.test(parts[0]) || !parts.slice(1).every((p) => /^(\d+|x|\*)$/.test(p))) {
    throw new Error(`${where}: '${value}' is not a Node major the gate can read`);
  }
  return Number(parts[0]);
}

/** The major an `engines.node` range names: `>=24`, `^24`, `~24.1`, `24.x`. A range holding two bounds or `||` throws. */
function rangeMajorOf(range, where) {
  try {
    return majorOf(String(range).trim().replace(/^(>=|\^|~)\s*/, ''), where);
  } catch {
    throw new Error(`${where}: engines.node '${range}' is not one lower bound the gate can read`);
  }
}

/** `[{ major, where }]` of the `FROM node:<major>...` lines of one Dockerfile text. A FROM of the `node` image with no numeric tag throws. */
function dockerfileMajors(text, label) {
  const out = [];
  stripComments(text).split(/\r?\n/).forEach((line, i) => {
    const from = /^\s*FROM\s+(?:--\S+\s+)*(\S+)/i.exec(line);
    if (!from) return;
    const [name, tag] = from[1].split('@')[0].split(':');
    if (name !== 'node') return;
    // `24-slim`, `24.11-bookworm-slim`: the variant after the version is dropped; `lts-slim` is left with `lts` and throws.
    out.push({ major: majorOf(String(tag ?? '').replace(/-[a-z][\w.-]*$/i, ''), `${label} FROM line ${i + 1}`), where: `${label} FROM line ${i + 1}` });
  });
  return out;
}

/** `[{ major, where }]` of every `actions/setup-node` step of one parsed workflow. A step with no `node-version` throws. */
function workflowMajors(doc, label) {
  const out = [];
  for (const { id, job } of jobEntries(doc)) {
    stepsOf(job).forEach((step, i) => {
      if (usesOf(step)?.action !== 'actions/setup-node') return;
      const where = `${label} job ${id} step ${i + 1}`;
      const value = step.with?.['node-version'];
      if (value === undefined) throw new Error(`${where}: actions/setup-node names no node-version (a node-version-file or the runner's default is a major the gate cannot read)`);
      out.push({ major: majorOf(value, where), where });
    });
  }
  return out;
}

/** `[{ major, where }]` of one parsed `package.json`'s `engines.node`; none when it has no engines.node. */
function packageMajors(json, label) {
  const range = json?.engines?.node;
  return range === undefined ? [] : [{ major: rangeMajorOf(range, label), where: `${label} engines.node` }];
}

/** Everything the repository names, by kind. */
function named() {
  const dockerfile = dockerfileMajors(readFileSync(join(REPO_ROOT, 'Dockerfile'), 'utf8'), 'Dockerfile');
  const workflows = loadAllWorkflows().flatMap(({ file, doc }) => workflowMajors(doc, file));
  const packages = trackedSources('.', { ext: ['package.json'], floor: 3 })
    .filter((f) => !f.split('/').includes('node_modules'))
    .flatMap((f) => packageMajors(JSON.parse(readFileSync(join(REPO_ROOT, f), 'utf8')), f));
  return { dockerfile, workflows, packages };
}

const majorsOf = (...lists) => [...new Set(lists.flat().map((n) => n.major))].sort((a, b) => a - b);

describe('the image, the workflows and the engines name one Node major', () => {
  let memo;
  const seen = () => (memo ??= named());

  it('the scan finds every kind: the Dockerfile stages, the setup-node steps of ci.yml and publish.yml, an engines field', () => {
    const { dockerfile, workflows, packages } = seen();
    assert.ok(dockerfile.length >= 4, `the Dockerfile has ${dockerfile.length} FROM node stage(s); it builds the client, the server, the production modules and the image`);
    assert.ok(workflows.filter((w) => w.where.startsWith('.github/workflows/ci.yml')).length >= 12, 'ci.yml has fewer than 12 setup-node steps');
    assert.ok(workflows.some((w) => w.where.startsWith('.github/workflows/publish.yml')), 'publish.yml names no setup-node step');
    assert.ok(packages.length >= 1, 'no tracked package.json names an engines.node');
  });

  it('every pin names the same major', () => {
    const { dockerfile, workflows, packages } = seen();
    const majors = majorsOf(dockerfile, workflows, packages);
    const detail = (m) => [...dockerfile, ...workflows, ...packages].filter((n) => n.major === m).map((n) => n.where);
    assert.equal(majors.length, 1,
      `the repository names Node ${majors.join(' and ')}: ${majors.map((m) => `${m} at ${detail(m).slice(0, 3).join(', ')}${detail(m).length > 3 ? `, and ${detail(m).length - 3} more` : ''}`).join('; ')}`);
  });

  it('the reader sees a second major in a copy of a real line of each kind', () => {
    const { dockerfile, packages } = seen();
    const from = readFileSync(join(REPO_ROOT, 'Dockerfile'), 'utf8').split(/\r?\n/).find((l) => /^FROM\s+node:/.test(l));
    assert.ok(from, 'the Dockerfile has no FROM node line to copy');
    const fromMajor = dockerfile[0].major;
    assert.deepEqual(dockerfileMajors(from, 'copy').map((n) => n.major), [fromMajor], 'a copy of the real FROM line is not read as the major the scan read');
    assert.deepEqual(dockerfileMajors(from.replace(`node:${fromMajor}`, `node:${fromMajor + 1}`), 'plant').map((n) => n.major), [fromMajor + 1], 'a FROM line of another major is not seen');

    const step = loadAllWorkflows().flatMap(({ doc }) => jobEntries(doc).flatMap(({ job }) => stepsOf(job))).find((s) => usesOf(s)?.action === 'actions/setup-node');
    const stepMajor = majorOf(step.with['node-version'], 'the first setup-node step');
    const asSteps = (version) => ({ jobs: { copy: { steps: [{ ...step, with: { ...step.with, 'node-version': version } }] } } });
    assert.deepEqual(workflowMajors(asSteps(step.with['node-version']), 'copy').map((n) => n.major), [stepMajor], 'a copy of the real setup-node step is not read as its own major');
    assert.deepEqual(workflowMajors(asSteps(String(stepMajor + 1)), 'plant').map((n) => n.major), [stepMajor + 1], 'a setup-node step of another major is not seen');

    const engines = packages[0].major;
    assert.deepEqual(packageMajors({ engines: { node: `>=${engines + 1}` } }, 'plant').map((n) => n.major), [engines + 1], 'an engines range of another major is not seen');
  });

  it('a pin the reader cannot read as a major throws instead of being skipped', () => {
    assert.throws(() => dockerfileMajors('FROM node AS x', 'plant'), /not a Node major/);
    assert.throws(() => dockerfileMajors('FROM node:lts-slim AS x', 'plant'), /not a Node major/);
    assert.throws(() => workflowMajors({ jobs: { j: { steps: [{ uses: 'actions/setup-node@v4', with: { 'node-version': 'lts/*' } }] } } }, 'plant'), /not a Node major/);
    assert.throws(() => workflowMajors({ jobs: { j: { steps: [{ uses: 'actions/setup-node@v4', with: { 'node-version-file': '.nvmrc' } }] } } }, 'plant'), /names no node-version/);
    assert.throws(() => packageMajors({ engines: { node: '>=22 <25' } }, 'plant'), /one lower bound/);
  });
});
