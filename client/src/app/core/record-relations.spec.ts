/**
 * The relations of one record, one page at a time (Q-949): what the record drawer's "Starts here" and "Ends here" groups read.
 *
 * ## The rule
 *
 * A record's relations are the edges whose `from` is its id (they start here) and the edges whose `to` is its id (they end here),
 * each group asked on its own through the existing `/api/filter` door on `edges`, 10 at a time, paged with `skip`, its count the
 * door's `total`. A row names the OTHER end by the name the server hydrated (`toName` going out, `fromName` coming in), or by that
 * end's id when the server could not name it, and says what kind of record the other end is (`toKind`/`fromKind`, entity when absent).
 *
 * Driven against the real `HttpClient` through Angular's testing backend: the bodies the client sends are read as the server would
 * receive them.
 */
import { TestBed } from '@angular/core/testing';
import { HttpClient, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting, type TestRequest } from '@angular/common/http/testing';
import { describe, it, expect, beforeEach } from 'vitest';
import { firstValueFrom } from 'rxjs';
import { anEdge } from '../testing/records';
import { relationsPage, RelationGroup, type RelationsPage } from './record-relations';

function setUp(): { http: HttpClient; ctl: HttpTestingController } {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
  return { http: TestBed.inject(HttpClient), ctl: TestBed.inject(HttpTestingController) };
}

/** The one pending filter request, and its body. */
function onlyFilter(ctl: HttpTestingController): TestRequest {
  const reqs = ctl.match(r => r.url === '/api/filter');
  expect(reqs.length, 'exactly one filter request is pending').toBe(1);
  return reqs[0]!;
}

/** The kinds an entity's end is never: an entity end is stored with no kind at all (or, from an older writer, `entity`). */
const NOT_ENTITY = ['fact', 'chrono', 'file'];

const answer = (req: TestRequest, results: unknown[], total: number) => req.flush({ ok: true, data: { results, total } });

/** n edges ending at `id`, each from a distinct named entity. */
function edgesInto(id: string, n: number, from = 0) {
  return Array.from({ length: n }, (_, i) => anEdge({ _id: `x${from + i}`, from: `p${from + i}`, fromName: `Person ${from + i}`, to: id, label: 'works_at' }));
}

describe('relationsPage', () => {
  beforeEach(() => TestBed.resetTestingModule());

  it('asks the edges that START at the record by { from: id }, 10 at a time, and names each by its far end', async () => {
    const { http, ctl } = setUp();
    const page = firstValueFrom(relationsPage(http, 'work', 'e1', 'out', 0, 'entity'));
    const req = onlyFilter(ctl);
    expect(req.request.body).toEqual({ space: 'work', collection: 'edges', filter: { from: 'e1', fromKind: { $nin: NOT_ENTITY } }, limit: 10 });
    answer(req, [anEdge({ _id: 'x1', from: 'e1', to: 'e2', toName: 'Acme Corp', label: 'works_at' }), anEdge({ _id: 'x2', from: 'e1', to: 'f9', label: 'cites', toKind: 'fact' } as never)], 2);
    const got: RelationsPage = await page;
    expect(got.total).toBe(2);
    expect(got.relations.map(r => [r.edge._id, r.edge.label, r.otherId, r.otherName, r.otherKind])).toEqual([
      ['x1', 'works_at', 'e2', 'Acme Corp', 'entity'],
      // The server could not name it: the row shows the far end's id.
      ['x2', 'cites', 'f9', 'f9', 'fact'],
    ]);
  });

  it('asks the edges that END at the record by { to: id }, and the far end is the edge\'s from', async () => {
    const { http, ctl } = setUp();
    const page = firstValueFrom(relationsPage(http, '@lens', 'e1', 'in', 10, 'entity'));
    const req = onlyFilter(ctl);
    expect(req.request.body).toEqual({ space: '@lens', collection: 'edges', filter: { to: 'e1', toKind: { $nin: NOT_ENTITY }, $nor: [{ from: 'e1', fromKind: { $nin: NOT_ENTITY } }] }, limit: 10, skip: 10 });
    answer(req, [anEdge({ _id: 'x7', from: 'c3', fromName: 'Clara Jung', fromKind: 'chrono', to: 'e1', label: 'knows' } as never)], 11);
    const got = await page;
    expect(got.total).toBe(11);
    expect(got.relations.map(r => [r.edge._id, r.otherId, r.otherName, r.otherKind])).toEqual([['x7', 'c3', 'Clara Jung', 'chrono']]);
  });

  it.each(['fact', 'chrono', 'file'] as const)('a %s\'s relations ask by its kind at that end, so an entity that shares its id is never listed as its own', async (kind) => {
    const { http, ctl } = setUp();
    const out = firstValueFrom(relationsPage(http, 'work', 'same-id', 'out', 0, kind));
    const outReq = onlyFilter(ctl);
    expect(outReq.request.body).toEqual({ space: 'work', collection: 'edges', filter: { from: 'same-id', fromKind: kind }, limit: 10 });
    answer(outReq, [], 0);
    await out;
    const inn = firstValueFrom(relationsPage(http, 'work', 'same-id', 'in', 0, kind));
    const inReq = onlyFilter(ctl);
    // a relation from the record to itself starts AND ends here; the same id at another kind is another record, so it stays
    expect(inReq.request.body).toEqual({ space: 'work', collection: 'edges', filter: { to: 'same-id', toKind: kind, $nor: [{ from: 'same-id', fromKind: kind }] }, limit: 10 });
    answer(inReq, [], 0);
    await inn;
  });

  it('an entity\'s relations never ask for an edge whose end is a fact, chrono entry or file, so a fact that shares its id is never listed as its own', () => {
    const { http, ctl } = setUp();
    void firstValueFrom(relationsPage(http, 'work', 'same-id', 'out', 0, 'entity'));
    expect(onlyFilter(ctl).request.body.filter).toEqual({ from: 'same-id', fromKind: { $nin: NOT_ENTITY } });
  });
});

