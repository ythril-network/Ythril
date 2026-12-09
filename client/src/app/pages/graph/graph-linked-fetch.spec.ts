/**
 * `graph-linked-fetch` — the paged reads of the record panel's Relations tab (Q-1078): a failed read fails, and a page comes with the number
 * of records linked.
 */
import { describe, it, expect, vi } from 'vitest';
import { firstValueFrom, of, throwError } from 'rxjs';
import type { HttpClient } from '@angular/common/http';
import { linkedFactsPage, linkedChronoPage } from './graph-linked-fetch';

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
    expect(await firstValueFrom(linkedFactsPage(http, 's1', 'e1', 0, 10))).toEqual({ rows: [], sent: 0, total: 0, ids: [] });
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('a failed link read or record read fails the observable, never an empty page', async () => {
    await expect(firstValueFrom(linkedFactsPage(door(ids, held, 'links').http, 's1', 'e1', 0, 10))).rejects.toThrow('down');
    await expect(firstValueFrom(linkedChronoPage(door(ids, held, 'records').http, 's1', 'e1', 0, 10))).rejects.toThrow('down');
  });
});

describe('the id list of a picked record is read once (fix round 4, item 7)', () => {
  const ids = Array.from({ length: 25 }, (_, k) => `r${k}`);
  const held = ids.map((_id) => ({ _id }));

  it('a page that is given the ids a first page answered reads no link rows again, and answers the same ids', async () => {
    const { http, post } = door(ids, held);
    const reads = (collection: string): number => post.mock.calls.filter(([, b]) => (b as { collection: string }).collection === collection).length;
    const first = await firstValueFrom(linkedFactsPage(http, 's1', 'e1', 0, 10));
    expect(reads('links')).toBe(1);
    const next = await firstValueFrom(linkedFactsPage(http, 's1', 'e1', 10, 10, first.ids));
    expect(reads('links'), 'the second page took the first page\'s id list').toBe(1);
    expect(next.rows.map((r) => r._id)).toEqual(ids.slice(10, 20));
    expect(next).toMatchObject({ sent: 20, total: 25, ids });
    const last = await firstValueFrom(linkedChronoPage(http, 's1', 'e1', 20, 10, next.ids));
    expect(reads('links')).toBe(1);
    expect(last.rows).toHaveLength(5);
  });
});
