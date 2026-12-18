/**
 * Where a `-db` spec's source writes a time bound as a number of its own (Q-961, rule A), read by
 * `db-specs-take-their-bounds-from-one-module.test.js` and by nothing else.
 *
 * A bound is a number of milliseconds a wait ends by. Four spellings of one are read, each over source with its comments blanked:
 *
 * - the bound argument of `raceDeadline(work, <ms>, ...)`;
 * - the timeout argument of `waitFor(condition, <ms>, ...)` and `waitForValue(condition, <ms>, ...)`;
 * - a `timeoutMs: <ms>` property (a spec's `sparql.timeoutMs`);
 * - a constant named for a bound (`..._MS` with CAP, DEADLINE, BOUND, TIMEOUT, WAIT, SETTLE, ANSWER or ACK in the name) set to a number.
 *
 * A number is a digit run with `_` separators, or one of those times a factor; a value that names something (`DB_BOUNDS.queryTimeout`, `bound(...)`) is not one.
 * A line that says why its number is the thing under test and not a wait ends in `// literal-bound: <reason>` (the reason is at least ten characters).
 */
import { blankComments } from './_strip-comments.mjs';

const NUMBER = /^\d[\d_]*(?:\s*\*\s*\d[\d_]*)*$/;
const BOUND_CONSTANT = /\b[A-Z0-9_]*(?:CAP|DEADLINE|BOUND|TIMEOUT|WAIT|SETTLE|ANSWER|ACK)[A-Z0-9_]*_MS\s*=\s*(\d[\d_]*)\b/g;
const MARKER = /\/\/\s*literal-bound:\s*(\S.{9,})$/;

/** The top-level arguments of the call whose `(` is at `open` in `src`, as text (strings, templates and brackets kept whole). */
function argsOf(src, open) {
  const args = [];
  let depth = 0;
  let start = open + 1;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === '\'' || c === '"' || c === '`') {
      for (i++; i < src.length && src[i] !== c; i++) if (src[i] === '\\') i++;
      continue;
    }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      depth--;
      if (depth === 0) { args.push(src.slice(start, i).trim()); return args; }
    } else if (c === ',' && depth === 1) { args.push(src.slice(start, i).trim()); start = i + 1; }
  }
  return args;
}

const lineOf = (src, index) => src.slice(0, index).split('\n').length;

/**
 * The literal bounds in `source`: `{ line, text }` each, unmarked ones only. `markers` counts the lines that carry a marker with a reason.
 * @returns {{ found: { line: number, text: string }[], marked: number }}
 */
export function literalBounds(source) {
  const raw = source.replace(/\r\n/g, '\n');
  const lines = raw.split('\n');
  const code = blankComments(raw);
  const hits = [];
  for (const [call, at] of [['raceDeadline', 1], ['waitFor', 1], ['waitForValue', 1]]) {
    for (const m of code.matchAll(new RegExp(`\\b${call}\\(`, 'g'))) {
      const args = argsOf(code, m.index + m[0].length - 1);
      if (args[at] !== undefined && NUMBER.test(args[at])) hits.push({ index: m.index, text: `${call}(…, ${args[at]})` });
    }
  }
  for (const m of code.matchAll(/\btimeoutMs\s*:\s*(\d[\d_]*)\b/g)) hits.push({ index: m.index, text: `timeoutMs: ${m[1]}` });
  for (const m of code.matchAll(BOUND_CONSTANT)) hits.push({ index: m.index, text: m[0].replace(/\s+/g, ' ') });
  const found = [];
  let marked = 0;
  for (const h of hits.sort((a, b) => a.index - b.index)) {
    const line = lineOf(code, h.index);
    if (MARKER.test(lines[line - 1] ?? '')) { marked++; continue; }
    found.push({ line, text: h.text });
  }
  return { found, marked };
}
