/**
 * What one preflight stage printed, and the first line of it that says what failed.
 *
 * ## The question it answers
 *
 * A static preflight told to keep going (`--keep-going`) ends with a list of every red stage. A stage's name and its reason say which gate is
 * red, not what is wrong, and the line that does say it scrolled past thousands of lines ago. {@link createStageOutput} holds what a stage's
 * children printed, and {@link firstFailureLine} finds that line in it.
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
import { fstatSync, mkdirSync, openSync, readSync, rmSync } from 'node:fs';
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
  // What `runTestUnits` says of a unit that has no failed test to show: ended at a bound, or never run.
  /^\S+ (?:ended at (?:its time bound|the retry budget) \(|did not (?:start|run): )/,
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

/** A new file in `root`, open to append and to read, that has no name any more. */
function openNameless(root) {
  mkdirSync(root, { recursive: true });
  const path = join(root, `preflight-output-${randomUUID()}.txt`);
  const fd = openSync(path, 'ax+');
  // The open descriptor keeps the file; without a name nothing is left behind, however the run ends (a signal runs no exit handler).
  rmSync(path);
  return fd;
}

/** What an open file holds from byte `start` on; the descriptor's own position is at its end, where the last child wrote. */
function readFrom(fd, start) {
  const rest = Buffer.alloc(fstatSync(fd).size - start);
  let at = 0;
  while (at < rest.length) {
    const n = readSync(fd, rest, at, rest.length - at, start + at);
    if (n === 0) break;
    at += n;
  }
  return rest.subarray(0, at);
}

/**
 * What the children of each stage print. With `hold` the one file of the run is opened HERE, so a folder that cannot be used throws before the
 * first stage; opened inside a stage it would read as that stage's gate failing.
 *
 * @param {object} [o]
 * @param {boolean} [o.hold] keep what the children print; without it nothing is kept and a child writes straight to the run's own output
 * @param {string} [o.root] the folder the held file is made in; default {@link scratchRoot}, asked for only with `hold`
 * @param {(chunk: string|Buffer) => void} [o.show] where held output is shown
 * @returns {{ stdio: () => 'inherit' | Array<'inherit'|number>, take: () => string }} `stdio()` is a child's `stdio` option; `take` ends the
 *   stage: it shows what its children wrote and answers it (`''` without `hold`)
 */
export function createStageOutput({ hold = false, root, show = (chunk) => process.stdout.write(chunk) } = {}) {
  if (!hold) return { stdio: () => 'inherit', take: () => '' };
  const fd = openNameless(root ?? scratchRoot());
  let taken = 0;
  return {
    stdio: () => ['inherit', fd, fd],
    take() {
      const printed = readFrom(fd, taken);
      taken += printed.length;
      if (printed.length > 0) show(printed);
      return printed.toString('utf8');
    },
  };
}
