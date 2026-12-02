/**
 * The production image ships no `onnxruntime-web`: the `prod-deps` stage removes it right after its last `npm ci`, and the CI job that builds the
 * image asks the BUILT image that `/app/node_modules/onnxruntime-web` is absent (Q-293).
 *
 * ## The defect this prevents
 *
 * `onnxruntime-web` is the browser build of the ONNX runtime, about 92 MB, a dependency of `@huggingface/transformers`. The server runs the Node
 * build of that library, which resolves `onnxruntime-web` to an ignored stub (`dist/transformers.node.mjs`), so nothing loads the directory, and every image a
 * user pulls and every node's disk carries it. npm installs it with `--omit=dev` because it is a regular dependency, so only a step after the install
 * keeps it out, and nothing says so until the image is 92 MB larger again: a reinstall line moved above the prune, a stage renamed, or the prune
 * dropped in a cleanup each leave every other gate green.
 *
 * ## What is held
 *
 * - The Dockerfile's `prod-deps` stage (found by name, comments stripped, continuations joined) has a `RUN` AFTER its last `npm ci` that finds every
 *   directory named `onnxruntime-web` under `/app` and removes it (`find /app ... -name onnxruntime-web ... -exec rm`). A prune above the install is undone by it;
 *   a prune in another stage never reaches the tree the `production` stage copies.
 * - The CI job that builds the image (`docker buildx build ... --output type=docker ... -f Dockerfile`) has a LATER step that runs
 *   `docker run ... "test ! -d /app/node_modules/onnxruntime-web"` against it. The Dockerfile is held here without Docker; the effect is asked of the image.
 * - Both readers are proven on planted copies: the prune missing, above the install, in a comment, in another stage, and not removing anything; the CI check missing,
 *   before the build, in a comment, on another path and the wrong test.
 *
 * Run: node --test testing/standalone/the-image-ships-no-browser-onnx-runtime.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { jobEntries, loadCi, parseWorkflow, shellOf, stepsOf } from '../_shared/ci-workflow.mjs';
import { absentPaths } from '../_shared/absent-in-image.mjs';
import { stageInstructions } from '../_shared/dockerfile-stage.mjs';

const PACKAGE = 'onnxruntime-web';
const IMAGE_PATH = `/app/node_modules/${PACKAGE}`;

/** Whether `prod-deps` removes every `onnxruntime-web` directory under /app in a RUN after its last `npm ci`. */
function pruneFollowsInstall(dockerfile) {
  const run = stageInstructions(dockerfile, 'prod-deps').filter((i) => /^RUN\b/i.test(i));
  const lastInstall = run.map((i) => /\bnpm\s+ci\b/.test(i)).lastIndexOf(true);
  if (lastInstall < 0) return false;
  return run.slice(lastInstall + 1).some((i) => new RegExp(`\\bfind\\s+/app\\b[^;&|]*-name\\s+['"]?${PACKAGE}['"]?`).test(i) && /-exec\s+rm\b/.test(i));
}

/** The job entry that builds the image the suites use: a `docker buildx build` of the Dockerfile that exports a docker archive. */
const buildsImage = (step) => /docker buildx build\b/.test(shellOf(step)) && /type=docker\b/.test(shellOf(step)) && /-f Dockerfile\b/.test(shellOf(step));

/** Whether some job builds the image and a LATER step of that job asks the image that `path` is absent. */
function jobAssertsAbsent(doc, path) {
  return jobEntries(doc).some(({ job }) => {
    const steps = stepsOf(job);
    const build = steps.findIndex(buildsImage);
    return build >= 0 && steps.slice(build + 1).some((s) => absentPaths(shellOf(s)).includes(path));
  });
}

