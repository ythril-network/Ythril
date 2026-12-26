/**
 * The placement off the page's thread (Q-1121): `placeInSteps` runs it in a module worker, or in slices on the page's thread where no worker
 * starts, and answers the same points and opening view both ways.
 *
 * What it prevents: a fallback that places from a request the dead worker took with it (its joins would be gone, and every type would stand as
 * unjoined with no error); a page that repeats the work that has just killed a worker; an answer that reaches a tab which has gone; and a second
 * visit that waits again for what is known.
 *
 * The workers are stand-ins for the browser's: the loopback one runs the real handler and passes every message through a real `structuredClone`,
 * transferring what the host transfers; the others fail the ways a browser's can.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { manyTypes } from './er-model-many.fixture';
import { sceneModelOf } from './er-scene-model';
import { forgetPlacements, placeInSteps } from './placement-host';
import { runPlacementRequest, type PlacementMessage } from './placement-request';
import { openingView, openingViewAt, placeScene } from './scene-geometry';

const VIEW = { width: 1280, height: 720 };
const sceneOf = (count: number): ReturnType<typeof sceneModelOf> => sceneModelOf(manyTypes(count));

/** A browser's module worker running the real handler. */
class LoopbackWorker {
  static made = 0;
  static ended = 0;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  protected terminated = false;
  constructor() { LoopbackWorker.made++; }
  postMessage(request: unknown, transfer: Transferable[] = []): void {
    const copy = structuredClone(request, { transfer });
    setTimeout(() => this.handle(copy as Parameters<typeof runPlacementRequest>[0]), 0);
  }
  protected handle(request: Parameters<typeof runPlacementRequest>[0]): void {
    if (!this.terminated) runPlacementRequest(request, (m) => this.answer(m));
  }
  protected answer(m: PlacementMessage): void {
    const data = structuredClone(m);
    setTimeout(() => { if (!this.terminated) this.onmessage?.({ data }); }, 0);
  }
  terminate(): void { this.terminated = true; LoopbackWorker.ended++; }
}
/** A worker whose script does not load: it fails after it was posted to, so what was handed over to it is gone from the page. */
class BrokenWorker extends LoopbackWorker {
  protected override handle(): void { this.onerror?.({ message: '', preventDefault: () => undefined }); }
}
/** A worker that says how far it is, then dies. */
class DyingWorker extends LoopbackWorker {
  protected override handle(): void {
    this.answer({ kind: 'progress', share: 0.5 });
    setTimeout(() => this.onerror?.({ message: 'out of memory', preventDefault: () => undefined }), 5);
  }
}

beforeEach(() => { forgetPlacements(); LoopbackWorker.made = 0; LoopbackWorker.ended = 0; vi.spyOn(console, 'warn').mockImplementation(() => undefined); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('the placement off the page\'s thread', () => {
  for (const [how, worker] of [['in a worker', LoopbackWorker], ['where no worker can be made', undefined], ['where the worker\'s script does not load', BrokenWorker]] as const) {
    it(`${how}: the points and the opening view are the page's own, to the bit`, async () => {
      vi.stubGlobal('Worker', worker);
      const scene = sceneOf(60), home = placeScene(scene);
      const placed = await placeInSteps(scene, VIEW, () => undefined, new AbortController().signal);
      expect([...placed.points]).toEqual([...home]);
      expect(placed.open).toEqual(openingView(scene, home, VIEW));
      expect(LoopbackWorker.ended, 'a worker was left running').toBe(LoopbackWorker.made);
    });
  }

  it('gives the page turns while it places on the page\'s own thread', async () => {
    vi.stubGlobal('Worker', undefined);
    let turns = 0, over = false;
    const count = (): void => { if (!over) { turns++; setTimeout(count, 0); } };
    setTimeout(count, 0);
    await placeInSteps(sceneOf(160), VIEW, () => undefined, new AbortController().signal);
    over = true;
    expect(turns, 'the page had no turn between the first slice and the last').toBeGreaterThan(2);
  });

  it('does not repeat on the page\'s thread the work of a worker that died after it had answered', async () => {
    vi.stubGlobal('Worker', DyingWorker);
    const shares: number[] = [];
    await expect(placeInSteps(sceneOf(60), VIEW, (s) => shares.push(s), new AbortController().signal)).rejects.toThrow('out of memory');
    expect(shares).toEqual([0.5]);
  });

  it('ends its worker on an abort and rejects with the abort\'s reason', async () => {
    vi.stubGlobal('Worker', LoopbackWorker);
    const ctl = new AbortController(), run = placeInSteps(sceneOf(60), VIEW, () => undefined, ctl.signal);
    ctl.abort(new DOMException('the tab is gone', 'AbortError'));
    await expect(run).rejects.toThrow('the tab is gone');
    expect(LoopbackWorker.ended).toBe(LoopbackWorker.made);
  });

  it('answers an abort that comes between the worker\'s last message and the answer\'s use', async () => {
    const ctl = new AbortController();
    class AbortsBehindDone extends LoopbackWorker {
      protected override answer(m: PlacementMessage): void {
        setTimeout(() => { this.onmessage?.({ data: structuredClone(m) }); if (m.kind === 'done') ctl.abort(new DOMException('the tab is gone', 'AbortError')); }, 0);
      }
    }
    vi.stubGlobal('Worker', AbortsBehindDone);
    await expect(placeInSteps(sceneOf(30), VIEW, () => undefined, ctl.signal)).rejects.toThrow('the tab is gone');
  });

  it('places the same content once: a model read again gives the kept points, another content does not', async () => {
    vi.stubGlobal('Worker', LoopbackWorker);
    const signal = new AbortController().signal, first = await placeInSteps(sceneOf(40), VIEW, () => undefined, signal);
    const again = await placeInSteps(sceneOf(40), VIEW, () => undefined, signal);
    expect(LoopbackWorker.made, 'the same content was placed twice').toBe(1);
    expect([...again.points]).toEqual([...first.points]);
    const other = await placeInSteps(sceneOf(41), VIEW, () => undefined, signal);
    expect(LoopbackWorker.made).toBe(2);
    expect(other.points.size).toBe(41);
  });

  it('the kept points come with the opening view of the window there is now', async () => {
    vi.stubGlobal('Worker', LoopbackWorker);
    const signal = new AbortController().signal, narrow = { width: 460, height: 720 }, scene = sceneOf(40);
    const first = await placeInSteps(scene, VIEW, () => undefined, signal), now = await placeInSteps(sceneOf(40), narrow, () => undefined, signal);
    expect(LoopbackWorker.made, 'premise: the points are the kept ones').toBe(1);
    expect(now.open, 'premise: the two windows have views of their own').not.toEqual(first.open);
    expect(now.open).toEqual(openingViewAt(scene, first.points, first.open, narrow));
  });
});
