/**
 * Every download of the test image names it through the output of the job that uploaded it, never through `github.run_attempt`.
 *
 * ## The failure this prevents
 *
 * Main CI run 48084590562 (bundle-439's merge): `Sync (shard 1 of 2)` failed because both attempts to download the 939 MB test image stalled.
 * The "re-run failed jobs" that followed (attempt 2) failed at once with `Artifact not found for name: ythril-test-image-2`: `prepare` had
 * succeeded in attempt 1 and is not run again, so only `ythril-test-image-1` exists, while every download named
 * `ythril-test-image-${{ github.run_attempt }}`. The only way back to green was a full re-run, which rebuilds the image and repeats every suite.
 * A job that is not re-run keeps its outputs from the previous attempt (GitHub Actions docs, "Re-running workflows and jobs"), so the name
 * belongs in an output of `prepare`, read by the downloads through `needs`.
 *
 * ## The rule, read from the parsed YAML of every tracked workflow (never its text)
 *
 * - The name an `actions/upload-artifact` step gives the test image (the step whose `path` is the image archive) is the output of an earlier
 *   step of its own job, and that step is built from `github.run_attempt`, so a full re-run still uploads under a name no earlier attempt used.
 * - That job lists the name as one of its own outputs.
 * - Every `actions/download-artifact` step of the test image names it `needs.<that job>.outputs.<that output>`: not `github.run_attempt`,
 *   not another job's output, not a literal.
 * - Every job holding such a download lists that job in `needs` (the `needs` context holds only the jobs a job waits for directly).
 *
 * A planted copy of each defect, taken from the real workflow, is run through the same rule and must be refused.
 *
 * Run: node --test testing/standalone/the-test-image-is-named-by-the-job-that-built-it.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { loadAllWorkflows, loadCi, jobEntries, stepsOf, usesOf, expressionOf } from '../_shared/ci-workflow.mjs';

const UPLOAD = 'actions/upload-artifact';
const DOWNLOAD = 'actions/download-artifact';
const IMAGE_ARCHIVE = 'ythril-test-image.tar';
/** What the artifact was called before it had an output: a download still starting like this names a literal, however its tail is spelled. */
const IMAGE_NAME_PREFIX = 'ythril-test-image';
const RUN_ATTEMPT = 'github.run_attempt';
const STEP_OUTPUT = /^steps\.([\w-]+)\.outputs\.([\w-]+)$/;
const JOB_OUTPUT = /^needs\.([\w-]+)\.outputs\.([\w-]+)$/;
/** Test-image downloads the tracked workflows hold today or more (each suite job's pair): an empty scan passes every loop written over it. */
const FLOOR_OF_IMAGE_DOWNLOADS = 2;

const isImageUpload = (s) => usesOf(s)?.action === UPLOAD && String(s.with?.path ?? '').includes(IMAGE_ARCHIVE);
/** A download by name that is the test image: the old literal, or any name read from a job's output. Downloads by `pattern` are the results. */
const isImageDownload = (s) => usesOf(s)?.action === DOWNLOAD && typeof s.with?.name === 'string'
  && (s.with.name.startsWith(IMAGE_NAME_PREFIX) || /\bneeds\s*\./.test(s.with.name));

/** The `{ jobId, output }` pairs one workflow publishes the test image's name under, and the sentences for every upload that does not. */
function uploadedNames(doc, file) {
  const names = [];
  const v = [];
  for (const { id, job } of jobEntries(doc)) {
    const steps = stepsOf(job);
    steps.forEach((s, i) => {
      if (!isImageUpload(s)) return;
      const where = `${file} ${id} upload ${JSON.stringify(s.with?.name)}`;
      const ref = STEP_OUTPUT.exec(expressionOf(s.with?.name));
      if (!ref) { v.push(`${where}: the name is not the output of an earlier step of its job (steps.<id>.outputs.<name>)`); return; }
      const writer = steps.slice(0, i).find((x) => x.id === ref[1]);
      if (!writer) { v.push(`${where}: no earlier step has the id ${ref[1]}`); return; }
      if (!JSON.stringify(writer).includes(RUN_ATTEMPT)) v.push(`${where}: the step ${ref[1]} does not build the name from ${RUN_ATTEMPT}, so a full re-run uploads over the first attempt's artifact`);
      const output = Object.keys(job.outputs ?? {}).find((k) => expressionOf(job.outputs[k]) === `steps.${ref[1]}.outputs.${ref[2]}`);
      if (output === undefined) v.push(`${where}: the job has no output with steps.${ref[1]}.outputs.${ref[2]}, so no other job can read the name`);
      else names.push({ jobId: id, output });
    });
  }
  return { names, v };
}

/** Every way a workflow lets a job look for the test image under a name its uploader did not publish, as sentences. */
function imageNameViolations(doc, file) {
  const { names, v } = uploadedNames(doc, file);
  for (const { id, job } of jobEntries(doc)) {
    for (const s of stepsOf(job).filter(isImageDownload)) {
      const where = `${file} ${id} step ${JSON.stringify(s.name ?? s.uses)} downloads ${JSON.stringify(s.with.name)}`;
      const ref = JOB_OUTPUT.exec(expressionOf(s.with.name));
      if (!ref || !names.some((n) => n.jobId === ref[1] && n.output === ref[2])) {
        v.push(`${where}: it must be needs.<the uploading job>.outputs.<the output of the name>, one of: ${names.map((n) => `needs.${n.jobId}.outputs.${n.output}`).join(', ') || '(no job publishes one)'}`);
        continue;
      }
      if (!([].concat(job.needs ?? [])).includes(ref[1])) v.push(`${where}: the job does not list ${ref[1]} in needs, so its output is empty here`);
    }
  }
  return v;
}

