/**
 * `BrainApi.getEntityTypeStats` asks `GET /api/spaces/:id/entity-types/:type/stats` with the type as one path segment, never sends `.` or `..`,
 * hands every refusal to its caller with its status and headers, and reads the documented answer (bundle-431, Q-1057; design 2, 10.10).
 *
 * The fixtures are typed `TypeStatsAnswer`, so a client type that drifts from the docs' example fails the type check before it fails a case.
 */
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { provideHttpClient, type HttpErrorResponse } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { BrainApi } from './brain-api.service';
import { retryAfterSecondsOf } from './retry-after';
import type { TypeStatsAnswer } from './er-model.types';

/** Copied from docs/integration-guide/04d-brain-ops-api.md, the JSON example of "Entity Type Statistics" (its lines 84-89). */
const DOC_EXAMPLE: TypeStatsAnswer = { spaceId: 'eng-kb', members: [{
  spaceId: 'eng-kb', type: 'Service', count: 412, scanned: 412, fieldsSampled: 412,
  fields: [{ name: 'owner', declared: true, filled: 398 }, { name: 'repo', declared: false, filled: 377 }],
  newest: { id: 'a1f0c2', name: 'billing-api', at: '2026-12-01T09:14:02.000Z' },
  lastChanged: { id: '77b3e9', name: 'search-gateway', at: '2026-12-08T17:40:51.000Z' },
  truncated: null }] };

/** The shapes the docs allow besides: no `declared` (a caller who may not read the schema), a null name, a null date, a capped fill. */
const VARIANT: TypeStatsAnswer = { spaceId: 'eng-kb', members: [{
  spaceId: 'eng-kb', type: 'Service', count: 9000, scanned: 2500, fieldsSampled: 1000,
  fields: [{ name: 'owner', filled: 2400 }],
  newest: { id: 'n1', name: null, at: null },
  lastChanged: null,
  truncated: { fill: { scanned: 2500, of: 9000 } } }] };

const URL_OF = (space: string, encodedType: string): string => `/api/spaces/${space}/entity-types/${encodedType}/stats`;

describe('BrainApi.getEntityTypeStats (Q-1057)', () => {
  let api: BrainApi;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [BrainApi, provideHttpClient(), provideHttpClientTesting()] });
    api = TestBed.inject(BrainApi);
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify());

  it('asks for the type as one URL-encoded path segment: Order/Item #1', () => {
    let got = undefined as TypeStatsAnswer | undefined;
    api.getEntityTypeStats('eng-kb', 'Order/Item #1').subscribe((a) => (got = a));
    const req = http.expectOne((r) => r.url.startsWith('/api/spaces/'));
    expect(req.request.method).toBe('GET');
    expect(req.request.url).toBe(URL_OF('eng-kb', 'Order%2FItem%20%231'));
    req.flush(DOC_EXAMPLE);
    expect(got).toEqual(DOC_EXAMPLE);
  });

  for (const dots of ['.', '..']) {
    it(`never sends "${dots}", which a URL resolves as a path step: the caller gets an error and no request leaves`, () => {
      let failed: unknown = null, answered = false;
      api.getEntityTypeStats('eng-kb', dots).subscribe({ next: () => (answered = true), error: (e: unknown) => (failed = e) });
      http.expectNone(() => true);
      expect(answered).toBe(false);
      expect(failed, `"${dots}" was neither sent nor refused`).not.toBeNull();
    });
  }

  for (const [status, body, headers] of [
    [400, { error: 'type: at most 200 characters' }, {}],
    [403, { error: 'Forbidden' }, {}],
    [503, { error: 'busy', code: 'type_stats_busy', retryable: true }, { 'Retry-After': '7' }],
  ] as const) {
    it(`hands a ${status} to the caller with its status${status === 503 ? ' and its Retry-After' : ''}`, () => {
      let failed = null as HttpErrorResponse | null;
      api.getEntityTypeStats('eng-kb', 'Service').subscribe({ error: (e: HttpErrorResponse) => (failed = e) });
      http.expectOne(URL_OF('eng-kb', 'Service')).flush(body, { status, statusText: 'refused', headers });
      expect(failed, `the ${status} did not reach the caller`).not.toBeNull();
      expect(failed!.status).toBe(status);
      if (status === 503) expect(retryAfterSecondsOf(failed)).toBe(7);
    });
  }

  it('reads the documented example: every member, field and end as sent', () => {
    let got = undefined as TypeStatsAnswer | undefined;
    api.getEntityTypeStats('eng-kb', 'Service').subscribe((a) => (got = a));
    http.expectOne(URL_OF('eng-kb', 'Service')).flush(DOC_EXAMPLE);
    expect(got).toEqual(DOC_EXAMPLE);
    expect(got!.members[0]!.fields.map((f) => [f.name, f.declared, f.filled])).toEqual([['owner', true, 398], ['repo', false, 377]]);
    expect(got!.members[0]!.newest?.at).toBe('2026-12-01T09:14:02.000Z');
  });

  it('reads an answer with no declared flag, a null name, a null date, no last changed and a capped fill', () => {
    let got = undefined as TypeStatsAnswer | undefined;
    api.getEntityTypeStats('eng-kb', 'Service').subscribe((a) => (got = a));
    http.expectOne(URL_OF('eng-kb', 'Service')).flush(VARIANT);
    expect(got).toEqual(VARIANT);
    const m = got!.members[0]!;
    expect('declared' in m.fields[0]!).toBe(false);
    expect(m.newest).toEqual({ id: 'n1', name: null, at: null });
    expect(m.truncated?.fill).toEqual({ scanned: 2500, of: 9000 });
  });
});