describe('RelationGroup', () => {
  beforeEach(() => TestBed.resetTestingModule());

  it('loads the first 10 with the total, and each "more" asks the next 10 with skip and appends them', () => {
    const { http, ctl } = setUp();
    const group = new RelationGroup(http, 'in');
    group.load('work', 'acme', 'entity');
    let req = onlyFilter(ctl);
    expect(req.request.body.skip).toBeUndefined();
    answer(req, edgesInto('acme', 10), 33);
    expect(group.relations().map(r => r.otherId)).toEqual(edgesInto('acme', 10).map(e => e.from));
    expect(group.total()).toBe(33);
    expect(group.notShown()).toBe(23);

    group.more();
    req = onlyFilter(ctl);
    expect(req.request.body).toEqual({ space: 'work', collection: 'edges', filter: { to: 'acme', toKind: { $nin: NOT_ENTITY }, $nor: [{ from: 'acme', fromKind: { $nin: NOT_ENTITY } }] }, limit: 10, skip: 10 });
    answer(req, edgesInto('acme', 10, 10), 33);
    expect(group.relations().map(r => r.edge._id)).toEqual([...edgesInto('acme', 10), ...edgesInto('acme', 10, 10)].map(e => e._id));
    expect(group.notShown()).toBe(13);
  });

  it('opening another record drops the first record\'s answer, so its rows never show under the second', () => {
    const { http, ctl } = setUp();
    const group = new RelationGroup(http, 'out');
    group.load('work', 'first', 'entity');
    const stale = onlyFilter(ctl);
    group.load('work', 'second', 'entity');
    expect(stale.cancelled, 'the first record\'s read is still running').toBe(true);
    const fresh = onlyFilter(ctl);
    expect(fresh.request.body.filter).toEqual({ from: 'second', fromKind: { $nin: NOT_ENTITY } });
    answer(fresh, [anEdge({ _id: 'x2', from: 'second', to: 'z', toName: 'Zed' })], 1);
    expect(group.relations().map(r => r.otherName)).toEqual(['Zed']);
  });

  it('a page that repeats a row already listed (an edge was written between the pages) adds it once, and the next page still moves on', () => {
    const { http, ctl } = setUp();
    const group = new RelationGroup(http, 'in');
    group.load('work', 'acme', 'entity');
    answer(onlyFilter(ctl), edgesInto('acme', 10), 33);
    group.more();
    // A newer edge landed first, so the old row 10 (x9) comes back as row 11 of the second page.
    answer(onlyFilter(ctl), edgesInto('acme', 10, 9), 34);
    const ids = group.relations().map(r => r.edge._id);
    expect(ids, 'a row listed twice').toEqual([...new Set(ids)]);
    expect(ids.length).toBe(19);
    group.more();
    expect(onlyFilter(ctl).request.body.skip, 'the next page starts after the rows the server sent, not after the rows kept').toBe(20);
    expect(group.notShown()).toBe(14);
  });

  it('a page that is entirely rows already listed still moves the paging on, so "more" never asks the same page again', () => {
    const { http, ctl } = setUp();
    const group = new RelationGroup(http, 'in');
    group.load('work', 'acme', 'entity');
    answer(onlyFilter(ctl), edgesInto('acme', 10), 25);
    group.more();
    answer(onlyFilter(ctl), edgesInto('acme', 10), 25);
    group.more();
    expect(onlyFilter(ctl).request.body.skip).toBe(20);
  });

  it('a failed "more" keeps the rows already read and says the next page failed, and "more" tries again', () => {
    const { http, ctl } = setUp();
    const group = new RelationGroup(http, 'in');
    group.load('work', 'acme', 'entity');
    answer(onlyFilter(ctl), edgesInto('acme', 10), 33);
    group.more();
    onlyFilter(ctl).flush({ ok: false, error: 'busy' }, { status: 500, statusText: 'Server Error' });
    expect(group.relations().length, 'the rows already read were dropped').toBe(10);
    expect(group.failed(), 'a failed later page is not a failed group').toBe(false);
    expect(group.moreFailed()).toBe(true);
    expect(group.notShown()).toBe(23);
    group.more();
    expect(group.moreFailed(), 'the failure stays on while the retry runs').toBe(false);
    expect(onlyFilter(ctl).request.body.skip).toBe(10);
  });

  it('a refused read says it failed and shows no rows, rather than an empty group', () => {
    const { http, ctl } = setUp();
    const group = new RelationGroup(http, 'out');
    group.total.set(999999);
    group.load('work', 'e1', 'entity');
    onlyFilter(ctl).flush({ ok: false, error: 'nope' }, { status: 403, statusText: 'Forbidden' });
    expect(group.failed()).toBe(true);
    expect(group.total()).toBeNull();
    expect(group.relations()).toEqual([]);
  });
});
