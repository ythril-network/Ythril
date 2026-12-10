/**
 * The Graph tab marks its first picture and its settled layout for the browser bench (bundle-442, Q-1087; DEC-F48-2).
 *
 * testing/graph-cloud-bench.mjs reads two W3C User Timing marks to measure what the owner's budgets name: the first picture of a cloud
 * (with a cached layout, and on a first open) and the layout settling. The names live in one constant, `GRAPH_CLOUD_MARKS`; the bench is
 * plain JavaScript and repeats them, and testing/standalone/the-graph-cloud-bench-reads-the-marks-the-tab-writes.test.js holds the two
 * spellings equal, so a renamed mark fails there instead of making the bench time out.
 *
 * Each case is a clause of that contract:
 * - a load marks each once: the first picture at the first draw after the renderer is made, the layout when the final positions are shown;
 * - a second load starts from no marks, so its numbers are its own and not the first load's;
 * - with no WebGL2 nothing is drawn, so there is no first picture to mark, and the layout still settles.
 *
 * jsdom's `performance` has no `mark`, so each case stands in a recording one around the real clock.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RecordingLayoutStore } from '../../core/graph-cloud/recording-layout-store.fixture';
import { GRAPH_CLOUD_MARKS } from './graph-cloud-marks';
import { answer, loaded, mount, settle, urlOf, withoutWebGl } from './graph-cloud.harness.fixture';

/** The marks written, in order, and the clears. */
let written: string[];

beforeEach(() => {
  written = [];
  const real = globalThis.performance;
  vi.stubGlobal('performance', {
    now: () => real.now(),
    timeOrigin: real.timeOrigin,
    mark: (name: string) => { written.push(name); },
    clearMarks: (name?: string) => { written = name === undefined ? [] : written.filter((n) => n !== name); },
    getEntriesByName: (name: string) => written.filter((n) => n === name).map((n) => ({ name: n })),
  });
});

afterEach(() => { vi.unstubAllGlobals(); });

const count = (name: string): number => written.filter((n) => n === name).length;

describe('the marks the browser bench reads (Q-1087)', () => {
  it('a load marks its first picture once and its settled layout once', async () => {
    await loaded('work');
    expect(count(GRAPH_CLOUD_MARKS.firstPicture), 'first picture').toBe(1);
    expect(count(GRAPH_CLOUD_MARKS.layoutSettled), 'layout settled').toBe(1);
  });

  it('a second load starts from no marks: each is still written once', async () => {
    const store = new RecordingLayoutStore();
    const first = await loaded('work', undefined, store);
    await settle();
    first.fixture.destroy();
    await loaded('work', undefined, store);
    expect(count(GRAPH_CLOUD_MARKS.firstPicture), 'first picture after a second load').toBe(1);
    expect(count(GRAPH_CLOUD_MARKS.layoutSettled), 'layout settled after a second load').toBe(1);
  });

  it('with no WebGL2 there is no first picture, and the layout still settles', async () => {
    withoutWebGl();
    const page = mount();
    page.http.expectOne(urlOf('work')).flush(answer('work'));
    await settle();
    page.frames.run(0);
    expect(count(GRAPH_CLOUD_MARKS.firstPicture)).toBe(0);
    expect(count(GRAPH_CLOUD_MARKS.layoutSettled)).toBe(1);
  });
});
