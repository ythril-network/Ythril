/**
 * The views hold the routing host while they are open and let it go when they close (F-RE1, the pre-ship sweep): `endSpareRouteWorker` had no
 * caller, so the warm spare worker of the last view that closed stayed a thread of the page for its 60 s idle limit. The last view to close ends it;
 * a view that closes while another is open leaves it, which the other's next pick takes.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as token from './route-steps-token';
import { IdleWorker, leaveSpareWorker } from './route-steps-harness';

interface HoldApi { holdRouteHost(): () => void }
const hold = (): (() => void) => {
  const m = token as unknown as Partial<HoldApi>;
  expect(typeof m.holdRouteHost, 'route-steps-token.ts exports no holdRouteHost').toBe('function');
  return m.holdRouteHost!();
};

afterEach(async () => {
  vi.unstubAllGlobals();
  (await import('../../../core/diagram-layout/route-steps')).endSpareRouteWorker();
});

describe('the routing host is held by the open views', () => {
  it('the last view to let go ends the spare worker', async () => {
    vi.stubGlobal('Worker', IdleWorker);
    await token.preloadRouteSteps();
    const release = hold();
    const spare = await leaveSpareWorker();
    expect(spare.terminated, 'premise: a spare waits').toBe(false);
    release();
    expect(spare.terminated, 'the spare worker stayed after the last view closed').toBe(true);
  });

  it('a view that closes while another is open leaves the spare for it; the other\'s close ends it', async () => {
    vi.stubGlobal('Worker', IdleWorker);
    await token.preloadRouteSteps();
    const first = hold(), second = hold();
    const spare = await leaveSpareWorker();
    first();
    first();
    expect(spare.terminated, 'the spare was ended while a view still held the host (or a second release counted twice)').toBe(false);
    second();
    expect(spare.terminated, 'the spare stayed after both views closed').toBe(true);
  });
});
