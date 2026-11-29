/**
 * Does a test file's "## Its time alone" header carry the line the slow-file check reads?
 *
 * ## What it prevents
 *
 * The post-merge slow-file check (`slow-test-files.mjs` in the harness, `explanationOf`) lets a test file stay over the
 * per-file time budget when its leading comment has a section `## Its time alone` with the line
 * `Alone it takes <N> s (measured <YYYY-MM-DD>)`. The section and the line are free text in a comment, so a header
 * worded any other way passed review and the check then named the file as unexplained on the next post-merge run.
 * The patterns below are the check's own, so a header this module accepts is one the check can read.
 *
 * Only the leading block comment counts, as for the check: a section further down the file explains nothing.
 */

/** The section heading, as the slow-file check matches it. */
const SECTION = /^[\s/*]*## Its time alone\s*$/m;
/** The line the check reads the measured time and its day from. */
const LINE = /Alone it takes (\d+(?:\.\d+)?) s \(measured (\d{4}-\d{2}-\d{2})\)/;

/** The leading block comment of a source, or '' when the source does not start with one. */
function leadingComment(source) {
  const m = /^\s*\/\*[\s\S]*?\*\//.exec(String(source));
  return m ? m[0] : '';
}

/** True when `day` (YYYY-MM-DD) names a real calendar day: 2026-02-30 does not. */
function isCalendarDay(day) {
  const d = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === day;
}

/**
 * Null when the source's leading comment has no "## Its time alone" section, or has it with a valid line; otherwise
 * one sentence naming what the section lacks.
 *
 * @param {string} source a test file's text
 * @returns {string|null}
 */
export function timeAloneHeaderFault(source) {
  const head = leadingComment(source);
  if (!SECTION.test(head)) return null;
  const m = LINE.exec(head);
  if (!m) return 'its "## Its time alone" section has no line "Alone it takes <N> s (measured <YYYY-MM-DD>)", the only wording the slow-file check reads';
  if (!isCalendarDay(m[2])) return `its "## Its time alone" line says ${m[2]}, and ${m[2]} is no calendar day`;
  return null;
}
