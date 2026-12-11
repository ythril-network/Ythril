/**
 * The line diff the conflict pane shows between the local file and a peer's incoming copy (bundle-423, Q-85).
 *
 * A Myers diff (E. W. Myers, "An O(ND) Difference Algorithm and Its Variations", 1986), written here from the paper's greedy
 * forward search, with no vendored code: a vendored copy would carry a licence and a NOTICE entry for forty lines of arithmetic.
 *
 * ## The bound is the point
 *
 * The search costs O((N+M)·D) steps and keeps O(D²) numbers to walk back from, where N and M are the line counts and D the number
 * of edits. A peer chooses what it sends, so neither is ours to trust: two unrelated 50 000-line files would hold the tab for
 * seconds and hundreds of megabytes. So `lineDiff` answers `null` instead of a diff when either side is past `MAX_DIFF_BYTES` or
 * `MAX_DIFF_LINES`, or once the search passes `MAX_DIFF_EDITS` edits without reaching the end, and the pane shows the size and
 * sha256 view. The guard lives inside the function so no caller can run the search without it.
 */

/** The most bytes (UTF-8) either side may have for a line diff: the pane fetches nothing larger. */
export const MAX_DIFF_BYTES = 512 * 1024;
/** The most lines either side may have for a line diff. */
export const MAX_DIFF_LINES = 5_000;
/** The most edits (removed plus added lines) a line diff may hold: with the line bound, at most about 2·10^7 search steps. */
export const MAX_DIFF_EDITS = 2_000;

/** One line of a unified diff: in both files, only in the local one (`removed`), or only in the incoming one (`added`). */
export interface DiffLine {
  kind: 'same' | 'removed' | 'added';
  text: string;
  /** Its line number in the local file, for a line that stands there. */
  aLine?: number;
  /** Its line number in the incoming file, for a line that stands there. */
  bLine?: number;
}

/** A run of unchanged lines a unified view leaves out, standing in for them. */
export interface SkippedLines { kind: 'skipped'; count: number }

/**
 * Whether `text` is longer than `limit` bytes in UTF-8, counting no further than the first byte past `limit`: a side past the bound
 * is refused without being measured whole. A UTF-16 unit is at least one byte, so a string longer than `limit` units is past it
 * before any counting.
 */
function isPastUtf8Bytes(text: string, limit: number): boolean {
  if (text.length > limit) return true;
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    if (unit < 0x80) bytes += 1;
    else if (unit < 0x800) bytes += 2;
    // A surrogate pair is one code point of four bytes: two for each half.
    else if (unit >= 0xd800 && unit <= 0xdfff) bytes += 2;
    else bytes += 3;
    if (bytes > limit) return true;
  }
  return false;
}

/** A file's lines. A final newline ends the last line and does not start another, as a reader and git count them. */
function linesOf(text: string): string[] {
  if (text === '') return [];
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/**
 * The shortest edit script from `a` to `b`, as each step's furthest-reaching x per diagonal, or `null` once it would pass
 * `MAX_DIFF_EDITS`. `trace[d]` holds the diagonals -d..d after step d, at index `k + d`.
 */
function search(a: readonly string[], b: readonly string[]): Int32Array[] | null {
  const n = a.length, m = b.length;
  const max = Math.min(n + m, MAX_DIFF_EDITS);
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  for (let d = 0; d <= max; d++) {
    for (let k = -d; k <= d; k += 2) {
      // Down (an added line) from diagonal k+1, or right (a removed line) from k-1: whichever reached further.
      let x = k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!) ? v[offset + k + 1]! : v[offset + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) { x++; y++; }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        trace.push(v.slice(offset - d, offset + d + 1));
        return trace;
      }
    }
    trace.push(v.slice(offset - d, offset + d + 1));
  }
  return null;
}

/** Walk the search back from the end into the script, first line first. */
function walkBack(a: readonly string[], b: readonly string[], trace: Int32Array[]): DiffLine[] {
  const out: DiffLine[] = [];
  let x = a.length, y = b.length;
  for (let d = trace.length - 1; d > 0; d--) {
    const prev = trace[d - 1]!;
    const at = (k: number) => prev[k + d - 1]!;
    const k = x - y;
    const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const prevX = at(prevK), prevY = prevX - prevK;
    while (x > prevX && y > prevY) { y--; out.push({ kind: 'same', text: a[--x]! }); }
    if (x === prevX) out.push({ kind: 'added', text: b[--y]! });
    else out.push({ kind: 'removed', text: a[--x]! });
  }
  while (x > 0 && y > 0) { y--; out.push({ kind: 'same', text: a[--x]! }); }
  return out.reverse();
}

/**
 * Within each change, the removed lines before the added ones (the order of git and GitHub), then each line numbered on the side
 * it stands on. Reordering inside a run of changes keeps both files rebuildable from the script.
 */
function orderAndNumber(script: DiffLine[]): DiffLine[] {
  const ordered: DiffLine[] = [];
  for (let i = 0; i < script.length;) {
    if (script[i]!.kind === 'same') { ordered.push(script[i++]!); continue; }
    const run: DiffLine[] = [];
    while (i < script.length && script[i]!.kind !== 'same') run.push(script[i++]!);
    ordered.push(...run.filter(l => l.kind === 'removed'), ...run.filter(l => l.kind === 'added'));
  }
  let aLine = 0, bLine = 0;
  return ordered.map(l => {
    if (l.kind === 'same') return { kind: l.kind, text: l.text, aLine: ++aLine, bLine: ++bLine };
    return l.kind === 'removed' ? { kind: l.kind, text: l.text, aLine: ++aLine } : { kind: l.kind, text: l.text, bLine: ++bLine };
  });
}

/**
 * The minimal line diff of `a` (local) against `b` (incoming), or `null` when either side is past `MAX_DIFF_BYTES` or
 * `MAX_DIFF_LINES`, or the files differ by more than `MAX_DIFF_EDITS` lines.
 */
export function lineDiff(a: string, b: string): DiffLine[] | null {
  if (isPastUtf8Bytes(a, MAX_DIFF_BYTES) || isPastUtf8Bytes(b, MAX_DIFF_BYTES)) return null;
  const aLines = linesOf(a), bLines = linesOf(b);
  if (aLines.length > MAX_DIFF_LINES || bLines.length > MAX_DIFF_LINES) return null;
  const trace = search(aLines, bLines);
  return trace ? orderAndNumber(walkBack(aLines, bLines, trace)) : null;
}

/**
 * A unified view of a diff: every change with `context` unchanged lines around it, and each longer unchanged run replaced by one
 * `skipped` entry that says how many lines it stands for. A file of thousands of lines with one change draws a handful.
 */
export function unifiedView(lines: readonly DiffLine[], context: number): Array<DiffLine | SkippedLines> {
  const keep = lines.map(() => false);
  lines.forEach((l, i) => {
    if (l.kind === 'same') return;
    for (let j = Math.max(0, i - context); j <= Math.min(lines.length - 1, i + context); j++) keep[j] = true;
  });
  const out: Array<DiffLine | SkippedLines> = [];
  for (let i = 0; i < lines.length;) {
    if (keep[i]) { out.push(lines[i++]!); continue; }
    let count = 0;
    while (i < lines.length && !keep[i]) { count++; i++; }
    out.push({ kind: 'skipped', count });
  }
  return out;
}
