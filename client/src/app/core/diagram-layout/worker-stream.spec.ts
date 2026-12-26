/**
 * The shared worker host (Q-1114): `runInWorker` runs one request in a module Web Worker that streams messages, and ends the worker on every way
 * the run can end; `runSliced` is the same-thread fallback's loop.
 *
 * What it prevents: a worker left running. A run that settled while its worker went on (done, failed, aborted, or silent past the limit) keeps a
 * thread busy for nothing and, for a stream, can hand an old request's messages to a new one. A silence limit that is not re-armed by each message
 * ends a long run that is still answering (bundle-442's 100 000-record layout); one that is never armed leaves a dead worker's run unsettled.
 *
 * The cloud layout's specs (`graph-cloud/layout-cache.spec.ts`) drive the same module through `layoutInWorker` and pin its error texts.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as engine from './index';

/** The module under test, read off the engine's index: before Q-1114 it does not exist, and each case says so. */
interface WorkerStreamModule {
  runInWorker<M extends { readonly kind: string }, T>(options: {
    label: string; create: () => Worker; request: unknown; onStream: (m: M) => void; onDone: (m: M) => T; signal?: AbortSignal; silenceMs?: number;
  }): Promise<T>;
  runSliced(advance: () => boolean, signal?: AbortSignal): Promise<void>;
  WorkerStartError: new (message: string) => Error;
}
function stream(): WorkerStreamModule {
  const m = engine as unknown as Partial<WorkerStreamModule>;
  expect(typeof m.runInWorker, 'the engine exports no runInWorker').toBe('function');
  expect(typeof m.runSliced, 'the engine exports no runSliced').toBe('function');
  return m as WorkerStreamModule;
}

const SILENCE_MS = 1000;
type Msg = { readonly kind: 'tick' | 'done' | 'failed'; readonly n?: number; readonly message?: string };

/** A worker that answers each request with the messages the case scripts: `[delay ms after the request, message]`. */
class ScriptedWorker {
  static script: Array<[number, Msg]> = [];
  static last: ScriptedWorker | undefined;
  terminated = 0;
  onmessage: ((event: { data: Msg }) => void) | null = null;
  onerror: ((event: { message: string; preventDefault(): void }) => void) | null = null;
  constructor() { ScriptedWorker.last = this; }
  postMessage(): void {
    for (const [at, data] of ScriptedWorker.script) setTimeout(() => { if (!this.terminated) this.onmessage?.({ data }); }, at);
  }
  terminate(): void { this.terminated++; }
}
const create = (): Worker => new ScriptedWorker() as unknown as Worker;

function run(signal?: AbortSignal, streamed: number[] = []): Promise<string> {
  return stream().runInWorker<Msg, string>({
    label: 'test worker', create, request: {}, signal, silenceMs: SILENCE_MS,
    onStream: (m) => streamed.push(m.n ?? -1), onDone: (m) => `done ${m.n}`,
  }).then((v) => v, (e: Error) => `rejected: ${e.message}`);
}

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); ScriptedWorker.script = []; ScriptedWorker.last = undefined; });

describe('the silence limit', () => {
  it('ends a worker that stops answering, once it has been silent for the limit and not before', async () => {
    vi.useFakeTimers();
    ScriptedWorker.script = [];
    const settled = run();
    await vi.advanceTimersByTimeAsync(SILENCE_MS - 1);
    expect(ScriptedWorker.last?.terminated).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(ScriptedWorker.last?.terminated).toBe(1);
    expect(await settled).toBe(`rejected: test worker gave no answer within ${SILENCE_MS} ms`);
  });

  it('is re-armed by each message: a worker that answers within the limit every time is never ended, however long the run', async () => {
    vi.useFakeTimers();
    const gap = SILENCE_MS - 1, ticks = 5;
    ScriptedWorker.script = [...Array.from({ length: ticks }, (_, k): [number, Msg] => [(k + 1) * gap, { kind: 'tick', n: k }]), [(ticks + 1) * gap, { kind: 'done', n: ticks }]];
    const streamed: number[] = [];
    const settled = run(undefined, streamed);
    await vi.advanceTimersByTimeAsync((ticks + 1) * gap);
    expect(await settled).toBe(`done ${ticks}`);
    expect(streamed).toEqual([0, 1, 2, 3, 4]);
  });

  it('runs again from the last message: silent for the limit after a message, the worker is ended', async () => {
    vi.useFakeTimers();
    ScriptedWorker.script = [[SILENCE_MS - 1, { kind: 'tick', n: 0 }]];
    const settled = run();
    await vi.advanceTimersByTimeAsync(2 * SILENCE_MS - 2);
    expect(ScriptedWorker.last?.terminated).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(ScriptedWorker.last?.terminated).toBe(1);
    expect(await settled).toMatch(/gave no answer within/);
  });

  // Q-1121: a computer that slept through the limit wakes with the page's timer due and the worker alive; a placement of a minute would be lost to it
  it('runs once more where its timer comes much too late: a computer that slept does not cost a worker that is alive', async () => {
    vi.useFakeTimers();
    ScriptedWorker.script = [[SILENCE_MS + 1, { kind: 'done', n: 1 }]];
    const settled = run();
    vi.setSystemTime(Date.now() + 60 * 60 * 1000);
    await vi.advanceTimersByTimeAsync(SILENCE_MS);
    expect(ScriptedWorker.last?.terminated, 'the worker was ended by the hour the computer slept').toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(await settled).toBe('done 1');
  });

  it('ends a worker that is silent after the sleep too', async () => {
    vi.useFakeTimers();
    const settled = run();
    vi.setSystemTime(Date.now() + 60 * 60 * 1000);
    await vi.advanceTimersByTimeAsync(2 * SILENCE_MS);
    expect(await settled).toMatch(/gave no answer within/);
  });
});

