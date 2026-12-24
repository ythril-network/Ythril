/**
 * The Extract tab shows the text of the open file and of no other one (Q-1161).
 *
 * ## What went wrong
 *
 * Opening another file cleared the text and left the request running. Its answer then stood under the name of the second file, and because
 * the store still counted as loading, the second file's own text was not asked for.
 *
 * ## The rule
 *
 * After `clear`, which every opening of a file and nothing else calls, no answer to an earlier request changes what is shown: not a first
 * page, not a further page of passages, not a further part of the Markdown, and no failure of one. The store is then free for the next file.
 */
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { Subject } from 'rxjs';
import type { FileExtract } from '../../core/api.types';
import { FilesApi } from '../../core/files-api.service';
import { FileExtractStore } from './file-extract.store';

/** One answer about `path`: a passage, and Markdown that goes on. */
const extractOf = (path: string, words: string): FileExtract => ({
  path, chunkTotal: 9, limit: 1, skip: 0, images: [],
  chunks: [{ id: words, index: 0, headingText: null, content: words, chunkOffsetMs: null }],
  converted: { path: `_converted/${path}.md`, markdown: words, truncated: true, sizeBytes: 9, markdownSkip: 0, markdownNextSkip: 5 },
} as unknown as FileExtract);

function mount() {
  const asked: { path: string; answer: Subject<FileExtract> }[] = [];
  const getFileExtract = (_space: string, path: string) => {
    const answer = new Subject<FileExtract>();
    asked.push({ path, answer });
    return answer;
  };
  TestBed.configureTestingModule({ providers: [FileExtractStore, { provide: FilesApi, useValue: { getFileExtract } }] });
  const store = TestBed.inject(FileExtractStore);
  const answer = (n: number, words: string): void => { asked[n]!.answer.next(extractOf(asked[n]!.path, words)); asked[n]!.answer.complete(); };
  return { store, asked, answer, words: () => store.extract()?.chunks.map(c => c.content) };
}

/** Each request of the store, left unanswered as the last one asked for. */
const REQUESTS = [
  { request: 'the first page', ask: ({ store }: ReturnType<typeof mount>) => store.load('work', 'a.pdf') },
  { request: 'the next page of passages', ask: ({ store, answer }: ReturnType<typeof mount>) => {
    store.load('work', 'a.pdf'); answer(0, 'of a'); store.more('work', 'a.pdf');
  } },
  { request: 'the next part of the Markdown', ask: ({ store, answer }: ReturnType<typeof mount>) => {
    store.load('work', 'a.pdf'); answer(0, 'of a'); store.moreMarkdown('work', 'a.pdf');
  } },
];

beforeEach(() => TestBed.resetTestingModule());

describe.each(REQUESTS)('$request of a file that was left', ({ ask }) => {
  it('is not shown for the next file, whose own text is', () => {
    const m = mount();
    ask(m);
    const late = m.asked.length - 1;
    m.store.clear();
    expect(m.store.hasNothing(), 'the next file\'s text is asked for only when nothing is on its way').toBe(true);
    m.store.load('work', 'b.pdf');
    m.answer(late, 'late');
    expect(m.words(), 'before the second file is answered').toBeUndefined();
    expect(m.store.loading(), 'the second file is still loading').toBe(true);
    m.answer(m.asked.length - 1, 'of b');
    expect(m.words()).toEqual(['of b']);
    expect(m.store.extract()?.converted?.markdown).toBe('of b');
  });

  it('changes nothing when it comes after the second file\'s own', () => {
    const m = mount();
    ask(m);
    const late = m.asked.length - 1;
    m.store.clear();
    m.store.load('work', 'b.pdf');
    m.answer(m.asked.length - 1, 'of b');
    m.answer(late, 'late');
    expect(m.words()).toEqual(['of b']);
    expect(m.store.extract()?.converted?.markdown).toBe('of b');
  });

  it('says nothing when it fails, and leaves nothing behind when no file follows', () => {
    const m = mount();
    ask(m);
    m.store.clear();
    m.asked.at(-1)!.answer.error({ status: 503 });
    expect(m.store.error()).toBeNull();
    expect(m.store.hasNothing()).toBe(true);
  });
});