describe('every download of the test image reads its name from the job that uploaded it', () => {
  const all = loadAllWorkflows();

  it('finds the uploads and the downloads it governs (the floor), in every tracked workflow', () => {
    const steps = all.flatMap(({ doc }) => jobEntries(doc).flatMap(({ job }) => stepsOf(job)));
    assert.ok(steps.some(isImageUpload), 'no upload of the test image found: re-anchor the derivation');
    const downloads = steps.filter(isImageDownload);
    assert.ok(downloads.length >= FLOOR_OF_IMAGE_DOWNLOADS, `only ${downloads.length} download(s) of the test image found: re-anchor the derivation`);
  });

  it('the upload publishes the name as a job output, and every download and its job follow from it', () => {
    const v = all.flatMap(({ file, doc }) => imageNameViolations(doc, file));
    assert.deepEqual(v, [], 'a failed-jobs re-run does not run `prepare` again: a name built from github.run_attempt in a download names an artifact that does not exist (main CI run 48084590562)');
  });
});

describe('the rule refuses a planted copy of each defect', () => {
  const CI = '.github/workflows/ci.yml';
  /** The real workflow, parsed afresh, with one edit applied to it. */
  const planted = (edit) => { const doc = loadCi(); edit(doc); return imageNameViolations(doc, CI); };
  const imageDownloads = (doc) => jobEntries(doc).flatMap(({ job }) => stepsOf(job).filter(isImageDownload));
  const upload = (doc) => jobEntries(doc).flatMap(({ job }) => stepsOf(job).filter(isImageUpload))[0];
  const uploader = (doc) => jobEntries(doc).find(({ job }) => stepsOf(job).some(isImageUpload));

  it('the real workflow passes the rule the plants are measured against', () => {
    assert.deepEqual(imageNameViolations(loadCi(), CI), []);
  });

  it('every download naming the attempt again, as it did before', () => {
    const v = planted((doc) => { for (const s of imageDownloads(doc)) s.with.name = `${IMAGE_NAME_PREFIX}-\${{ github.run_attempt }}`; });
    assert.ok(v.length >= FLOOR_OF_IMAGE_DOWNLOADS && v.every((m) => /it must be needs\./.test(m)), JSON.stringify(v));
  });

  it('one download naming a literal', () => {
    const v = planted((doc) => { imageDownloads(doc)[0].with.name = `${IMAGE_NAME_PREFIX}-1`; });
    assert.equal(v.length, 1, JSON.stringify(v));
  });

  it('a download naming the output of another job', () => {
    const v = planted((doc) => {
      const { id } = uploader(doc);
      const other = jobEntries(doc).find((j) => j.id !== id && !Object.keys(j.job.outputs ?? {}).length);
      imageDownloads(doc)[0].with.name = `\${{ needs.${other.id}.outputs.${Object.keys(uploader(doc).job.outputs)[0]} }}`;
    });
    assert.equal(v.length, 1, JSON.stringify(v));
  });

  it('a download naming an output the uploader does not publish', () => {
    const v = planted((doc) => { imageDownloads(doc)[0].with.name = `\${{ needs.${uploader(doc).id}.outputs.nothing }}`; });
    assert.equal(v.length, 1, JSON.stringify(v));
  });

  it('a job holding a download that does not list the uploading job in needs', () => {
    const v = planted((doc) => {
      const { id } = uploader(doc);
      const holder = jobEntries(doc).find(({ job }) => stepsOf(job).some(isImageDownload));
      holder.job.needs = [].concat(holder.job.needs).filter((n) => n !== id);
    });
    assert.ok(v.length >= 1 && v.every((m) => /does not list .* in needs/.test(m)), JSON.stringify(v));
  });

  it('an upload under a name written in the step', () => {
    const v = planted((doc) => { upload(doc).with.name = `${IMAGE_NAME_PREFIX}-\${{ github.run_attempt }}`; });
    assert.ok(v.some((m) => /not the output of an earlier step/.test(m)), JSON.stringify(v));
  });

  it('a name that is not built from the attempt, so a full re-run uploads over the first one', () => {
    const v = planted((doc) => {
      const ref = STEP_OUTPUT.exec(expressionOf(upload(doc).with.name));
      const writer = stepsOf(uploader(doc).job).find((s) => s.id === ref[1]);
      writer.run = String(writer.run ?? '').replaceAll(RUN_ATTEMPT, 'github.run_id');
      for (const k of Object.keys(writer.env ?? {})) writer.env[k] = String(writer.env[k]).replaceAll(RUN_ATTEMPT, 'github.run_id');
    });
    assert.ok(v.some((m) => /does not build the name from/.test(m)), JSON.stringify(v));
  });

  it('the job publishing no output of the name', () => {
    const v = planted((doc) => { delete uploader(doc).job.outputs; });
    assert.ok(v.some((m) => /the job has no output/.test(m)), JSON.stringify(v));
  });
});