describe('the readers this gate stands on (planted copies)', () => {
  const stage = (name, ...lines) => `FROM node:22-slim AS ${name}\n${lines.join('\n')}\n`;
  const install = 'RUN npm ci --workspace=server --workspace=schema --omit=dev';
  const prune = `RUN find /app -type d -name ${PACKAGE} -prune -exec rm -rf {} +`;

  it('accepts a prune after the last install, also written over continuation lines', () => {
    assert.equal(pruneFollowsInstall(stage('prod-deps', install, prune)), true);
    assert.equal(pruneFollowsInstall(stage('prod-deps', install, `RUN find /app -type d \\\n    -name ${PACKAGE} \\\n    -prune -exec rm -rf {} +`)), true);
  });

  it('refuses the prune missing, above the install, in a comment, in another stage, and one that removes nothing', () => {
    assert.equal(pruneFollowsInstall(stage('prod-deps', install)), false, 'no prune');
    assert.equal(pruneFollowsInstall(stage('prod-deps', prune, install)), false, 'a prune above the install is undone by it');
    assert.equal(pruneFollowsInstall(stage('prod-deps', install, `# ${prune}`)), false, 'a comment is not a prune');
    assert.equal(pruneFollowsInstall(stage('prod-deps', install) + stage('model-warm', prune)), false, 'another stage never reaches the shipped tree');
    assert.equal(pruneFollowsInstall(stage('prod-deps', install, `RUN find /app -type d -name ${PACKAGE}`)), false, 'a find that removes nothing');
    assert.equal(pruneFollowsInstall(stage('prod-deps', install, prune, install)), false, 'a second install after the prune brings it back');
  });

  it('a Dockerfile without the stage is the gate failing, not a pass', () => {
    assert.throws(() => pruneFollowsInstall(stage('builder', install, prune)), /no build stage named 'prod-deps'/);
  });

  const step = (name, body) => `      - name: ${name}\n        run: |\n${body}\n`;
  const planted = (...steps) => parseWorkflow(`on: push\njobs:\n  prepare:\n    runs-on: ubuntu-latest\n    steps:\n${steps.join('')}`, 'planted');
  const build = step('Build', '          docker buildx build --output type=docker,dest=i.tar -t ythril-test:latest -f Dockerfile .');
  const check = `          docker run --rm --entrypoint sh ythril-test:latest -c "test ! -d ${IMAGE_PATH}"`;

  it('accepts the check in a step after the build', () => {
    assert.equal(jobAssertsAbsent(planted(build, step('Verify', check)), IMAGE_PATH), true);
  });

  it('refuses the check missing, before the build, in a comment, on another path, the wrong test, and with no docker run', () => {
    assert.equal(jobAssertsAbsent(planted(build), IMAGE_PATH), false, 'no check');
    assert.equal(jobAssertsAbsent(planted(step('Verify', check), build), IMAGE_PATH), false, 'before the build there is no image');
    assert.equal(jobAssertsAbsent(planted(build, step('Verify', `          # ${check.trim()}\n          echo hi`)), IMAGE_PATH), false, 'a comment');
    assert.equal(jobAssertsAbsent(planted(build, step('Verify', check.replace(PACKAGE, 'zod'))), IMAGE_PATH), false, 'another path');
    assert.equal(jobAssertsAbsent(planted(build, step('Verify', check.replace('test ! -d', 'test -d'))), IMAGE_PATH), false, 'a presence test is the opposite check');
    assert.equal(jobAssertsAbsent(planted(build, step('Verify', `          test ! -d ${IMAGE_PATH}`)), IMAGE_PATH), false, 'no docker run asks nothing of the image');
  });
});

describe('the image ships no onnxruntime-web', () => {
  it('the prod-deps stage removes every onnxruntime-web directory in a RUN after its last npm ci', () => {
    assert.ok(pruneFollowsInstall(readFileSync('Dockerfile', 'utf8')),
      `the Dockerfile's prod-deps stage has no RUN after its last 'npm ci' that finds /app -name ${PACKAGE} and removes it: the browser ONNX runtime (about 92 MB, never loaded by the server) ships in every image`);
  });

  it('ci.yml asks the built test image that node_modules/onnxruntime-web is absent, in a step after the build', () => {
    const ci = loadCi();
    assert.ok(jobEntries(ci).some(({ job }) => stepsOf(job).some(buildsImage)), 'no CI job builds the image as a docker archive: the reader is broken');
    assert.ok(jobAssertsAbsent(ci, IMAGE_PATH),
      `the CI job that builds the image has no later step running docker run ... "test ! -d ${IMAGE_PATH}": the prune is unchecked against the image`);
  });
});
