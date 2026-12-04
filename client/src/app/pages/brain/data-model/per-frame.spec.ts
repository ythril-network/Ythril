/**
 * Work asked for many times between two frames runs once per frame (D-96, the Q-1053 review): a burst of asks is one run at the next frame, a flush
 * does the pending run at once, a cancel drops it, and a page with no animation frame runs the work at once.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { oncePerFrame } from './per-frame';
import { stubFrames } from './scene-test-harness';

const undo: (() => void)[] = [];
const BURST = 5;

describe('oncePerFrame', () => {
  afterEach(() => { while (undo.length) undo.pop()!(); });

  it('runs a burst of asks once, at the next frame, and again for the asks after it', () => {
    const frames = stubFrames();
    undo.push(frames.undo);
    let runs = 0;
    const p = oncePerFrame(() => { runs++; });
    for (let i = 0; i < BURST; i++) p.ask();
    expect(runs, 'ran before the frame').toBe(0);
    expect(frames.queued(), 'asked for more than one frame').toBe(1);
    frames.flush();
    expect(runs, 'a burst of asks was not one run').toBe(1);
    p.ask();
    frames.flush();
    expect(runs).toBe(2);
  });

  it('flush runs a pending run now and leaves no second run behind; with nothing pending it runs nothing', () => {
    const frames = stubFrames();
    undo.push(frames.undo);
    let runs = 0;
    const p = oncePerFrame(() => { runs++; });
    p.flush();
    expect(runs).toBe(0);
    p.ask();
    p.flush();
    expect(runs).toBe(1);
    frames.flush();
    expect(runs, 'the flushed run ran again at its frame').toBe(1);
  });

  it('cancel drops a pending run', () => {
    const frames = stubFrames();
    undo.push(frames.undo);
    let runs = 0;
    const p = oncePerFrame(() => { runs++; });
    p.ask();
    p.cancel();
    frames.flush();
    expect(runs).toBe(0);
  });

  it('with no animation frame to wait for, runs the work at once', () => {
    const g = globalThis as unknown as Record<string, unknown>, before = g['requestAnimationFrame'];
    g['requestAnimationFrame'] = undefined;
    undo.push(() => { g['requestAnimationFrame'] = before; });
    let runs = 0;
    oncePerFrame(() => { runs++; }).ask();
    expect(runs).toBe(1);
  });
});