describe('every way a run ends terminates its worker, once', () => {
  it('on done', async () => {
    ScriptedWorker.script = [[0, { kind: 'tick', n: 0 }], [1, { kind: 'done', n: 1 }]];
    expect(await run()).toBe('done 1');
    expect(ScriptedWorker.last?.terminated).toBe(1);
  });

  it('on a failed message, rejecting with its text', async () => {
    ScriptedWorker.script = [[0, { kind: 'failed', message: 'no plane' }]];
    expect(await run()).toBe('rejected: no plane');
    expect(ScriptedWorker.last?.terminated).toBe(1);
  });

  it('on abort, rejecting with the signal\'s reason, and no message reaches the caller after it', async () => {
    ScriptedWorker.script = [[0, { kind: 'tick', n: 0 }], [30, { kind: 'tick', n: 1 }], [40, { kind: 'done', n: 2 }]];
    const controller = new AbortController(), streamed: number[] = [];
    setTimeout(() => controller.abort(new Error('a newer pick')), 15);
    expect(await run(controller.signal, streamed)).toBe('rejected: a newer pick');
    await new Promise((r) => setTimeout(r, 60));
    expect(streamed).toEqual([0]);
    expect(ScriptedWorker.last?.terminated).toBe(1);
  });

  it('on silence (the limit above)', async () => {
    vi.useFakeTimers();
    const settled = run();
    await vi.advanceTimersByTimeAsync(SILENCE_MS);
    await settled;
    expect(ScriptedWorker.last?.terminated).toBe(1);
  });

  it('on a worker that fails to load: a start error naming the label, and the error marked handled', async () => {
    const handled = vi.fn();
    class Broken extends ScriptedWorker { override postMessage(): void { queueMicrotask(() => this.onerror?.({ message: '', preventDefault: handled })); } }
    const m = stream();
    const e = await m.runInWorker({ label: 'test worker', create: () => new Broken() as unknown as Worker, request: {}, onStream: () => undefined, onDone: () => 0 })
      .then(() => null, (x: unknown) => x);
    expect(e).toBeInstanceOf(m.WorkerStartError);
    expect((e as Error).message).toMatch(/^test worker failed to load/);
    expect(handled).toHaveBeenCalled();
    expect(ScriptedWorker.last?.terminated).toBe(1);
  });

  it('on a worker that cannot be constructed: a start error naming the label', async () => {
    const m = stream();
    const e = await m.runInWorker({ label: 'test worker', create: () => { throw new DOMException('no workers here', 'SecurityError'); }, request: {}, onStream: () => undefined, onDone: () => 0 })
      .then(() => null, (x: unknown) => x);
    expect(e).toBeInstanceOf(m.WorkerStartError);
    expect((e as Error).message).toBe('test worker could not be created: SecurityError: no workers here');
  });
});

