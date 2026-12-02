/**
 * The browser's companion rows are the server's (Q-1004, design Q4 and Q5), and the UCUM table is fetched once, only when a type marks a
 * quantity (design Q3).
 *
 * ## What is held
 *
 * - `localRows` of the overfull record are `companionViolations`' rows (the package function the server's validator calls), field, code,
 *   params and reason alike: the drawer cannot say what the server does not.
 * - `localRefusalRows` words them through the client's one row builder: the same text as `describeRefusal` of a server refusal carrying
 *   those rows, in the shipped English.
 * - A type marking only languages needs no table: its rows come without one, and no request for the table is made.
 * - A type marking a quantity makes one request for `assets/ucum/ucum-essence.xml`, with the table's version as a cache-buster; asking again
 *   makes none; a request that fails leaves the table `'failed'` (the editor then says Save checks units).
 */
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TranslocoService } from '@jsverse/transloco';
import { describe, it, expect, beforeEach } from 'vitest';
import { companionViolations, readUcumTable } from '@ythril-network/schema';
import { getTranslocoModule } from '../testing/transloco-testing';
import { locale } from '../testing/files-page-harness';
import { ucumTableText } from '../testing/ucum-table';
import { OVERFULL, PRODUCT } from '../testing/companion-records';
import { CompanionRulesService } from './companion-rules.service';
import { describeRefusal, localRefusalRows } from './refusal-text';

const UNKNOWN_TAG_SENTENCE = '"english" is not a language tag. Use a code such as en or en-GB.';
const METRE_FOR_KG_SENTENCE = 'm is a length and cannot be compared with kg. Use a weight unit such as g, kg or [lb_av].';

const shape = (rows: { field: string; code?: string; params?: unknown; reason?: string }[]) =>
  rows.map(({ field, code, params, reason }) => ({ field, code, params, reason })).sort((a, b) => `${a.code}${a.field}`.localeCompare(`${b.code}${b.field}`));

function setup() {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [getTranslocoModule({ translation: { en: locale('en') } })],
    providers: [provideHttpClient(), provideHttpClientTesting()],
  });
  return { service: TestBed.inject(CompanionRulesService), http: TestBed.inject(HttpTestingController), transloco: TestBed.inject(TranslocoService) };
}

const tableRequests = (http: HttpTestingController) => http.match(r => r.url.startsWith('assets/ucum/ucum-essence.xml'));

describe('CompanionRulesService and the lazy rules', () => {
  beforeEach(() => TestBed.resetTestingModule());

  it('the local rows of the overfull record are the package\'s rows, which the server answers', async () => {
    const { service } = setup();
    await service.ensure([{ label: PRODUCT['label']! }]);
    const rules = service.rules();
    expect(rules, 'the rules module did not load').toBeTruthy();
    const local = rules!.localRows(OVERFULL, PRODUCT, rules!.readTable(ucumTableText()));
    // Written out, not read back from the function the rows are built with: a row dropped from that function must fail here.
    expect(shape(local)).toEqual([
      { field: 'properties.label@english', code: 'language_tag_invalid', params: { key: 'label@english', tag: 'english' }, reason: UNKNOWN_TAG_SENTENCE },
      { field: 'properties.weight@unit', code: 'unit_not_convertible', params: { property: 'weight', unit: 'm', usualUnit: 'kg' }, reason: METRE_FOR_KG_SENTENCE },
    ]);
    // And what the package answers for the same record is the same two rows.
    const table = readUcumTable(ucumTableText());
    expect(shape(local)).toEqual(shape(companionViolations(OVERFULL, { propertySchemas: PRODUCT }, table)));
  });

  it('localRefusalRows words them in the shipped English, as written here', async () => {
    const { service, transloco } = setup();
    // The rules alone: the table is read from the repository below, so no fetch is left waiting.
    await service.ensure([{ label: PRODUCT['label']! }]);
    const rules = service.rules()!;
    const rows = rules.localRows(OVERFULL, PRODUCT, rules.readTable(ucumTableText()));
    const local = localRefusalRows(transloco, 'en', rows);
    expect(local.map(r => [r.key, r.text, r.reason])).toEqual([
      ['label@english', 'label@english: "english" is not a language tag; use a code such as en or en-GB', '"english" is not a language tag; use a code such as en or en-GB'],
      ['weight@unit', 'weight@unit: the unit "m" of weight cannot be converted to kg', 'the unit "m" of weight cannot be converted to kg'],
    ]);
    // A server refusal carrying the same rows is worded alike (one row builder).
    const body = { error: 'schema_violation', introduced: rows };
    const server = describeRefusal(transloco, 'en', { status: 422, error: body }).rows;
    expect(server.map(r => [r.key, r.text, r.reason])).toEqual(local.map(r => [r.key, r.text, r.reason]));
  });

  it('a type marking only languages loads the rules and asks for no table; its rows need none', async () => {
    const { service, http } = setup();
    await service.ensure([{ label: PRODUCT['label']! }]);
    expect(tableRequests(http)).toHaveLength(0);
    expect(service.table()).toBeNull();
    const rows = service.rules()!.localRows({ 'label@english': 'x', 'label@de': 'y' }, { label: PRODUCT['label']! }, null);
    expect(rows.map(r => r.code)).toEqual(['language_tag_invalid']);
  });

  it('a type marking a quantity fetches the table once, with its version, and never again', async () => {
    const { service, http } = setup();
    const first = service.ensure([PRODUCT]);
    await Promise.resolve();
    await new Promise(r => setTimeout(r, 0));
    const asked = tableRequests(http);
    expect(asked).toHaveLength(1);
    expect(asked[0]!.request.url).toMatch(/^assets\/ucum\/ucum-essence\.xml\?v=2\.2/);
    expect(asked[0]!.request.responseType).toBe('text');
    asked[0]!.flush(ucumTableText());
    await first;
    await service.ensure([PRODUCT]);
    await service.ensure([PRODUCT, { other: { type: 'number', carries: { kind: 'quantity', unit: 'm' } } }]);
    expect(tableRequests(http)).toHaveLength(0);
    const table = service.table();
    expect(table && table !== 'failed' ? table.version : table).toMatch(/^2\.2\//);
  });

  it('a table that cannot be fetched leaves it failed, and nothing asks again', async () => {
    const { service, http } = setup();
    const first = service.ensure([PRODUCT]);
    await new Promise(r => setTimeout(r, 0));
    tableRequests(http)[0]!.flush('gone', { status: 404, statusText: 'Not Found' });
    await first;
    expect(service.table()).toBe('failed');
    await service.ensure([PRODUCT]);
    expect(tableRequests(http)).toHaveLength(0);
  });

  it('nothing marked: neither the rules nor the table load', async () => {
    const { service, http } = setup();
    await service.ensure([{ colour: { type: 'string' } }, undefined]);
    expect(service.rules()).toBeNull();
    expect(tableRequests(http)).toHaveLength(0);
  });
});
