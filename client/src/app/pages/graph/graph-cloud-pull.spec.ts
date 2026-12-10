/**
 * Pull forward's state on the Graph tab (`CloudPull`, bundle-443 fix round 7): when a layout is laid out and the camera flown, when the layout
 * stands, and when the pull is off, capped or let go. The page's own behaviour is pinned by graph-cloud.component.spec.ts.
 */
import { describe, expect, it } from 'vitest';
import { DIM } from '../../core/diagram-layout/placement-3d';
import { PULL_MEMBER_CAP, neighbourhood, type Neighbourhood } from '../../core/graph-cloud/neighbourhood';
import { NO_FILTER, cloudVisibility } from '../../core/graph-cloud/filters';
import { cloudOf } from '../../core/graph-cloud/synthetic-cloud.fixture';
import { CloudMotion, PULL_MS } from './graph-cloud-motion';
import { CloudPull, PULL_STANDS } from './graph-cloud-pull';

/** A chain a-b-c-d-e with a side branch b-x. */
const CHAIN = cloudOf({ ids: ['a', 'b', 'c', 'd', 'e', 'x'], edges: [['a', 'b'], ['b', 'c'], ['c', 'd'], ['d', 'e'], ['b', 'x']] }, 'r1');
const STEP = 100;
const base = Float32Array.from({ length: CHAIN.ids.length * DIM }, (_, k) => (k % DIM === 0 ? (k / DIM) * STEP : 0));
const hood = neighbourhood(CHAIN, CHAIN.ids.indexOf('b'), 1);
const edge = cloudVisibility(CHAIN, NO_FILTER).edge;

function pullOn(): { pull: CloudPull; motion: CloudMotion } {
  const motion = new CloudMotion();
  const pull = new CloudPull(motion);
  pull.toggle();
  return { pull, motion };
}

describe('CloudPull', () => {
  it('is off until toggled, and a picture with it off has no pull', () => {
    const pull = new CloudPull(new CloudMotion());
    expect(pull.on()).toBe(false);
    expect(pull.apply(CHAIN, base, hood, edge)).toBeNull();
    expect(pull.capped()).toBe(false);
    pull.toggle();
    expect(pull.on()).toBe(true);
    pull.toggle();
    expect(pull.on()).toBe(false);
  });

  it('lays the neighbourhood out and answers where to fly, once; the same members over the same edges stand', () => {
    const { pull, motion } = pullOn();
    const first = pull.apply(CHAIN, base, hood, edge);
    expect(first).toBeInstanceOf(Float32Array);
    expect((first as Float32Array).length).toBe(hood.members.length * DIM);
    expect(motion.pulledOrPulling).toBe(true);
    expect(pull.laidOut).toBe(true);
    // a walk answers a fresh list, so identity says nothing: equal members over equal edges stand
    const again: Neighbourhood = { ...hood, members: Int32Array.from(hood.members) };
    expect(pull.apply(CHAIN, base, again, Uint8Array.from(edge))).toBe(PULL_STANDS);
  });

  it('lays out anew when the members or the visible edges among them change', () => {
    const { pull } = pullOn();
    pull.apply(CHAIN, base, hood, edge);
    const wider = neighbourhood(CHAIN, CHAIN.ids.indexOf('b'), 2);
    expect(pull.apply(CHAIN, base, wider, edge)).toBeInstanceOf(Float32Array);
    const hidden = Uint8Array.from(edge);
    hidden[0] = 0;
    expect(pull.apply(CHAIN, base, wider, hidden)).toBeInstanceOf(Float32Array);
  });

  it('refuses a neighbourhood past the cap: no layout, the note on, and the cap\'s own number', () => {
    const { pull, motion } = pullOn();
    const big: Neighbourhood = { ...hood, members: new Int32Array(PULL_MEMBER_CAP + 1) };
    expect(pull.apply(CHAIN, base, big, edge)).toBeNull();
    expect(pull.capped()).toBe(true);
    expect(pull.limit).toBe(PULL_MEMBER_CAP);
    expect(motion.pulledOrPulling).toBe(false);
    expect(pull.laidOut).toBe(false);
    expect(pull.positions(base)).toBe(base);
    // a pick within the cap takes the note down
    pull.apply(CHAIN, base, hood, edge);
    expect(pull.capped()).toBe(false);
  });

  it('sends the pull back when the pick goes, and lets the layout go once it is back and still', () => {
    const { pull, motion } = pullOn();
    pull.apply(CHAIN, base, hood, edge);
    motion.step(0);
    motion.step(PULL_MS);
    expect(motion.pullT).toBe(1);
    const out = pull.settle(base);
    expect(out).not.toBe(base);
    expect(Array.from(out)).not.toEqual(Array.from(base));
    expect(pull.apply(CHAIN, base, null, edge)).toBeNull();
    expect(motion.pulledOrPulling).toBe(false);
    motion.step(PULL_MS + 1);
    motion.step(PULL_MS * 2 + 1);
    expect(motion.pullT).toBe(0);
    expect(pull.settle(base)).toBe(base);
    expect(pull.laidOut, 'let go once back and still').toBe(false);
    // the layout is gone: a pick that comes back is laid out anew, not found standing
    expect(pull.apply(CHAIN, base, hood, edge)).toBeInstanceOf(Float32Array);
  });

  it('is cleared with the cloud: no layout, no note', () => {
    const { pull } = pullOn();
    pull.apply(CHAIN, base, { ...hood, members: new Int32Array(PULL_MEMBER_CAP + 1) }, edge);
    expect(pull.capped()).toBe(true);
    pull.apply(CHAIN, base, hood, edge);
    pull.clear();
    expect(pull.capped()).toBe(false);
    expect(pull.positions(base)).toBe(base);
    expect(pull.apply(CHAIN, base, hood, edge)).toBeInstanceOf(Float32Array);
  });
});
