import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EMPTY_FOR_MS, LiveAnnouncement } from './live-announcement';

const make = (): LiveAnnouncement => TestBed.runInInjectionContext(() => new LiveAnnouncement());

beforeEach(() => { TestBed.resetTestingModule(); vi.useFakeTimers(); });
afterEach(() => vi.useRealTimers());

describe('LiveAnnouncement', () => {
  it('says a sentence after the gap, and holds it', () => {
    const a = make();
    a.say('Deleted a.txt');
    expect(a.text()).toBe('');
    vi.advanceTimersByTime(EMPTY_FOR_MS);
    expect(a.text()).toBe('Deleted a.txt');
  });

  it('the SAME sentence said again empties the region first, so it changes twice', () => {
    const a = make();
    a.say('Deleted a.txt');
    vi.advanceTimersByTime(EMPTY_FOR_MS);
    a.say('Deleted a.txt');
    expect(a.text(), 'cleared the moment it is said again').toBe('');
    vi.advanceTimersByTime(EMPTY_FOR_MS);
    expect(a.text()).toBe('Deleted a.txt');
  });

  it('a call made while one is pending replaces it: the region ends on the latest', () => {
    const a = make();
    a.say('first');
    vi.advanceTimersByTime(EMPTY_FOR_MS - 1);
    a.say('second');
    vi.advanceTimersByTime(EMPTY_FOR_MS);
    expect(a.text()).toBe('second');
  });

  it('a pending sentence is dropped when the owner is destroyed', () => {
    const a = make();
    a.say('never heard');
    TestBed.resetTestingModule();
    vi.advanceTimersByTime(EMPTY_FOR_MS * 2);
    expect(a.text()).toBe('');
  });
});

/**
 * A settle time (bundle-441, R30 and guard G6): the Graph tab's counts region is a `LiveAnnouncement(700)`, so a burst of keystrokes in search
 * is announced once, the last count, 700 ms after the last keystroke, never once per keystroke.
 */
describe('LiveAnnouncement with a settle time', () => {
  /** The Graph tab's counts settle (design 5.3); the gaps between keystrokes are shorter than it. */
  const SETTLE = 700, KEYSTROKE_GAP = 150;
  const settled = (): LiveAnnouncement => TestBed.runInInjectionContext(() => new LiveAnnouncement(SETTLE));

  it('with a settle time, a burst of calls announces once, the last, after the burst', () => {
    const a = settled();
    const heard: string[] = [];
    const listen = (): void => { if (a.text() !== '' && heard[heard.length - 1] !== a.text()) heard.push(a.text()); };
    for (const sentence of ['12 matches', '5 matches', '2 matches']) {
      a.say(sentence);
      for (let t = 0; t < KEYSTROKE_GAP; t += 10) { vi.advanceTimersByTime(10); listen(); }
    }
    for (let t = KEYSTROKE_GAP; t < SETTLE - 10; t += 10) { vi.advanceTimersByTime(10); listen(); }
    expect(a.text(), 'still silent just before the settle time ends').toBe('');
    vi.advanceTimersByTime(10 + EMPTY_FOR_MS);
    listen();
    expect(heard).toEqual(['2 matches']);
  });

  it('waits the settle time, not the empty gap, before it speaks', () => {
    const a = settled();
    a.say('6 of 6 records');
    vi.advanceTimersByTime(EMPTY_FOR_MS);
    expect(a.text(), 'the default gap has passed, the settle time has not').toBe('');
    vi.advanceTimersByTime(SETTLE - EMPTY_FOR_MS);
    expect(a.text()).toBe('6 of 6 records');
  });

  it('a settle time shorter than the empty gap still leaves the region empty for the gap', () => {
    const a = TestBed.runInInjectionContext(() => new LiveAnnouncement(1));
    a.say('again');
    vi.advanceTimersByTime(EMPTY_FOR_MS - 1);
    expect(a.text()).toBe('');
    vi.advanceTimersByTime(1);
    expect(a.text()).toBe('again');
  });
});
