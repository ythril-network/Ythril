/**
 * The record drawer sends a date of a chrono entry only when the person changed it (Q-631).
 *
 * The form holds a date to the minute, in the time zone of the reader, and sent both dates with every save. So a new title turned a whole day into
 * a time, cut the seconds off, and could give the entry another day. A date that was sent unclear, before 7.0, was shown as an empty field; an
 * empty start held every save back, so such an entry could not be given a new title at all.
 *
 * The rule: a save names a date only when the form holds another value than it did when it was opened or last saved. That holds for each form a
 * stored date can have, at the start and at the end, and again after a save. A save without an answer may have been stored, so a date it changed
 * is named again, also when the person set it back.
 */
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DRAWER_EDITORS, mountDrawer, settle } from '../../testing/brain-editors-harness';
import { aChrono } from '../../testing/records';

type Dates = { startsAt: string; endsAt?: string };
type Body = Partial<Dates> & { title?: string; deleteFields?: string[] };

const CHRONO = DRAWER_EDITORS.find(e => e.kind === 'chrono')!;
/** One date of each form a store can hold. */
const FORMS: [what: string, date: string][] = [
  ['a whole day', '2026-12-24'],
  ['a time with seconds', '2026-12-24T09:00:30.500Z'],
  ['a time with an offset', '2026-12-24T10:00:00+01:00'],
  ['a time without a zone', '2026-12-24T10:00'],
  ['a day with two readings', '03/04/2026'],
  ['a text that is no date', 'some time in spring'],
];
const LATER = '2027-01-31T10:00';

/** What the server has once it took these fields of the form: a time as its moment, everything else as it is. */
const storedAs = (typed: Partial<Dates & { title: string }>): Partial<Dates & { title: string }> =>
  Object.fromEntries(Object.entries(typed).map(([field, value]) => [field, field !== 'title' && value?.includes('T') ? new Date(value).toISOString() : value]));

/** The drawer open on an entry with these dates; `api.updateChrono` stores what it is sent. */
async function openOn(dates: Dates) {
  const drawer = mountDrawer(CHRONO);
  let row = aChrono({ _id: 'r1', title: 'Meeting', type: 'event', ...dates });
  drawer.state.open('chrono', structuredClone(row));
  await settle(drawer.fixture);
  const sent = (): Body[] => drawer.api['updateChrono']!.mock.calls.map(call => call[2] as Body);
  const press = async (typed: Partial<Dates & { title: string }>): Promise<void> => {
    Object.assign(drawer.state.drawerEditChrono, typed);
    await settle(drawer.fixture);
    drawer.host.querySelector<HTMLButtonElement>('.drawer-header .btn-primary')!.click();
    await settle(drawer.fixture);
  };
  return {
    sent,
    form: drawer.state.drawerEditChrono,
    /** The form as it is now: an answer puts a new object in its place. */
    shown: () => drawer.state.drawerEditChrono,
    /** `meanwhile` is what somebody else stored before this save arrived. */
    save: async (typed: Partial<Dates & { title: string }>, meanwhile: Partial<Dates> = {}) => {
      row = { ...row, ...meanwhile, ...storedAs(typed) };
      drawer.answerUpdate(row, {});
      await press(typed);
    },
    saveWithoutAnswer: async (typed: Partial<Dates>) => {
      drawer.failUpdate(0, null);
      await press(typed);
    },
  };
}

beforeEach(() => TestBed.resetTestingModule());
afterEach(() => { document.body.innerHTML = ''; });

const datesIn = (body: Body | undefined) => ({ named: Object.keys(body ?? {}).filter(k => k === 'startsAt' || k === 'endsAt'), removed: body?.deleteFields ?? [] });

describe.each(FORMS)('%s', (_what, date) => {
  it.each([
    ['at the start', { startsAt: date, endsAt: '2027-03-01T09:00:00.000Z' }],
    ['at the end', { startsAt: '2026-01-01T09:00:00.000Z', endsAt: date }],
    ['at the start of an entry without an end', { startsAt: date }],
  ])('%s: a new title is saved and names neither date, and neither does the next one', async (_where, dates) => {
    const drawer = await openOn(dates);
    await drawer.save({ title: 'Renamed' });
    await drawer.save({ title: 'Renamed again' });
    expect(drawer.sent().map(b => b.title)).toEqual(['Renamed', 'Renamed again']);
    expect(drawer.sent().map(datesIn)).toEqual([{ named: [], removed: [] }, { named: [], removed: [] }]);
  });
});

it.each(['startsAt', 'endsAt'] as const)('a changed %s is sent alone, and is not sent again with the next save', async (field) => {
  const drawer = await openOn({ startsAt: '2026-12-24', endsAt: '2026-12-31' });
  await drawer.save({ [field]: LATER });
  await drawer.save({ title: 'Renamed' });
  expect(drawer.sent().map(b => datesIn(b).named)).toEqual([[field], []]);
  expect(drawer.sent()[0]![field]).toBe(new Date(LATER).toISOString());
});

it('a date that was changed and set back is not sent', async () => {
  const drawer = await openOn({ startsAt: '2026-12-24T09:00:30.500Z' });
  const shown = drawer.form.startsAt;
  Object.assign(drawer.form, { startsAt: LATER });
  await drawer.save({ startsAt: shown, title: 'Renamed' });
  expect(drawer.sent().map(datesIn)).toEqual([{ named: [], removed: [] }]);
});

it.each([
  ['a changed start', 'startsAt', LATER],
  ['a changed end', 'endsAt', LATER],
  ['an emptied end', 'endsAt', ''],
] as const)('%s, set back after a save without an answer, is sent as it was stored, to the millisecond', async (_what, field, typed) => {
  const stored = { startsAt: '2026-12-24T09:00:30.500Z', endsAt: '2026-12-31T09:00:30.500Z' };
  const drawer = await openOn(stored);
  const shown = drawer.form[field];
  await drawer.saveWithoutAnswer({ [field]: typed });
  await drawer.save({ [field]: shown });
  expect(datesIn(drawer.sent()[0])).toEqual(typed ? { named: [field], removed: [] } : { named: [], removed: [field] });
  expect(datesIn(drawer.sent()[1])).toEqual({ named: [field], removed: [] });
  expect(drawer.sent()[1]![field]).toBe(stored[field]);
});

it('a date somebody else changed comes into the form with the answer to a save, and is not sent back', async () => {
  const drawer = await openOn({ startsAt: '2026-12-24', endsAt: '2026-12-31' });
  await drawer.save({ title: 'Renamed' }, { endsAt: '2027-01-02' });
  expect([drawer.shown().startsAt, drawer.shown().endsAt]).toEqual(['2026-12-24', '2027-01-02']);
  await drawer.save({ title: 'Renamed again' });
  expect(drawer.sent().map(b => datesIn(b).named)).toEqual([[], []]);
});
