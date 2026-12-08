/**
 * `graph-linked-fetch` — what the side panel lists for a node or an edge (split out by `Q-162`).
 *
 * Pins the per-half fallback (a failing chrono lookup must not take the memories with it) and the edge's
 * asymmetric narrowing, which is preserved as found and characterized on the component as well.
 *
 * The paged reads of the Relations tab (Q-1078) are the other way round: a failed read fails, and a page comes with the number of records linked.
 */
import { describe, it, expect, vi } from 'vitest';
import { firstValueFrom, of, throwError } from 'rxjs';
import type { HttpClient } from '@angular/common/http';
import { linkedToNode, linkedToEdge, narrowToEdge, linkedFactsPage, linkedChronoPage } from './graph-linked-fetch';

const api = (facts: unknown[], chrono: unknown[] | Error) => ({
  listFacts: vi.fn(() => of({ facts, limit: 100, skip: 0 } as any)),
  chronoLinkedTo: vi.fn(() => (chrono instanceof Error ? throwError(() => chrono) : of(chrono as any))),
});

describe('linkedToNode', () => {
  it('asks for the records linked to the entity', async () => {
    const a = api([{ _id: 'm1' }], [{ _id: 'c1' }]);
    const got = await firstValueFrom(linkedToNode(a as any, 's1', 'e1'));
    expect(got).toEqual({ facts: [{ _id: 'm1' }], chrono: [{ _id: 'c1' }] });
    expect(a.listFacts).toHaveBeenCalledWith('s1', 100, 0, { entity: 'e1' });
    expect(a.chronoLinkedTo).toHaveBeenCalledWith('s1', 'e1');
  });

  it('a failing half lists nothing and leaves the other half on screen', async () => {
    const got = await firstValueFrom(linkedToNode(api([{ _id: 'm1' }], new Error('down')) as any, 's1', 'e1'));
    expect(got).toEqual({ facts: [{ _id: 'm1' }], chrono: [] });
  });
});

/** An `http` whose filter door answers the link rows `links` name (`from` ids) and the records `held` hold, as the door answers a read by `_id`. */
function door(links: string[], held: { _id: string }[], fail?: 'links' | 'records') {
  const post = vi.fn((_url: string, b: { collection: string; filter: { _id?: { $in: string[] } } }) => {
    if (b.collection === 'links') return fail === 'links' ? throwError(() => new Error('down')) : of({ ok: true, data: { results: links.map((from) => ({ from, to: 'e1', toKind: 'entity' })), total: links.length } });
    if (fail === 'records') return throwError(() => new Error('down'));
    return of({ ok: true, data: { results: held.filter((r) => b.filter._id?.$in.includes(r._id)) } });
  });
  return { http: { post } as unknown as HttpClient, post };
}

describe('linkedFactsPage and linkedChronoPage', () => {
  const ids = Array.from({ length: 25 }, (_, k) => `r${k}`);
  const held = ids.map((_id) => ({ _id }));

  it('a page is the records its ids name, beside how many records are linked and where the next page starts', async () => {
    const { http, post } = door(ids, held);
    const page = await firstValueFrom(linkedFactsPage(http, 's1', 'e1', 10, 10));
    expect(page.rows.map((r) => r._id)).toEqual(ids.slice(10, 20));
    expect(page).toMatchObject({ sent: 20, total: 25 });
    expect(post).toHaveBeenCalledWith('/api/filter', expect.objectContaining({ space: 's1', collection: 'facts', filter: { _id: { $in: ids.slice(10, 20) } } }));
    const last = await firstValueFrom(linkedChronoPage(http, 's1', 'e1', 20, 10));
    expect(last.rows).toHaveLength(5);
    expect(last).toMatchObject({ sent: 25, total: 25 });
  });

  it('a record linked to nothing is an empty page with a total of 0, and reads no records', async () => {
    const { http, post } = door([], []);
    expect(await firstValueFrom(linkedFactsPage(http, 's1', 'e1', 0, 10))).toEqual({ rows: [], sent: 0, total: 0 });
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('a failed link read or record read fails the observable, never an empty page', async () => {
    await expect(firstValueFrom(linkedFactsPage(door(ids, held, 'links').http, 's1', 'e1', 0, 10))).rejects.toThrow('down');
    await expect(firstValueFrom(linkedChronoPage(door(ids, held, 'records').http, 's1', 'e1', 0, 10))).rejects.toThrow('down');
  });
});

describe('narrowToEdge', () => {
  it('keeps a memory that references `to`, but chrono only when it references both ends', () => {
    const got = narrowToEdge({
      facts: [
        { _id: 'both', linkEntities: ['a', 'b'] },
        { _id: 'to-only', linkEntities: ['b'] },
        { _id: 'from-only', linkEntities: ['a'] },
        { _id: 'none' },
      ] as any,
      chrono: [
        { _id: 'c-both', linkEntities: ['a', 'b'] },
        { _id: 'c-to-only', linkEntities: ['b'] },
      ] as any,
    }, 'a', 'b');
    expect(got.facts.map(f => f._id)).toEqual(['both', 'to-only']);
    expect(got.chrono.map(c => c._id)).toEqual(['c-both']);
  });

  it('linkedToEdge fetches for the `from` end and narrows', async () => {
    const a = api([{ _id: 'm', linkEntities: ['a', 'b'] }], [{ _id: 'c', linkEntities: ['b'] }]);
    const got = await firstValueFrom(linkedToEdge(a as any, 's1', 'a', 'b'));
    expect(a.listFacts).toHaveBeenCalledWith('s1', 100, 0, { entity: 'a' });
    expect(got).toEqual({ facts: [{ _id: 'm', linkEntities: ['a', 'b'] }], chrono: [] });
  });
});
