/**
 * The record panel for the records the cloud now holds beside entities (bundle-443; Q-1090; design revision 2: D-F6).
 *
 * `panelRecordOf` carries the record's kind; a picked fact or chrono entry is read by `getRecordsByIds` from its own collection, a file by
 * `FilesApiService.getFileMeta` (the files collection by path, then its links), and the Data tab shows that kind's fields: a fact its whole
 * statement (the cloud's name is cut at 160 characters), a chrono entry its description, type, status, dates, tags and properties, a file its
 * description, tags and properties. The server is `HttpTestingController` behind the real `BrainApi` and the real files client, so each read is
 * asserted on the wire, and no kind is read as an entity.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import type { TestRequest } from '@angular/common/http/testing';
import { parseGraphCloud, type GraphCloudAnswer } from '../../core/graph-cloud/cloud';
import { EntryPopupComponent } from '../../shared/entry-popup.component';
import { panelRecordOf, type PanelRecord } from './graph-record-panel.component';
import { HUB, el, mount, type Page } from './graph-record-panel.fixture';

type Kind = 'entity' | 'fact' | 'chrono' | 'file';
const asRecord = (kind: Kind, id: string, name: string): PanelRecord => Object.assign({}, HUB, { id, name, type: '', relations: 1, kind }) as PanelRecord;

/** A statement longer than the cloud's 160-character name, so a Data tab that shows the name only is caught. */
const LONG_FACT = `The phase runs once per ticket ${'and every run is recorded with its commit '.repeat(7)}end.`;
const STAMPS = { createdAt: '2026-01-02T03:04:05.000Z', updatedAt: '2026-02-03T04:05:06.000Z' };

type Body = { space: string; collection: string; path?: string; filter?: Record<string, unknown> };
const all = (p: Page): TestRequest[] => p.http.match((r) => r.url === '/api/filter');
const bodyOf = (r: TestRequest): Body => r.request.body as Body;
const flushWith = (r: TestRequest, results: object[]): void => r.flush({ ok: true, data: { results, total: results.length, limit: 100, skip: 0, truncated: false } });
const dataPane = (p: Page): HTMLElement => el(p).querySelectorAll<HTMLElement>('[role="tabpanel"]')[0];
const norm = (n: Element): string => (n.textContent ?? '').replace(/\s+/g, ' ').trim();

/** The kinds answer of one entity and one record of `kind`, in member order. */
function kindsCloud(kind: Exclude<Kind, 'entity'>, id: string, name: string): ReturnType<typeof parseGraphCloud> {
  const kinds = ['entity', 'fact', 'chrono', 'file'];
  const body: GraphCloudAnswer & { kinds: string[]; memberKindRecords: number[] } = {
    space: 'work', revision: 'r', members: ['work'], memberRecords: [2], ids: ['hub', id], names: ['Hub', name], types: ['person', ''], type: [0, 1],
    labels: ['cites'], edges: [0, 1], edgeLabel: [0], edgesLeftOut: 0, kinds, memberKindRecords: kinds.map((k) => (k === 'entity' ? 1 : k === kind ? 1 : 0)),
  };
  return parseGraphCloud(body);
}

afterEach(() => TestBed.resetTestingModule());

describe('panelRecordOf carries the kind', () => {
  it.each(['fact', 'chrono', 'file'] as const)('a picked %s says what kind of record it is, and an entity says entity', (kind) => {
    const cloud = kindsCloud(kind, 'rec-1', 'A record');
    expect((panelRecordOf(cloud, 1) as { kind?: string }).kind, `the ${kind}`).toBe(kind);
    expect((panelRecordOf(cloud, 0) as { kind?: string }).kind, 'the entity').toBe('entity');
  });
});

describe('a picked fact (D-F6)', () => {
  it('is read from the facts collection by its id, and nothing is read as an entity', () => {
    const p = mount(asRecord('fact', 'f1', 'The phase runs once per ticket'));
    const reads = all(p);
    expect(reads.map((r) => bodyOf(r).collection), 'one read, of facts').toEqual(['facts']);
    expect(bodyOf(reads[0])).toMatchObject({ space: 'work', collection: 'facts', filter: { _id: { $in: ['f1'] } } });
  });

  it('shows the whole statement, the description, the tags, the properties and both dates on the Data tab', () => {
    const p = mount(asRecord('fact', 'f1', LONG_FACT.slice(0, 160)));
    const read = all(p)[0];
    expect(bodyOf(read).collection, 'the fact is read from facts').toBe('facts');
    flushWith(read, [{ _id: 'f1', fact: LONG_FACT, description: 'Why it runs once', tags: ['loop'], properties: { source: 'handbook' }, ...STAMPS }]);
    p.f.detectChanges();
    const text = norm(dataPane(p));
    expect(text, 'the whole statement, not the cloud\'s cut name').toContain(LONG_FACT);
    expect(text).toContain('Why it runs once');
    expect(text).toContain('loop');
    expect(text).toContain('source');
    expect(text).toContain('handbook');
    expect(dataPane(p).querySelectorAll('app-instant').length, 'created and updated').toBeGreaterThanOrEqual(2);
  });

  it('Open in Brain opens it in the record editor as a fact once it is read', () => {
    const p = mount(asRecord('fact', 'f1', 'The phase runs once per ticket'));
    flushWith(all(p)[0], [{ _id: 'f1', fact: 'The phase runs once per ticket', ...STAMPS }]);
    p.f.detectChanges();
    (el(p).querySelector('button.rec-open') as HTMLButtonElement).click();
    p.f.detectChanges();
    const popup = p.f.debugElement.query(By.directive(EntryPopupComponent));
    expect(popup, 'the record editor').not.toBeNull();
    expect((popup.componentInstance as EntryPopupComponent).recordType).toBe('fact');
  });
});

