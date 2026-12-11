/**
 * `lineDiff` — the line diff the conflict pane shows between the local file and the incoming copy (bundle-423, Q-85: R2, finding 7).
 *
 * The rule: a Myers diff, minimal, in the unified-diff order of git and GitHub (within a change, the removed lines before the added
 * ones), each line numbered on the side it stands on. It is bounded so it can never hang the tab: past `MAX_DIFF_LINES` lines or
 * `MAX_DIFF_BYTES` bytes on either side, or past `MAX_DIFF_EDITS` edits, it answers `null` and the pane shows the size and sha256 view.
 * Each bound is held at its edge, from the module's own constant: at the bound a diff, one past it `null`.
 *
 * Seen red on 85adc78d2: `core/line-diff.ts` does not exist. It is loaded by a specifier the bundler does not resolve ahead, so its
 * absence fails each case, not the file.
 */
import { describe, it, expect } from 'vitest';

interface DiffLine { kind: 'same' | 'removed' | 'added'; text: string; aLine?: number; bLine?: number }
interface LineDiffModule {
  lineDiff(a: string, b: string): DiffLine[] | null;
  MAX_DIFF_LINES: number;
  MAX_DIFF_BYTES: number;
  MAX_DIFF_EDITS: number;
}

const MODULE = './line-diff.ts';
async function load(): Promise<LineDiffModule> {
  const mod = await import(/* @vite-ignore */ MODULE).catch((err: unknown) => {
    throw new Error(`client/src/app/core/line-diff.ts does not load, so there is no bounded line diff: ${String(err)}`);
  });
  return mod as LineDiffModule;
}

/** The side a diff says it was made from: its same and removed lines, or its same and added lines. */
const sideA = (d: DiffLine[]) => d.filter(l => l.kind !== 'added').map(l => l.text);
const sideB = (d: DiffLine[]) => d.filter(l => l.kind !== 'removed').map(l => l.text);
const lines = (n: number, tag: string) => Array.from({ length: n }, (_, i) => `${tag}${i}`);

describe('lineDiff', () => {
  it('answers a minimal diff of a known pair, removed before added, each line numbered on its own side', async () => {
    const { lineDiff } = await load();
    const d = lineDiff('one\ntwo\nthree', 'one\n2\nthree\nfour');
    expect(d).toEqual([
      { kind: 'same', text: 'one', aLine: 1, bLine: 1 },
      { kind: 'removed', text: 'two', aLine: 2 },
      { kind: 'added', text: '2', bLine: 2 },
      { kind: 'same', text: 'three', aLine: 3, bLine: 3 },
      { kind: 'added', text: 'four', bLine: 4 },
    ]);
  });

  it('rebuilds both sides from its lines and spends no more edits than the shortest script', async () => {
    const { lineDiff } = await load();
    const a = ['a', 'b', 'c', 'a', 'b', 'b', 'a'];
    const b = ['c', 'b', 'a', 'b', 'a', 'c'];
    const d = lineDiff(a.join('\n'), b.join('\n'))!;
    expect(d).not.toBeNull();
    expect({ a: sideA(d), b: sideB(d) }).toEqual({ a, b });
    // Myers' own example: the shortest edit script of these two is 5 edits.
    expect(d.filter(l => l.kind !== 'same').length).toBe(5);
    expect(lineDiff('same\ntext', 'same\ntext')!.every(l => l.kind === 'same')).toBe(true);
  });

  it('answers null one line past MAX_DIFF_LINES on either side, and a diff at the bound', async () => {
    const { lineDiff, MAX_DIFF_LINES } = await load();
    const at = lines(MAX_DIFF_LINES, 'l');
    const atChanged = [...at.slice(0, -1), 'changed'];
    expect(lineDiff(at.join('\n'), atChanged.join('\n'))).not.toBeNull();
    const past = lines(MAX_DIFF_LINES + 1, 'l');
    expect(lineDiff(past.join('\n'), at.join('\n'))).toBeNull();
    expect(lineDiff(at.join('\n'), past.join('\n'))).toBeNull();
  });

  it('answers null one byte past MAX_DIFF_BYTES on either side, and a diff at the bound', async () => {
    const { lineDiff, MAX_DIFF_BYTES } = await load();
    // One line, so the line bound is not what answers.
    expect(lineDiff('x'.repeat(MAX_DIFF_BYTES), 'y')).not.toBeNull();
    expect(lineDiff('x'.repeat(MAX_DIFF_BYTES + 1), 'y')).toBeNull();
    expect(lineDiff('y', 'x'.repeat(MAX_DIFF_BYTES + 1))).toBeNull();
    // Bytes, not characters: a two-byte character counts twice.
    expect(lineDiff('é'.repeat(Math.floor(MAX_DIFF_BYTES / 2) + 1), 'y')).toBeNull();
  });

  it('answers null past MAX_DIFF_EDITS edits, and a diff at the bound', async () => {
    const { lineDiff, MAX_DIFF_EDITS, MAX_DIFF_LINES } = await load();
    // Every line differs, so the shortest script is every line of a removed and every line of b added: 2n edits.
    const within = Math.floor(MAX_DIFF_EDITS / 2);
    const beyond = within + 1;
    expect(beyond, 'fixture: the edit-bound case must stay under the line bound').toBeLessThanOrEqual(MAX_DIFF_LINES);
    const atBound = lineDiff(lines(within, 'a').join('\n'), lines(within, 'b').join('\n'));
    expect(atBound).not.toBeNull();
    expect(atBound!.filter(l => l.kind !== 'same').length).toBe(2 * within);
    expect(lineDiff(lines(beyond, 'a').join('\n'), lines(beyond, 'b').join('\n'))).toBeNull();
  });
});