describe('a request that cannot be sent', () => {
  it('rejects with the error at once: the worker terminated, the abort listener removed, no silence timer left', async () => {
    vi.useFakeTimers();
    class Uncloneable extends ScriptedWorker { override postMessage(): void { throw new DOMException('the request could not be cloned', 'DataCloneError'); } }
    const controller = new AbortController();
    const removed = vi.spyOn(controller.signal, 'removeEventListener');
    const e = await stream().runInWorker({ label: 'test worker', create: () => new Uncloneable() as unknown as Worker, request: {}, signal: controller.signal, silenceMs: SILENCE_MS, onStream: () => undefined, onDone: () => 0 })
      .then(() => null, (x: unknown) => x);
    expect((e as Error).name).toBe('DataCloneError');
    expect(ScriptedWorker.last?.terminated).toBe(1);
    expect(removed).toHaveBeenCalledWith('abort', expect.any(Function));
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('a worker that keeps calling the handler it was given after the run ended', () => {
  /** A browser's worker can deliver a message already in flight to the handler it kept, whatever `onmessage` was set to since. */
  class KeepsHandler {
    static last: KeepsHandler | undefined;
    kept: ((event: { data: Msg }) => void) | null = null;
    terminated = 0;
    onerror: unknown = null;
    constructor() { KeepsHandler.last = this; }
    set onmessage(handler: ((event: { data: Msg }) => void) | null) { if (handler) this.kept = handler; }
    postMessage(): void { queueMicrotask(() => this.kept?.({ data: { kind: 'tick', n: 0 } })); }
    terminate(): void { this.terminated++; }
  }
  const start = (signal?: AbortSignal) => {
    const callbacks = { stream: vi.fn(), done: vi.fn((m: Msg) => `done ${m.n}`) };
    const settled = stream().runInWorker<Msg, string>({ label: 'test worker', create: () => new KeepsHandler() as unknown as Worker, request: {}, signal, silenceMs: SILENCE_MS, onStream: callbacks.stream, onDone: callbacks.done })
      .then((v) => v, (e: Error) => `rejected: ${e.message}`);
    return { callbacks, settled };
  };
  /** Every kind of message, sent to the kept handler after the run ended: no callback runs for any of them, and the settled value stands. */
  function late(callbacks: ReturnType<typeof start>['callbacks']): void {
    const kept = KeepsHandler.last?.kept;
    expect(kept, 'the worker kept no handler').toBeTruthy();
    const before = { stream: callbacks.stream.mock.calls.length, done: callbacks.done.mock.calls.length };
    kept?.({ data: { kind: 'tick', n: 8 } });
    kept?.({ data: { kind: 'done', n: 9 } });
    kept?.({ data: { kind: 'failed', message: 'late failure' } });
    expect({ stream: callbacks.stream.mock.calls.length, done: callbacks.done.mock.calls.length }).toEqual(before);
  }

  it('after done: no stream, no done and no failure reaches the caller', async () => {
    const { callbacks, settled } = start();
    await new Promise((r) => setTimeout(r, 0));
    KeepsHandler.last?.kept?.({ data: { kind: 'done', n: 1 } });
    expect(await settled).toBe('done 1');
    late(callbacks);
    expect(callbacks.done).toHaveBeenCalledTimes(1);
  });

  it('after abort: no stream, no done and no failure reaches the caller', async () => {
    const controller = new AbortController();
    const { callbacks, settled } = start(controller.signal);
    await new Promise((r) => setTimeout(r, 0));
    controller.abort(new Error('a newer pick'));
    expect(await settled).toBe('rejected: a newer pick');
    late(callbacks);
    expect(callbacks.done).not.toHaveBeenCalled();
  });
});

describe('the same-thread fallback\'s loop', () => {
  it('yields a turn of the page between two slices, and ends at the first boundary after an abort with its reason', async () => {
    const controller = new AbortController();
    let turned = false, slices = 0;
    const seen: boolean[] = [];
    // a task of the page queued before the loop starts, on the same kind of queue the loop yields through (a timer's turn is a later one)
    const probe = new MessageChannel();
    probe.port1.onmessage = () => { turned = true; probe.port1.close(); };
    probe.port2.postMessage(null);
    const done = stream().runSliced(() => { seen.push(turned); if (++slices === 3) controller.abort(new Error('stop')); return false; }, controller.signal);
    await expect(done).rejects.toThrow('stop');
    expect(seen).toEqual([false, true, true]);
  });

  it('yields through a message-channel turn, not a timer: a timer nested past a few turns is held back to 4 ms, so there is no setTimeout call per slice', async () => {
    const timers = vi.spyOn(globalThis, 'setTimeout');
    let slices = 0;
    await stream().runSliced(() => ++slices === 5);
    expect(slices).toBe(5);
    expect(timers).not.toHaveBeenCalled();
  });

  it('ends when the slice says it is done', async () => {
    let slices = 0;
    await stream().runSliced(() => ++slices === 4);
    expect(slices).toBe(4);
  });
});
