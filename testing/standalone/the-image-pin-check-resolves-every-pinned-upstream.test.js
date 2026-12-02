/**
 * The scheduled image pin check (.github/workflows/image-pin-check.yml) resolves every upstream image Ythril pins, the
 * base images of its own Dockerfiles included, and skips exactly the images this repository builds.
 *
 * Prevents: a pin the check never reads. bundle-396 moved the pinned faster-whisper-server digest from an `image:` line
 * into the `FROM` line of sidecars/whisper/Dockerfile, and the check read only `image:` lines, so the upstream would
 * have dropped out of it (challenge finding 4, 2026-12-02); the node and python base images of the other Dockerfiles
 * were never read at all. It also prevents a locally built tag the check tries to pull from a registry and fails on.
 *
 * The test runs the workflow's own collection snippet with bash, so it tests what CI runs, and derives what it must
 * find from the repository: the `FROM` lines of every tracked Dockerfile and the `build:` services of docker-compose.yml.
 *
 * Run: node --test testing/standalone/the-image-pin-check-resolves-every-pinned-upstream.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './_sources.mjs';
import { loadWorkflow, stepsOf } from '../_shared/ci-workflow.mjs';
import { loadCompose } from '../_shared/compose-file.mjs';

const WORKFLOW = '.github/workflows/image-pin-check.yml';
const STEP = 'Check container image manifests';

/** The references the workflow collects and its first-party pattern, by running its own snippet up to the checks. */
function collected() {
  const doc = loadWorkflow(WORKFLOW);
  const step = Object.values(doc.jobs).flatMap(stepsOf).find((s) => s.name === STEP);
  assert.ok(step?.run, `${WORKFLOW} has no step named "${STEP}"`);
  const cut = step.run.indexOf('fail=0');
  assert.ok(cut > 0, `the "${STEP}" step no longer sets fail=0 after collecting; the test cannot find where collection ends`);
  const script = `${step.run.slice(0, cut)}\nprintf 'REF %s\\n' "\${ALL_REFS[@]}"\nprintf 'FP %s\\n' "$FIRST_PARTY"\n`;
  const r = spawnSync('bash', ['-c', script], { cwd: REPO_ROOT, encoding: 'utf8' });
  assert.equal(r.status, 0, `the collection snippet failed: ${r.stderr}`);
  const lines = r.stdout.split('\n');
  return {
    refs: lines.filter((l) => l.startsWith('REF ')).map((l) => l.slice(4).trim()).filter(Boolean),
    firstParty: new RegExp(lines.find((l) => l.startsWith('FP ')).slice(3).trim()),
  };
}

/** Every pinned base image named by a `FROM` line of a tracked Dockerfile, build-stage aliases left out. */
function dockerfileBases() {
  const files = execFileSync('git', ['ls-files'], { cwd: REPO_ROOT, encoding: 'utf8' })
    .split('\n').filter((f) => /(^|\/)Dockerfile$/.test(f));
  assert.ok(files.length >= 4, `only ${files.length} tracked Dockerfile(s): the listing is wrong, not the repository`);
  const bases = new Set();
  for (const f of files) {
    const stages = new Set();
    for (const m of readFileSync(join(REPO_ROOT, f), 'utf8').matchAll(/^FROM\s+(\S+)(?:\s+AS\s+(\S+))?/gim)) {
      if (!stages.has(m[1].toLowerCase())) bases.add(m[1]);
      if (m[2]) stages.add(m[2].toLowerCase());
    }
  }
  return [...bases];
}

describe('the image pin check resolves every pinned upstream and skips only what is built here', () => {
  const { refs, firstParty } = collected();

  it('collects the base image of every tracked Dockerfile', () => {
    const bases = dockerfileBases();
    assert.ok(bases.length >= 2, 'no pinned base image found in the tracked Dockerfiles');
    const missing = bases.filter((b) => !refs.includes(b));
    assert.deepEqual(missing, [], `the pin check never resolves these Dockerfile base images: ${missing.join(', ')}`);
  });

  it('skips exactly the images a compose service builds here', () => {
    const services = loadCompose('docker-compose.yml').services;
    const built = Object.values(services).filter((s) => s.build && s.image).map((s) => s.image);
    assert.ok(built.length >= 3, `only ${built.length} built image(s) found: the compose reader is wrong, not the file`);
    for (const img of built) assert.match(img, firstParty, `${img} is built here, yet the pin check would try to pull it`);
    // Ythril's own published image comes from this repository's release pipeline, not from an upstream that can vanish.
    const PUBLISHED_HERE = /^ghcr\.io\/ythril-network\//;
    const upstream = Object.values(services).filter((s) => !s.build && s.image && !PUBLISHED_HERE.test(s.image)).map((s) => s.image);
    for (const img of upstream) assert.doesNotMatch(img, firstParty, `${img} is an upstream image, yet the pin check skips it as first-party`);
  });
});
