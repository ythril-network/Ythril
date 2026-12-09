/**
 * The Graph tab's line hover (bundle-443, Q-1091; review of 2026-12-09, M2): the canvas shows a pointer cursor over a line, and goes back to its
 * default wherever the hovered line is left: onto a dot, onto empty canvas, or when the cloud is reset. A cursor left as a pointer over nothing
 * tells the reader something can be clicked where nothing can.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_CAMERA } from '../../core/graph-cloud/camera';
import { parseGraphCloud, type GraphCloud } from '../../core/graph-cloud/cloud';
import { PROJECTED } from '../../core/graph-cloud/pick';
import type { CloudRenderer } from '../../core/graph-cloud/renderer';
import { CloudLines } from './graph-cloud-lines';

/** Six records, four lines: hub-alpha, hub-beta, alpha-gamma and delta-epsilon. */
const ANSWER = {
  space: 'work', revision: 'r', members: ['work'], memberRecords: [6], ids: ['hub', 'a', 'b', 'c', 'd', 'e'], names: ['Hub', 'Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon'],
  types: ['t'], type: [0, 0, 0, 0, 0, 0], labels: ['knows'], edges: [0, 1, 0, 2, 1, 3, 4, 5], edgeLabel: [0, 0, 0, 0], edgesLeftOut: 0,
};

const POINTER = 'pointer';
/** The harness cloud's first line joins record 0 (hub) and record 1 (alpha). */
const ON_LINE: [number, number] = [200, 100];
const ON_DOT: [number, number] = [100, 100];
const EMPTY: [number, number] = [600, 500];

/** Where the six records of the harness cloud are on the screen: hub and alpha on one row, the rest far from it. */
function projection(): Float32Array {
  const at = [[100, 100], [300, 100], [100, 400], [700, 400], [700, 50], [500, 500]];
  const out = new Float32Array(at.length * PROJECTED);
  at.forEach(([x, y], i) => { out.set([x, y, 1, 4], i * PROJECTED); });
  return out;
}

function lines(): { lines: CloudLines; cloud: GraphCloud; canvas: HTMLCanvasElement; alpha: Float32Array; frame: (at: [number, number], dot?: number) => void } {
  const cloud = parseGraphCloud(ANSWER);
  const lines = new CloudLines();
  const projected = projection();
  lines.project({ project: () => projected } as unknown as CloudRenderer, DEFAULT_CAMERA);
  const canvas = document.createElement('canvas');
  const alpha = new Float32Array(cloud.src.length).fill(1);
  /** The pointer moves to `at` over the dot `dot` (none by default), and the next animation frame runs. */
  const frame = ([x, y]: [number, number], dot = -1): void => { lines.hoverAt(dot, x, y); lines.frame(canvas, cloud, alpha); };
  return { lines, cloud, canvas, alpha, frame };
}

describe('the cursor over a line', () => {
  it('is a pointer over a line and the default over empty canvas', () => {
    const { canvas, frame } = lines();
    frame(ON_LINE);
    expect(canvas.style.cursor).toBe(POINTER);
    frame(EMPTY);
    expect(canvas.style.cursor).toBe('');
  });

  it('goes back to the default when the pointer leaves the line onto a dot, and stays so over the empty canvas after it', () => {
    const { canvas, frame } = lines();
    frame(ON_LINE);
    expect(canvas.style.cursor).toBe(POINTER);
    frame(ON_DOT, 0);
    expect(canvas.style.cursor, 'over a dot').toBe('');
    frame(EMPTY);
    expect(canvas.style.cursor, 'then over empty canvas').toBe('');
  });

  it('goes back to the default when the cloud is reset while it is over a line', () => {
    const { lines: l, canvas, frame } = lines();
    frame(ON_LINE);
    expect(canvas.style.cursor).toBe(POINTER);
    l.reset();
    expect(canvas.style.cursor).toBe('');
  });
});
