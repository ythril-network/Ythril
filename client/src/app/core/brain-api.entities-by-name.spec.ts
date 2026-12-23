/**
 * The A-Z search of the entity pickers finds an entity by a part of its name (`Q-1066`).
 *
 * `searchEntitiesByName` asked for the name that EQUALS what was typed so far, so nothing was listed until the last
 * letter was in, and another case found nothing at all. The answers below come from a stand-in that runs the filter it
 * is sent over seeded names, so the specs hold for any filter that finds the right rows, not for one spelling of it.
 */
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { MAX_PATTERN_LENGTH, hasReDoSRisk } from '@ythril-network/schema';
import { BrainApi } from './brain-api.service';

describe('BrainApi.searchEntitiesByName finds an entity by a part of its name (Q-1066)', () => {
  let api: BrainApi;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [BrainApi, provideHttpClient(), provideHttpClientTesting()] });
    api = TestBed.inject(BrainApi);
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify());

  /** What the search lists for `words`, over an instance holding `names`. */
  function found(words: string, names: string[]): string[] {
    let got: string[] = [];
    api.searchEntitiesByName('work', words).subscribe(r => { got = r.entities.map(e => e.name); });
    for (const r of http.match(req => req.url === '/api/filter')) {
      const { space, collection, filter, limit, sort, dir } = r.request.body;
      expect([space, collection]).toEqual(['work', 'entities']);
      const name = filter.name as string | { $regex: string; $options?: string };
      let holds = (n: string): boolean => n === name;
      if (typeof name !== 'string') {
        expect(limit, 'a pattern can match a whole space, so the answer is bounded').toBeLessThanOrEqual(50);
        // What the server refuses (brain/filter-sanitizer.ts): a pattern it would answer 400 to fails here.
        expect(name.$regex.length).toBeLessThanOrEqual(MAX_PATTERN_LENGTH);
        expect(hasReDoSRisk(name.$regex), `the server refuses ${name.$regex}`).toBe(false);
        const pattern = new RegExp(name.$regex, name.$options);
        holds = n => pattern.test(n);
      }
      const rows = names.map((n, i) => ({ _id: `e${i}`, name: n })).filter(e => holds(e.name));
      if (sort === 'name') rows.sort((a, b) => (a.name < b.name ? -1 : 1) * (dir === 'asc' ? 1 : -1));
      r.flush({ ok: true, data: { results: rows.slice(0, limit), total: rows.length } });
    }
    return got;
  }

  const SEEDED = ['Beta Gadget', 'Alpha Gadget'];

  it('every prefix of a name lists that name', () => {
    const name = 'Alpha Gadget';
    for (let n = 1; n <= name.length; n++) {
      expect(found(name.slice(0, n), SEEDED), `typed "${name.slice(0, n)}"`).toContain(name);
    }
  });

  it('upper and lower case are the same letters', () => {
    expect(found('aLPHA', SEEDED)).toEqual(['Alpha Gadget']);
  });

  it('a word inside the name finds it, and an entity that matches is listed once', () => {
    expect(found('gadget', SEEDED)).toEqual(['Alpha Gadget', 'Beta Gadget']);
    expect(found('alpha', SEEDED)).toEqual(['Alpha Gadget']);
  });

  it('names that start with the words come before names that only hold them', () => {
    expect(found('gad', ['A gadget', 'Gadget Z'])).toEqual(['Gadget Z', 'A gadget']);
  });

  it('a name that starts with the words is not crowded out by many that only hold them', () => {
    const crowd = Array.from({ length: 200 }, (_, i) => `A${String(i).padStart(3, '0')} zed`);
    expect(found('zed', [...crowd, 'Zed'])[0]).toBe('Zed');
  });

  it('a name typed whole comes first, however many longer names start with it', () => {
    // The server sorts capitals before small letters, so every "Ada …" stands before "ada".
    const crowd = Array.from({ length: 60 }, (_, i) => `Ada ${String(i).padStart(2, '0')}`);
    expect(found('ada', [...crowd, 'ada'])[0]).toBe('ada');
    expect(found('ADA', [...crowd, 'ada'])[0]).toBe('ada');
  });

  it('signs that mean something in a pattern are read as the letters they are', () => {
    const names = ['C++ (draft)', 'Cxx draft', 'a.b', 'aXb', '(a+)+'];
    expect(found('C++ (', names)).toEqual(['C++ (draft)']);
    expect(found('a.b', names)).toEqual(['a.b']);
    expect(found('(a+)+', names)).toEqual(['(a+)+']);
  });

  it('spaces around the words do not hide a match', () => {
    expect(found(' Alpha ', SEEDED)).toEqual(['Alpha Gadget']);
  });

  it('a name longer than the longest pattern the server takes is found by any start of it', () => {
    const long = '+'.repeat(MAX_PATTERN_LENGTH + 100);
    expect(found(long.slice(1), [long, 'Alpha Gadget'])).toEqual([long]);
  });
});
