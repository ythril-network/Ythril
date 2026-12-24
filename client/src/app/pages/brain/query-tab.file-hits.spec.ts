/**
 * What a file looks like in the search results (`Q-1213`).
 *
 * A search over files answers with passages and, for a document that matched by its name or description, with the file's own
 * record. That record has no passage text, and the panel drew it as a block of raw JSON among the passages and counted it as
 * one. The same happened to every passage once the person had left the passage text out of the answer.
 */
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach } from 'vitest';
import { of } from 'rxjs';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { BrainApi } from '../../core/brain-api.service';
import { BrainStore } from './brain-store.service';
import { QueryTabComponent } from './query-tab.component';

const TEXTS = {
  'brain.query.fileItself': 'THE FILE ITSELF',
  'brain.query.passageNumber': 'PASSAGE NO {{number}}',
  'brain.query.passages.one': '{{count}} passage',
  'brain.query.passages.other': '{{count}} passages',
  'brain.query.groupedPassages.one': 'from {{count}} matching passage',
  'brain.query.groupedPassages.other': 'from {{count}} matching passages',
};

const fileHit = (record: Record<string, unknown>) => ({ type: 'file', score: 0.9, spaceId: 'work', record });
const PARENT = { path: 'papers/study.pdf', description: 'A study of the shore' };
const passage = (n: number, fields: Record<string, unknown> = {}) =>
  fileHit({ _id: `c${n}`, path: PARENT.path, parentFileId: 'papers/study.pdf', parentFile: PARENT, chunkIndex: n, ...fields });
const itself = fileHit({ _id: 'papers/study.pdf', ...PARENT, sizeBytes: 12 });

function search(results: unknown[], projection = '') {
  TestBed.configureTestingModule({
    imports: [QueryTabComponent, getTranslocoModule({ translation: { en: TEXTS } })],
    providers: [BrainStore, { provide: BrainApi, useValue: { recallBrain: () => of({ results, count: results.length }) } }],
  });
  const fixture = TestBed.createComponent(QueryTabComponent);
  fixture.componentRef.setInput('spaceId', 'work');
  fixture.detectChanges();
  const c = fixture.componentInstance;
  c.recallForm.query = 'shore';
  c.recallForm.projection = projection;
  c.runRecall();
  fixture.detectChanges();
  const el = fixture.nativeElement as HTMLElement;
  return {
    c, fixture, el,
    text: () => (el.querySelector('.query-answer-body') as HTMLElement).textContent ?? '',
    trees: () => el.querySelectorAll('.query-answer-body app-json-tree').length,
  };
}

describe('a file in the search results (Q-1213)', () => {
  beforeEach(() => TestBed.resetTestingModule());

  it('says that the file itself matched, beside the text of its passage, and draws no JSON', () => {
    const { text, trees } = search([passage(0, { content: 'The shore moved.' }), itself]);
    expect(text()).toContain('The shore moved.');
    expect(text()).toContain('THE FILE ITSELF');
    expect(trees(), 'no record is drawn as JSON').toBe(0);
  });

  it('counts passages only, in the badge and in the header', () => {
    const { el, text } = search([passage(0, { content: 'one' }), passage(1, { content: 'two' }), itself]);
    expect(text()).toContain('2 passages');
    expect(el.textContent).toContain('from 2 matching passages');
    expect(el.textContent).not.toContain('3 passages');
    expect(el.textContent).not.toContain('from 3 matching');
  });

  it('shows a file found alone with its name and description, and draws no JSON', () => {
    const { text, trees } = search([itself]);
    expect(text()).toContain('papers/study.pdf');
    expect(text()).toContain('A study of the shore');
    expect(text()).toContain('THE FILE ITSELF');
    expect(trees()).toBe(0);
  });

  it('keeps the text that matched on the file itself when the person asked for diagnostics', () => {
    const { text, trees } = search([fileHit({ _id: 'a.pdf', path: 'a.pdf', matchedText: 'a.pdf yearly report' })]);
    expect(text()).toContain('THE FILE ITSELF');
    expect(text()).toContain('a.pdf yearly report');
    expect(trees()).toBe(0);
  });

  it('names a passage by its heading, else by its number, when the answer left its text out', () => {
    const { text, trees } = search([passage(0, { headingText: 'Method' }), passage(4)]);
    expect(text()).toContain('Method');
    expect(text(), 'a passage with a heading needs no number').not.toContain('PASSAGE NO 1');
    expect(text(), 'counted from 1, as a reader counts').toContain('PASSAGE NO 5');
    expect(text(), 'a passage is not the file').not.toContain('THE FILE ITSELF');
    expect(trees()).toBe(0);
  });

  it('shows a picture taken out of a document by its description, else by its path', () => {
    const picture = (id: string, more: Record<string, unknown>) =>
      fileHit({ _id: id, path: id, parentFileId: 'papers/study.pdf', parentFile: PARENT, ...more });
    const { text, trees } = search([picture('p/1.png', { description: 'A map of the bay' }), picture('p/2.png', {})]);
    expect(text()).toContain('A map of the bay');
    expect(text()).toContain('p/2.png');
    expect(trees()).toBe(0);
  });

  it('still shows the record when the person chose its fields: what is missing then says nothing about the hit', () => {
    const { text, trees } = search([fileHit({ _id: 'c1', sizeBytes: 12 })], '{"sizeBytes": 1}');
    expect(trees()).toBe(1);
    expect(text()).not.toContain('THE FILE ITSELF');
  });

  it('keeps the whole answer in the JSON view', () => {
    const { c, fixture, trees } = search([passage(0, { content: 'one' }), itself]);
    c.answerView.set('json');
    fixture.detectChanges();
    expect(trees()).toBe(1);
    expect((c.recallRaw() as { results: unknown[] }).results).toHaveLength(2);
  });
});