describe('a picked chrono entry (D-F6)', () => {
  it('is read from the chrono collection by its id', () => {
    const p = mount(asRecord('chrono', 'c1', 'Quarterly review'));
    const reads = all(p);
    expect(reads.map((r) => bodyOf(r).collection)).toEqual(['chrono']);
    expect(bodyOf(reads[0])).toMatchObject({ space: 'work', filter: { _id: { $in: ['c1'] } } });
  });

  it('shows its description, type, status, dates, tags and properties on the Data tab', () => {
    const p = mount(asRecord('chrono', 'c1', 'Quarterly review'));
    const read = all(p)[0];
    expect(bodyOf(read).collection, 'the entry is read from chrono').toBe('chrono');
    flushWith(read, [{
      _id: 'c1', spaceId: 'work', title: 'Quarterly review', description: 'Roadmap check with the team', type: 'event', startsAt: '2026-11-01T09:00:00.000Z',
      endsAt: '2026-11-01T10:00:00.000Z', status: 'completed', tags: ['planning'], linkEntities: [], linkFacts: [], properties: { room: 'B2' },
      author: { instanceId: 'i', instanceLabel: 'l' }, ...STAMPS,
    }]);
    p.f.detectChanges();
    const text = norm(dataPane(p));
    expect(text).toContain('Roadmap check with the team');
    expect(text, 'its status').toContain('completed');
    expect(text, 'its type').toContain('event');
    expect(text).toContain('planning');
    expect(text).toContain('room');
    expect(text).toContain('B2');
    expect(dataPane(p).querySelectorAll('app-instant').length, 'starts, ends and when it was written').toBeGreaterThanOrEqual(3);
  });
});

describe('a picked file (D-F6)', () => {
  const PATH = 'docs/loop.md';

  /** Answer every read in flight: the file's metadata by its path, then its links (none). */
  function serve(p: Page, meta: object): Body[] {
    const seen: Body[] = [];
    for (let round = 0; round < 5; round++) {
      const pending = all(p);
      if (pending.length === 0) break;
      for (const r of pending) {
        seen.push(bodyOf(r));
        flushWith(r, bodyOf(r).collection === 'files' ? [meta] : []);
      }
      p.f.detectChanges();
    }
    return seen;
  }

  it('is read through the files client by its path, never as an entity', () => {
    const p = mount(asRecord('file', PATH, 'loop.md'));
    const seen = serve(p, { _id: PATH, spaceId: 'work', path: PATH, tags: [], sizeBytes: 10, ...STAMPS });
    expect(seen.map((b) => b.collection)[0], 'the first read is the file\'s metadata').toBe('files');
    expect(seen[0]).toMatchObject({ space: 'work', collection: 'files', path: PATH });
    expect(seen.map((b) => b.collection), 'no entity read').not.toContain('entities');
  });

  it('shows its path, description, tags and properties on the Data tab', () => {
    const p = mount(asRecord('file', PATH, 'loop.md'));
    expect(serve(p, { _id: PATH, spaceId: 'work', path: PATH, description: 'How the loop runs', tags: ['handbook'], properties: { owner: 'ops' }, sizeBytes: 2048, ...STAMPS }).map((b) => b.collection)[0], 'the file is read first').toBe('files');
    const text = norm(dataPane(p));
    expect(text, 'its path').toContain(PATH);
    expect(text).toContain('How the loop runs');
    expect(text).toContain('handbook');
    expect(text).toContain('owner');
    expect(text).toContain('ops');
  });

  // Pre-ship lens sweep, U3: the record editor does not open a file, so a button that stays disabled for good, with no reason, is not drawn.
  it('has no Open in Brain button, since the record editor does not open a file', () => {
    const p = mount(asRecord('file', PATH, 'loop.md'));
    serve(p, { _id: PATH, spaceId: 'work', path: PATH, tags: [], sizeBytes: 10, ...STAMPS });
    expect(el(p).querySelector('button.rec-open'), 'an Open in Brain that can never open').toBeNull();
    expect(el(p).querySelector('button.rec-copy'), 'the rest of the actions stay').not.toBeNull();
  });
});
