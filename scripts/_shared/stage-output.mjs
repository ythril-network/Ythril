/**
 * What one preflight stage printed, and the first line of it that says what failed.
 *
 * ## The question it answers
 *
 * A static preflight told to keep going (`--keep-going`) ends with a list of every red stage. A stage's name and its reason say which gate is
 * red, not what is wrong, and the line that does say it scrolled past thousands of lines ago. {@link createStageOutput} holds what a stage
 * printed, and {@link firstFailureLine} finds that line in it.
 *
 * ## What it prevents
 *
 * - **A failure line lost in a pipe.** A child that calls `process.exit` drops what the pipe has not taken yet: one that wrote 3 MB left 146 KB.
 *   So a child writes to a FILE, which loses nothing and keeps its two streams in the order they were written.
 * - **A normal run that changes.** Without `hold` the children's output is `'inherit'`, as it always was, and nothing is kept.
 * - **A passing test that hides the failing one.** A test may log an error on purpose, so a failed test's own line is looked for in the whole
 *   text before any line that only looks like an error.
 *
 * Built-ins and the scratch root only.
 */
import { randomUUID } from 'node:crypto';
import { closeSync, fstatSync, mkdirSync, openSync, readSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { scratchRoot } from './scratch-root.mjs';

/** The longest line the list shows, in characters. */
const LINE_CAP = 300;

/**
 * What a failure looks like, surest first: the first row with a match anywhere in the text wins, and in it the earliest line.
 * A failed test marked TODO or SKIP is not a failure to the runner, so it is none here.
 */
const FAILURE_MARKS = Object.freeze([
  /^\s*(?:not ok \d+\b(?!.*# (?:TODO|SKIP))|✖ )/,
  /\berror (?:TS|NG)-?\d+|^\S+:\d+(?::\d+)? (?:error )?MD\d+/,
  /^\s*(?:\w*Error\b.*:|✗ )|\bFAILED\b/,
]);

/** A line npm prints before the script it starts (`> server@1.0.0 build`). */
const NPM_BANNER = /^> /;

/**
 * The first line of `text` that says what failed, without colour codes and cut at {@link LINE_CAP}; with no known mark in it, its first line
 * that is no npm banner. Empty when there is none: a stage can fail without a word.
 *
 * @param {string} text
 * @returns {string}
 */
export function firstFailureLine(text) {
  const lines = stripVTControlCharacters(text).split(/\r?\n/).filter(l => l.trim() !== '' && !NPM_BANNER.test(l));
  for (const mark of FAILURE_MARKS) {
    const found = lines.find(l => mark.test(l));
    if (found !== undefined) return found.trim().slice(0, LINE_CAP);
  }
  return (lines[0] ?? '').trim().slice(0, LINE_CAP);
}

/** Everything in an open file from its start; the descriptor's own position is at its end, where the last child wrote. */
function readWhole(fd) {
  const whole = Buffer.alloc(fstatSync(fd).size);
  let at = 0;
  while (at < whole.length) {
    const n = readSync(fd, whole, at, whole.length - at, at);
    if (n === 0) break;
    at += n;
  }
  return whole.toString('utf8', 0, at);
}

/**
 * The output of the stage that runs now.
 *
 * @param {object} [o]
 * @param {boolean} [o.hold] keep what the stage prints; without it nothing is kept and a child writes straight to the run's own output
 * @param {string} [o.root] the folder the held file is made in
 * @param {(chunk: string|Buffer) => void} [o.show] where output is shown
 * @returns {{ stdio: () => 'inherit' | Array<'inherit'|number>, write: (chunk: string|Buffer) => void, take: () => string }} `stdio()` is a
 *   child's `stdio` option; `write` shows a chunk at once and holds it; `take` ends the stage: it shows what the children wrote, and answers all
 *   that was held (`''` without `hold`)
 */
export function createStageOutput({ hold = false, root = scratchRoot(), show = (chunk) => process.stdout.write(chunk) } = {}) {
  /** The descriptor of the held file while a child of this stage has been given one. */
  let fd = null;
  let written = [];

  return {
    stdio() {
      if (!hold) return 'inherit';
      if (fd === null) {
        mkdirSync(root, { recursive: true });
        const path = join(root, `preflight-stage-${randomUUID()}.txt`);
        // Append: every child of the stage gets this one descriptor, and each writes after the last.
        fd = openSync(path, 'ax+');
        // The open descriptor keeps the file; without a name nothing is left behind, however the run ends (a signal runs no exit handler).
        rmSync(path);
      }
      return ['inherit', fd, fd];
    },
    write(chunk) {
      show(chunk);
      if (hold) written.push(Buffer.from(chunk));
    },
    take() {
      const own = Buffer.concat(written).toString('utf8');
      written = [];
      if (fd === null) return own;
      const fromChildren = readWhole(fd);
      closeSync(fd);
      fd = null;
      if (fromChildren) show(fromChildren);
      return own + fromChildren;
    },
  };
}
