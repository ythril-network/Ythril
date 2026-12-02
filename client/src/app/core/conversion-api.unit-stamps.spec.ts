/**
 * What the client reads of a usual-unit change (Q-1005, rest; bundle-392, A8): the count it shows before Save, and the rows the save answers.
 *
 * ## The rule
 *
 * - `holdingCount(spaceId, kind, type, property)` counts the records the server's stamp keeps: the type's chosen versions (forks left out) whose
 *   property is a number with no unit companion (`unit-stamp-count.ts`, `convert.unitStamps[i].records`). A count by existence alone would say 412
 *   for records the stamp leaves alone (a value already in a unit, a text), so the editor would promise a rewrite the save does not make. `null` when
 *   it could not be read: a count not obtained is never zero.
 * - `unitStampsOf(answer)` reads `convert.unitStamps` of a save's answer, with `outOfBounds`, and folds the `unit_stamp_leaves_bounds` warning rows
 *   into them; it drops a row that is not shaped as the server answers, and answers `[]` for anything that is no answer.
 *
 * ## Seen red
 *
 * Red on a4ebd61bc: `ConversionApi.holdingCount` and `unitStampsOf` do not exist.
 */
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { firstValueFrom } from 'rxjs';
import { ConversionApi, unitStampsOf } from './conversion-api.service';

let api: ConversionApi;
let http: HttpTestingController;

beforeEach(() => {
  TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
  api = TestBed.inject(ConversionApi);
  http = TestBed.inject(HttpTestingController);
});
afterEach(() => http.verify());

describe('holdingCount (the records a usual-unit change keeps)', () => {
  it('asks the type\'s records, forks left out, whose property is a number with no unit companion, and reads the total', async () => {
    const call = firstValueFrom(api.holdingCount('shop', 'entity', 'Product', 'weight'));
    const req = http.expectOne('/api/filter');
    expect(req.request.body).toEqual({
      space: 'shop', collection: 'entities',
      filter: {
        type: { $eq: 'Product', $not: { $type: 'array' } }, forkOf: null,
        'properties.weight': { $type: 'number' }, 'properties.weight@unit': { $exists: false },
      },
      limit: 1, projection: { _id: 1 },
    });
    req.flush({ ok: true, data: { results: [], total: 412 } });
    expect(await call).toBe(412);
  });

  it('is null when it could not be read, and when the answer has no total', async () => {
    const failed = firstValueFrom(api.holdingCount('shop', 'entity', 'Product', 'weight'));
    http.expectOne('/api/filter').flush({ error: 'x' }, { status: 403, statusText: 'Forbidden' });
    expect(await failed).toBeNull();
    const bare = firstValueFrom(api.holdingCount('shop', 'entity', 'Product', 'weight'));
    http.expectOne('/api/filter').flush({ ok: true, data: { results: [] } });
    expect(await bare).toBeNull();
  });
});

describe('unitStampsOf (the rows a save answered)', () => {
  const stamp = { kind: 'entity', type: 'Product', property: 'weight', from: 'kg', to: 'g', records: 412, counted: 'all' };

  it('reads convert.unitStamps with outOfBounds', () => {
    const answer = { space: {}, convert: { state: 'started', types: [], unitStamps: [{ ...stamp, outOfBounds: { records: 3, counted: 'at_least' } }] } };
    expect(unitStampsOf(answer)).toEqual([{ ...stamp, outOfBounds: { records: 3, counted: 'at_least' } }]);
  });

  it('puts the unit_stamp_leaves_bounds warning on the row it is about, and keeps one the answer has no row for', () => {
    const warning = { code: 'unit_stamp_leaves_bounds', kind: 'entity', type: 'Product', property: 'weight', records: 3, counted: 'all' };
    expect(unitStampsOf({ convert: { unitStamps: [stamp] }, warnings: [warning] })).toEqual([{ ...stamp, outOfBounds: { records: 3, counted: 'all' } }]);
    expect(unitStampsOf({ warnings: [warning, { code: 'members_may_refuse_new_keys' }] }))
      .toEqual([{ kind: 'entity', type: 'Product', property: 'weight', from: '', to: '', records: 0, counted: 'all', outOfBounds: { records: 3, counted: 'all' } }]);
  });

  it('keeps a row whose count could not be made as unknown, with no number (bundle-392, S-B6 on the server): never dropped, never a zero', () => {
    const unknown = { kind: 'entity', type: 'Product', property: 'weight', from: 'kg', to: 'g', counted: 'unknown' };
    expect(unitStampsOf({ convert: { unitStamps: [unknown] } })).toEqual([unknown]);
    const cut = { ...stamp, outOfBounds: { counted: 'unknown' } };
    expect(unitStampsOf({ convert: { unitStamps: [cut] } })).toEqual([cut]);
    const warning = { code: 'unit_stamp_leaves_bounds', kind: 'entity', type: 'Product', property: 'weight', counted: 'unknown' };
    expect(unitStampsOf({ convert: { unitStamps: [stamp] }, warnings: [warning] })).toEqual([{ ...stamp, outOfBounds: { counted: 'unknown' } }]);
    expect(unitStampsOf({ warnings: [warning] })).toEqual([{ kind: 'entity', type: 'Product', property: 'weight', from: '', to: '', counted: 'unknown', outOfBounds: { counted: 'unknown' } }]);
    // a number beside `unknown` is not an answer the server gives: the row is not shaped as one
    expect(unitStampsOf({ convert: { unitStamps: [{ ...unknown, records: 5 }] } })).toEqual([unknown]);
  });

  it('drops a row that is not shaped as the server answers, and answers nothing for what is no answer', () => {
    expect(unitStampsOf({ convert: { unitStamps: [{ ...stamp, records: 'many' }, { ...stamp, kind: 'file' }, null, 7, stamp] } })).toEqual([stamp]);
    for (const nothing of [null, undefined, 'x', 7, {}, { convert: null }, { convert: { unitStamps: 'x' } }, { warnings: 'x' }]) expect(unitStampsOf(nothing)).toEqual([]);
  });
});
