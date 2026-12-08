/**
 * The RDF card's link to a declaration puts the keyboard on the type it opened (lens delta A1, bundle-276).
 *
 * The link is a button inside the Settings tab. Opening the type switches to the Schema tab, which builds the tab body again, so the button that
 * was clicked is destroyed and the focus falls to the page: a keyboard user starts over from the top of the dialog. The tab answers the
 * `typeFocus` signal once, as it answers `storedCheckFocus`, and lowers it, so a later visit to the tab does not take the focus again.
 */
import { describe, it, expect, afterEach } from 'vitest';
import type { Space } from '../../core/api.types';
import { $, mountSchemaTab, type SchemaTabHarness } from '../../testing/schema-tab-harness';

const SPACE = {
  id: 'work', label: 'Work', maxGiB: 10, networks: [],
  meta: { version: 1, typeSchemas: { entity: { person: {}, place: {} }, fact: {}, edge: {}, chrono: {} } },
} as unknown as Space;
const RIGHTS = {
  floor: { knowledge: 'none', files: 'none', schema: 'none', dataQuality: 'none' },
  perSpace: { work: { knowledge: 'admin', files: 'admin', schema: 'admin', dataQuality: 'admin' } },
};

const mount = (): Promise<SchemaTabHarness> => mountSchemaTab({ space: SPACE, rights: RIGHTS });
const nameOfHead = (h: SchemaTabHarness): HTMLElement | null => $(h.el, '.sch-detail-head .nm-text');

afterEach(() => { document.body.innerHTML = ''; });

describe('opening a type from the RDF card focuses that type\'s heading on the Schema tab (A1)', () => {
  it('lands on the selected type\'s name, once, and leaves nothing raised', async () => {
    const h = await mount();
    h.state.settingsTab.set('settings');
    await h.settle();
    h.state.showType('entity', 'place');
    await h.settle(() => nameOfHead(h) !== null);
    await h.settle();
    const name = nameOfHead(h);
    expect(name?.textContent?.trim(), 'the pane did not open on the type').toBe('place');
    expect(document.activeElement, 'the focus did not land on the selected type\'s heading').toBe(name);
    expect(h.state.typeFocus(), 'the signal stays raised, so the next visit would take the focus again').toBe(0);
  });

  it('a later visit to the tab leaves the focus where the user put it', async () => {
    const h = await mount();
    h.state.settingsTab.set('settings');
    await h.settle();
    h.state.showType('entity', 'person');
    await h.settle(() => nameOfHead(h) !== null);
    await h.settle();
    expect(document.activeElement, 'the first visit did not take the focus').toBe(nameOfHead(h));
    h.state.settingsTab.set('settings');
    await h.settle();
    h.state.settingsTab.set('schema');
    await h.settle(() => nameOfHead(h) !== null);
    await h.settle();
    expect(document.activeElement).not.toBe(nameOfHead(h));
  });
});
