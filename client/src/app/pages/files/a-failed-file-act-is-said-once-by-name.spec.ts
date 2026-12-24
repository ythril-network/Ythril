/**
 * A file act that failed is said exactly once, and the message begins with the name of what failed (Q-1158, Q-1159).
 *
 * The message used to end with the page: a rename, delete or new folder refused after the person had moved on failed in silence, and
 * one refused while they were still there said "Failed to delete file." with no name. A failed new try to index a file also wrote its
 * reason into the details form of whatever file was open.
 */
import { describe, it, expect } from 'vitest';
import { throwError, Subject } from 'rxjs';
import { TestBed } from '@angular/core/testing';
import { FilesApi } from '../../core/files-api.service';
import { locale, mountFilesPage, type MountedPage } from '../../testing/files-page-harness';

const LANGS = ['en', 'de', 'pl'] as const;
const errors = (page: MountedPage): string[] => page.toasts.filter(t => t.kind === 'error').map(t => t.message);

async function rename(page: MountedPage, name: string, isDirectory: boolean): Promise<void> {
  page.c.startRename({ name, isDirectory });
  page.c.renameValue = 'taken';
  page.c.confirmRename({ name, isDirectory });
  await page.settle();
}

async function newFolder(page: MountedPage, name: string): Promise<void> {
  page.c.newFolderName.set(name);
  page.c.createFolder();
  await page.settle();
}

/** The three writes of the page, each on something named `reports`, and the request that carries it. */
const ACTS = [
  { act: 'a rename', method: 'PATCH', key: 'files.error.renameFolderFailed', run: (p: MountedPage) => rename(p, 'reports', true) },
  { act: 'a delete', method: 'DELETE', key: 'files.error.deleteFolderFailed', run: (p: MountedPage) => p.clickDelete('reports') },
  { act: 'a new folder', method: 'POST', key: 'files.error.createFolderFailed', run: (p: MountedPage) => newFolder(p, 'reports') },
] as const;

describe('a failed act on a folder', () => {
  it.each(ACTS)('$act is said once, by name, also when the page was left before the answer came', async ({ act, method, key, run }) => {
    const page = await mountFilesPage(act === 'a new folder' ? {} : { '/reports': 'dir' });
    page.server.hold(method, '/reports');
    page.server.forced.push({ method, path: '/reports', status: 500, body: null });
    await run(page);
    expect(errors(page), 'nothing is said before the answer').toEqual([]);

    page.fixture.destroy();
    page.server.release(method, '/reports');

    expect(errors(page)).toEqual([`reports: ${locale('en')[key]}`]);
  });

  it.each(LANGS)('%s: a refused rename says folder over a folder and file over a file', async (lang) => {
    const words = locale(lang);
    expect(words['files.error.renameFolderFailed'], 'the folder has a sentence of its own').toBeTruthy();
    expect(words['files.error.renameFolderFailed']).not.toBe(words['files.error.renameFailed']);
    const page = await mountFilesPage({ '/reports': 'dir', '/a.txt': 1 }, { lang });
    for (const path of ['/reports', '/a.txt']) page.server.forced.push({ method: 'PATCH', path, status: 500, body: null });
    await rename(page, 'reports', true);
    await rename(page, 'a.txt', false);
    expect(errors(page)).toEqual([`reports: ${words['files.error.renameFolderFailed']}`, `a.txt: ${words['files.error.renameFailed']}`]);
  });
});

it('a very long name is cut in the message, so the reason stays readable', async () => {
  const name = `${'n'.repeat(120)}.txt`;
  const page = await mountFilesPage({ [`/${name}`]: 1 });
  page.server.forced.push({ method: 'DELETE', path: `/${name}`, status: 500, body: null });
  await page.clickDelete(name);
  expect(errors(page)).toEqual([`${'n'.repeat(80)}…: ${locale('en')['files.error.deleteFailed']}`]);
});

describe('a failed new try to index a file', () => {
  const REASON = { status: 409, error: { error: 'The file is being indexed.' } };

  it('is said once, by name and with its reason, and leaves the details form of the open file alone', async () => {
    const page = await mountFilesPage({ '/broken.pdf': 1, '/open.txt': 1 });
    TestBed.inject(FilesApi).retryEmbedding = () => throwError(() => REASON);
    page.c.requeueEmbedding({ name: 'broken.pdf', isDirectory: false });
    expect(errors(page)).toEqual([`broken.pdf: ${locale('en')['files.detail.retryFailed']} The file is being indexed.`]);
    expect(page.c.metaStore.error(), 'the form of another file shows no error').toBeFalsy();
  });

  it('is still said when the page was left before the answer came', async () => {
    const page = await mountFilesPage({ '/broken.pdf': 1 });
    const answer = new Subject<never>();
    TestBed.inject(FilesApi).retryEmbedding = () => answer;
    page.c.requeueEmbedding({ name: 'broken.pdf', isDirectory: false });
    page.fixture.destroy();
    answer.error(REASON);
    expect(errors(page)).toEqual([`broken.pdf: ${locale('en')['files.detail.retryFailed']} The file is being indexed.`]);
  });
});
