/**
 * Q-942, the "RDF names" card of the space's Settings tab as layout D draws it: off (the switch, the base and vocabulary with what they
 * mean, the persistent-address advice), on (the held base, the vocabulary, "Change base…"), shared (one list: held, offered by a network
 * naming its members, a vote with each network's tally; the conflict said once; "Propose base change…" disabled while a vote runs, saying
 * why), the accept as an administrator (a confirmed PATCH carrying `rebase: true`, alone) and its refusal as a non-administrator, a door's
 * refusal worded from the dictionary and never in the server's English, and keyboard reach.
 */
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, vi } from 'vitest';
import { provideRouter, Router } from '@angular/router';
import { NEVER, of, throwError, type Observable } from 'rxjs';
import { SpacesStore } from './spaces-store.service';
import { AdminApi } from '../../core/admin-api.service';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { SpaceRdfCardComponent } from './space-rdf-card.component';
import { SpaceSettingsState, emptyTypeSchemaState } from './space-settings-state.service';
import { BrainApi } from '../../core/brain-api.service';
import { CompanionRulesService } from '../../core/companion-rules.service';
import { SpacesApi } from '../../core/spaces-api.service';
import { NetworksApi } from '../../core/networks-api.service';
import { AuthApi } from '../../core/auth-api.service';
import { ConfirmDialogService } from '../../core/confirm-dialog.service';
import type { Space } from '../../core/api.types';
import type { VoteRound } from '../../core/vote-round-view';

const en = JSON.parse(readFileSync(join(process.cwd(), 'public', 'assets', 'i18n', 'en.json'), 'utf8')) as Record<string, string>;
const BASE = 'https://w3id.org/acme/platform/';
const KIEL = 'https://data.kiel-node.example/ld/platform/';
const NEW = 'https://w3id.org/acme/knowledge/';

const SHARED_NETS = [
  { id: 'acme', label: 'Acme partners', type: 'club', spaces: ['platform'], members: [{ instanceId: 'i-kiel', label: 'kiel-node', url: 'https://kiel' }, { instanceId: 'i-b', label: 'berlin-lab', url: 'https://b' }],
    rdfBaseConflicts: { platform: { held: { base: BASE, epoch: 0 }, offered: [{ networkId: 'acme', memberId: 'i-kiel', base: KIEL, vocab: `${KIEL}vocab/`, epoch: 0 }] } } },
  { id: 'berlin', label: 'Berlin lab', type: 'club', spaces: ['platform'], members: [{ instanceId: 'i-b', label: 'berlin-lab', url: 'https://b' }] },
];
const vote = (networkId: string, yes: number): VoteRound => ({
  id: `r-${networkId}`, networkId, type: 'space_rebase', subject: 'platform', openedAt: '2026-11-25T18:00:00Z', deadline: '2026-12-02T18:00:00Z',
  status: 'open', votes: Array.from({ length: yes }, (_, i) => ({ instanceId: `v${i}`, vote: 'yes' as const })), localSpaceId: 'platform',
  rebase: { base: NEW, vocab: `${NEW}vocab/`, epoch: 1 },
});

interface Opts { space?: Partial<Space>; networks?: unknown[]; networksFail?: boolean; rounds?: Record<string, VoteRound[]>; admin?: boolean; confirm?: boolean; update?: () => unknown; publicUrl?: string; er?: (id: string) => unknown; erRead?: () => Observable<unknown> }

async function setup(o: Opts = {}) {
  const updateSpace = vi.fn(o.update ?? (() => of({ space: { id: 'platform', label: 'Platform', meta: { rdf: { enabled: true, base: KIEL, baseEpoch: 0 } } } })));
  const confirm = vi.fn().mockResolvedValue(o.confirm ?? true);
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [SpaceRdfCardComponent, getTranslocoModule({ translation: { en } })],
    providers: [
      provideRouter([]),
      SpaceSettingsState, SpacesStore,
      { provide: SpacesApi, useValue: { updateSpace, getSpaceStats: () => of({ spaceId: 'platform' }) } },
      { provide: NetworksApi, useValue: { listNetworks: () => (o.networksFail ? throwError(() => ({ status: 403 })) : of({ networks: o.networks ?? [] })), listVotes: (id: string) => of({ rounds: o.rounds?.[id] ?? [] }) } },
      { provide: AdminApi, useValue: { getAbout: () => of({ ...(o.publicUrl ? { publicUrl: o.publicUrl } : {}) }) } },
      // What the space holds, as the meta answer's `actualSchema` says it: the switch-off warning's edge counts before the save.
      { provide: BrainApi, useValue: { getErModel: (id: string) => o.erRead?.() ?? of(o.er?.(id) ?? { spaceId: 'platform', entityTypes: [], relationships: [
        { from: 'Cat', to: 'Cat', label: 'sameAs', count: 9 }, { from: 'Dog', to: 'Dog', label: 'sameAs', count: 5 },
        { from: 'Cat', to: 'Dog', label: 'differentFrom', count: 3 }, { from: 'Cat', to: 'Dog', label: 'knows', count: 40 },
      ] }) } },
      { provide: AuthApi, useValue: { verifyToken: () => of({ id: 't', name: 't', rights: { instanceAdmin: o.admin ?? true, createSpaces: false, floor: null, perSpace: {} } }) } },
      { provide: ConfirmDialogService, useValue: { confirm } },
    ],
  });
  // The fixed labels come from the lazily loaded rules module; a zoneless whenStable does not wait for that import, so it is loaded here.
  await TestBed.inject(CompanionRulesService).loadClosure();
  const state = TestBed.inject(SpaceSettingsState);
  state.openSettings({ id: 'platform', label: 'Platform', ...o.space } as Space);
  const fixture = TestBed.createComponent(SpaceRdfCardComponent);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  const el = fixture.nativeElement as HTMLElement;
  const q = (id: string) => el.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
  return { fixture, state, el, q, updateSpace, confirm };
}

const ON = { meta: { rdf: { enabled: true, base: BASE, baseEpoch: 0 } } };

describe('RDF names card, off', () => {
  it('shows the switch with what it does, the pill Off, and no base field until switched on', async () => {
    const { q, el } = await setup();
    expect(q('rdf-pill')?.textContent).toContain(en['rdf.card.pill.off']);
    expect(el.textContent).toContain(en['rdf.card.switch']);
    expect(el.textContent).toContain(en['rdf.card.switchHint']);
    expect(q('rdf-base')).toBeNull();
  });

  it('switched on, it shows the base and the vocabulary with what each means and the advice to use a persistent address', async () => {
    const { fixture, q, state } = await setup({ publicUrl: 'https://ld.acme.example/' });
    (q('rdf-switch') as HTMLInputElement).click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(state.rdfForm.enabled).toBe(true);
    expect(q('rdf-base')).not.toBeNull();
    expect(q('rdf-vocab')).not.toBeNull();
    expect(q('rdf-persistent')?.textContent).toContain('w3id.org');
    expect(q('rdf-persistent')?.textContent).toContain('https://ld.acme.example/ld/platform/');
    // The save sends the switch and the typed base (the dialog's own Save).
    state.rdfForm.base = BASE;
    expect(state.buildMeta().rdf).toEqual({ enabled: true, base: BASE });
  });
});

describe('RDF names card after a refused switch-off (drive DR1)', () => {
  it('reads the stored state again: the switch checked and the pill On, not the refused draft', async () => {
    const { fixture, q, state } = await setup({ space: ON });
    const sw = q('rdf-switch') as HTMLInputElement;
    sw.checked = false;
    sw.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    await fixture.whenStable();
    expect(q('rdf-pill')?.textContent).toContain(en['rdf.card.pill.off']);
    state.rdfForm = { enabled: true, base: BASE, vocab: '' };
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(q('rdf-pill')?.textContent).toContain(en['rdf.card.pill.on']);
    expect((q('rdf-switch') as HTMLInputElement).checked).toBe(true);
  });
});

describe('RDF names card, on (a space in no network)', () => {
  it('shows the held base with what it means, the derived vocabulary, the pill On and "Change base…" with its consequence', async () => {
    const { q, el } = await setup({ space: ON });
    expect(q('rdf-pill')?.textContent).toContain(en['rdf.card.pill.on']);
    expect(q('rdf-row-held')?.textContent).toContain(BASE);
    expect(q('rdf-row-held')?.textContent).toContain(en['rdf.card.row.heldWhat']);
    expect(q('rdf-vocab-derived')?.textContent).toContain(`${BASE}vocab/`);
    expect(q('rdf-change')?.textContent).toContain(en['rdf.card.change']);
    expect((q('rdf-change') as HTMLButtonElement).disabled).toBe(false);
    expect(q('rdf-change-reason')?.textContent).toContain(en['rdf.card.changeWhat']);
    expect(el.textContent).toContain(en['rdf.card.switchOffKeeps']);
    expect(q('rdf-base')).toBeNull();
  });

  it('a base change is confirmed and sent alone with rebase: true', async () => {
    const { fixture, q, updateSpace, confirm } = await setup({ space: ON });
    (q('rdf-change') as HTMLButtonElement).click();
    fixture.detectChanges();
    const input = q('rdf-new-base') as HTMLInputElement;
    input.value = NEW;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    (q('rdf-change-go') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(confirm).toHaveBeenCalled();
    expect(updateSpace).toHaveBeenCalledWith('platform', { meta: { rdf: { enabled: true, base: NEW, rebase: true } } });
  });
});

describe('RDF names card, shared with a vote and an offer', () => {
  const shared = { space: ON, networks: SHARED_NETS, rounds: { acme: [vote('acme', 2)], berlin: [vote('berlin', 1)] } };

  it('draws one list, held first, the offered row marked with its network and member, the vote row with each network\'s tally', async () => {
    const { q, el } = await setup(shared);
    expect(q('rdf-pill')?.textContent).toContain(en['rdf.card.pill.conflict']);
    const rows = [...el.querySelectorAll('[role="listitem"]')].map(r => r.getAttribute('data-testid'));
    expect(rows).toEqual(['rdf-row-held', 'rdf-row-offered', 'rdf-row-vote']);
    expect(q('rdf-row-offered')?.className).toContain('needs');
    expect(q('rdf-row-offered')?.textContent).toContain(KIEL);
    expect(q('rdf-row-offered')?.textContent).toContain('kiel-node in Acme partners');
    expect(q('rdf-row-vote')?.textContent).toContain(NEW);
    expect(q('rdf-row-vote')?.textContent).toContain('2 of 3 yes');
    expect(q('rdf-row-vote')?.textContent).toContain('1 of 2 yes');
    expect(q('rdf-vote-link')?.getAttribute('href')).toBe('/settings/networks');
  });

  it('says what a conflict blocks once, and disables "Propose base change…" while a vote runs, saying why', async () => {
    const { q, el } = await setup(shared);
    expect(el.textContent!.split(en['rdf.card.conflictBlocks']).length - 1).toBe(1);
    const propose = q('rdf-change') as HTMLButtonElement;
    expect(propose.textContent).toContain(en['rdf.card.propose']);
    expect(propose.disabled).toBe(true);
    expect(propose.getAttribute('aria-describedby')).toBe('rdf-change-r');
    expect(el.querySelector('#rdf-change-r')?.textContent).toContain(en['rdf.card.oneAtATime']);
  });

  it('an administrator accepts the offered base: confirmed, then sent alone with its vocabulary and rebase: true', async () => {
    const { fixture, q, updateSpace, confirm } = await setup(shared);
    const accept = q('rdf-accept') as HTMLButtonElement;
    expect(accept.disabled).toBe(false);
    expect(accept.getAttribute('aria-label')).toContain('kiel-node');
    accept.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(confirm).toHaveBeenCalled();
    expect(updateSpace).toHaveBeenCalledWith('platform', { meta: { rdf: { enabled: true, base: KIEL, vocab: `${KIEL}vocab/`, rebase: true } } });
    expect(q('rdf-notice')?.textContent).toContain(en['rdf.card.accepted']);
  });

  it('a non-administrator cannot accept: the button is disabled and points at why', async () => {
    const { q } = await setup({ ...shared, admin: false });
    const accept = q('rdf-accept') as HTMLButtonElement;
    expect(accept.disabled).toBe(true);
    expect(accept.getAttribute('aria-describedby')).toBe('rdf-admin-r');
    expect(q('rdf-admin-only')?.textContent).toContain(en['rdf.card.adminOnly']);
  });

  it('a refused accept is worded from the dictionary, never in the server\'s English', async () => {
    const english = 'A space_rebase round for this space is held (base https://x/, deadline ...)';
    const { fixture, q } = await setup({ ...shared, update: () => throwError(() => ({ status: 409, error: { error: english, code: 'rdf_rebase_pending' } })) });
    (q('rdf-accept') as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(q('rdf-refusal')?.textContent).toContain(en['rdf.refusal.rdf_rebase_pending']);
    expect(q('rdf-refusal')?.textContent).not.toContain(english);
  });

  it('an uncoded 403 is worded too', async () => {
    const { fixture, q } = await setup({ ...shared, update: () => throwError(() => ({ status: 403, error: { error: 'Forbidden: schema admin needed' } })) });
    (q('rdf-accept') as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(q('rdf-refusal')?.textContent).toContain(en['rdf.refusal.forbidden']);
  });
});

describe('RDF names card, when the networks cannot be read (L2.1, L3.1)', () => {
  const VOTE_ANSWER = { status: 'vote_pending', rounds: [{ networkId: 'acme', networkLabel: 'Acme partners', roundId: 'r1' }], message: 'pending' };

  async function change(o: Opts) {
    const r = await setup({ space: ON, ...o });
    (r.q('rdf-change') as HTMLButtonElement).click();
    r.fixture.detectChanges();
    const input = r.q('rdf-new-base') as HTMLInputElement;
    input.value = NEW;
    input.dispatchEvent(new Event('input'));
    r.fixture.detectChanges();
    (r.q('rdf-change-go') as HTMLButtonElement).click();
    await r.fixture.whenStable();
    r.fixture.detectChanges();
    return r;
  }

  it('says the networks could not be read, instead of drawing a space in no network', async () => {
    const { q, el } = await setup({ space: ON, networksFail: true });
    expect(q('rdf-networks-unread')?.textContent).toContain(en['rdf.card.networksUnread']);
    expect(el.textContent).toContain(en['rdf.card.changeWhatUnknown']);
  });

  it('draws no such line when the networks were read', async () => {
    const { q } = await setup({ space: ON });
    expect(q('rdf-networks-unread')).toBeNull();
  });

  it('words the confirm of a base change neutrally: it does not say "at once" for a change the server may turn into a vote', async () => {
    const { confirm } = await change({ networksFail: true, update: () => of(VOTE_ANSWER) });
    const asked = confirm.mock.calls[0]![0] as { message: string };
    expect(asked.message).toBe(en['rdf.card.changeConfirmUnknown'].replace('{{base}}', NEW));
    expect(asked.message).not.toBe(en['rdf.card.changeConfirm'].replace('{{base}}', NEW));
  });

  it('takes the notice from the server\'s answer: a 202 vote_pending says the vote is open, whatever the card believed', async () => {
    const { q } = await change({ networksFail: true, update: () => of(VOTE_ANSWER) });
    expect(q('rdf-notice')?.textContent).toContain(en['rdf.card.voteOpened']);
    expect(q('rdf-notice')?.textContent).not.toContain(en['rdf.card.changed']);
  });

  it('a change the server applied says so, even on a space the card drew as shared', async () => {
    const { q } = await change({ networks: [{ ...SHARED_NETS[1], rdfBaseConflicts: undefined }], update: () => of({ space: { id: 'platform', label: 'Platform', meta: { rdf: { enabled: true, base: NEW, baseEpoch: 1 } } } }) });
    expect(q('rdf-notice')?.textContent).toContain(en['rdf.card.changed']);
  });
});

describe('RDF names card, the default base the server will store (D2)', () => {
  async function switchedOn(o: Opts) {
    const r = await setup(o);
    (r.q('rdf-switch') as HTMLInputElement).click();
    r.fixture.detectChanges();
    await r.fixture.whenStable();
    r.fixture.detectChanges();
    return r;
  }

  it('is the instance\'s public address, /ld/ and the space id, never the address of the browser tab', async () => {
    const { q } = await switchedOn({ publicUrl: 'https://ld.acme.example' });
    expect(q('rdf-persistent')?.textContent).toContain('https://ld.acme.example/ld/platform/');
    expect((q('rdf-base') as HTMLInputElement).placeholder).toBe('https://ld.acme.example/ld/platform/');
    expect(q('rdf-persistent')?.textContent).not.toContain(location.origin);
  });

  it('names no address when the instance says none: the server then refuses an empty base, and the card does not promise one', async () => {
    const { q } = await switchedOn({});
    expect(q('rdf-persistent')?.textContent).not.toContain(location.origin);
    expect(q('rdf-persistent')?.textContent).toContain(en['rdf.card.persistentNoDefault']);
    expect((q('rdf-base') as HTMLInputElement).placeholder).toBe('');
  });
});

describe('RDF names card, a link to it (L4.1, D1)', () => {
  it('takes focus once: a card built again after the signal was answered does not take it', async () => {
    const first = await setup({ space: ON });
    document.body.appendChild(first.el);
    first.state.rdfFocus.update(n => n + 1);
    first.fixture.detectChanges();
    await new Promise(r => setTimeout(r, 0));
    expect(document.activeElement?.id).toBe('rdf-card-focus');
    expect(first.state.rdfFocus()).toBe(0);
    (document.activeElement as HTMLElement).blur();
    first.fixture.destroy();
    first.el.remove();
    // The Settings tab is built again each time it is shown (`@if` in the dialog): the same state, a new card.
    const state = first.state;
    const fixture = TestBed.createComponent(SpaceRdfCardComponent);
    document.body.appendChild(fixture.nativeElement);
    fixture.detectChanges();
    await fixture.whenStable();
    await new Promise(r => setTimeout(r, 0));
    expect(state.rdfFocus()).toBe(0);
    expect(document.activeElement?.id).not.toBe('rdf-card-focus');
    fixture.nativeElement.remove();
  });

  it('a signal raised before the card exists still brings it into focus when it is built', async () => {
    TestBed.resetTestingModule();
    const r0 = await setup({ space: ON });
    r0.fixture.destroy();
    r0.state.showRdfNames();
    expect(r0.state.settingsTab()).toBe('settings');
    const fixture = TestBed.createComponent(SpaceRdfCardComponent);
    document.body.appendChild(fixture.nativeElement);
    fixture.detectChanges();
    await new Promise(r => setTimeout(r, 0));
    expect(document.activeElement?.id).toBe('rdf-card-focus');
    fixture.nativeElement.remove();
  });

  it('scrolls the card into view inside the container that scrolls (the dialog\'s body), not only the page', async () => {
    const { fixture, el, state } = await setup({ space: ON });
    const box = document.createElement('div');
    box.style.overflowY = 'auto';
    box.appendChild(el);
    document.body.appendChild(box);
    const scrollTo = vi.fn();
    (box as unknown as { scrollTo: unknown }).scrollTo = scrollTo;
    box.getBoundingClientRect = () => ({ top: 100, bottom: 1248, height: 1148, left: 0, right: 800, width: 800, x: 0, y: 100, toJSON: () => ({}) });
    el.getBoundingClientRect = () => ({ top: 1272, bottom: 1900, height: 628, left: 0, right: 800, width: 800, x: 0, y: 1272, toJSON: () => ({}) });
    state.rdfFocus.update(n => n + 1);
    fixture.detectChanges();
    await new Promise(r => setTimeout(r, 0));
    expect(scrollTo).toHaveBeenCalledTimes(1);
    const top = (scrollTo.mock.calls[0]![0] as { top: number }).top;
    expect(top).toBeGreaterThan(1000);
    expect(top).toBeLessThanOrEqual(1172);
    box.remove();
  });
});

describe('RDF names card, keyboard', () => {
  it('every act is a native control in the tab order, and a link to the card focuses it', async () => {
    const { fixture, q, state, el } = await setup({ space: ON, networks: SHARED_NETS, rounds: {} });
    for (const id of ['rdf-switch', 'rdf-accept', 'rdf-change']) {
      const c = q(id)!;
      expect(['INPUT', 'BUTTON']).toContain(c.tagName);
      expect(c.getAttribute('tabindex')).not.toBe('-1');
    }
    document.body.appendChild(el);
    state.rdfFocus.update(n => n + 1);
    fixture.detectChanges();
    await new Promise(r => setTimeout(r, 0));
    expect(document.activeElement?.id).toBe('rdf-card-focus');
    el.remove();
  });
});

describe('RDF names card, switching off is a warning (Q-1069, mockup r2 scene 4)', () => {
  it('unticking the stored-on switch draws the warning: a status in the warning tone, each relation in words, the stored edges, nothing refused', async () => {
    const { fixture, q, state } = await setup({ space: ON });
    state.schTypeSchemas = { entity: { Cat: emptyTypeSchemaState({ subTypeOf: ['Animal'] }), Animal: emptyTypeSchemaState() } } as never;
    fixture.detectChanges();
    expect(q('rdf-switch-warning'), 'a warning before anything was unticked').toBeNull();
    (q('rdf-switch') as HTMLInputElement).click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const warning = q('rdf-switch-warning');
    expect(warning, 'no warning drawn when the stored-on switch was unticked').not.toBeNull();
    expect(warning!.getAttribute('role')).toBe('status');
    expect(warning!.classList.contains('alert-warning')).toBe(true);
    const text = warning!.textContent ?? '';
    expect(text).toContain(en['rdf.switchWarning.off.headline']);
    expect(text).toContain('Cat is a kind of Animal');
    expect(text).toContain('14');
    expect(text).toContain('differentFrom');
    expect(text).not.toContain('knows');
    expect(q('rdf-refusal'), 'the switch-off was shown as a refusal').toBeNull();
    expect(state.settingsError()).toBe('');
    (q('rdf-switch') as HTMLInputElement).click();
    fixture.detectChanges();
    expect(q('rdf-switch-warning'), 'the warning stayed after the switch was ticked again').toBeNull();
  });
});

describe('RDF names card, the stored edges are read for the space shown (Q-1069 review, Lb)', () => {
  it('a space shown after another is warned with its own count, never that of the first', async () => {
    const counts = (n: number) => ({ spaceId: 'x', entityTypes: [], relationships: [{ from: 'Cat', to: 'Cat', label: 'sameAs', count: n }] });
    const { fixture, q, state } = await setup({ space: ON, er: (id: string) => counts(id === 'platform' ? 14 : 2) });
    (q('rdf-switch') as HTMLInputElement).click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(q('rdf-switch-warning')?.textContent).toContain('14');
    state.openSettings({ id: 'other', label: 'Other', ...ON } as Space);
    fixture.detectChanges();
    state.rdfForm = { enabled: false, base: BASE, vocab: '' };
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const text = q('rdf-switch-warning')?.textContent ?? '';
    expect(text, 'the warning of the second space names the edges of the first').not.toContain('14');
    expect(text).toContain('2');
  });
});

describe('RDF names card, the switch-off warning as the mockup draws it (final drive DR1, review F6, lenses L3.1, L3.7, L4.1)', () => {
  async function switchOff(o: Opts = {}) {
    const m = await setup({ space: ON, ...o });
    m.state.schTypeSchemas = { entity: { Cat: emptyTypeSchemaState({ subTypeOf: ['Animal'] }), Animal: emptyTypeSchemaState() } } as never;
    (m.q('rdf-switch') as HTMLInputElement).click();
    m.fixture.detectChanges();
    await m.fixture.whenStable();
    m.fixture.detectChanges();
    return m;
  }

  it('says what saving keeps and what switching on again does; each declaration opens its type, each fixed label its edges in Brain', async () => {
    const { q, el, state, fixture } = await switchOff();
    const text = q('rdf-switch-warning')?.textContent ?? '';
    expect(text).toContain('Saving with RDF off keeps 1 type declaration and 17 stored edges exactly as they are, as plain data.');
    expect(text).toContain(en['rdf.switchWarning.off.again']);
    const brain = [...el.querySelectorAll<HTMLAnchorElement>('[data-testid="rdf-edges-in-brain"]')];
    expect(brain.map(a => a.textContent?.trim())).toEqual([en['rdf.switchWarning.off.showInBrain'], en['rdf.switchWarning.off.showInBrain']]);
    expect(brain.map(a => a.getAttribute('href'))).toEqual(['/brain?space=platform&tab=edges&type=sameAs', '/brain?space=platform&tab=edges&type=differentFrom']);
    const decl = el.querySelectorAll<HTMLButtonElement>('[data-testid="rdf-decl-link"]');
    expect(decl.length).toBe(1);
    expect(decl[0]!.tagName).toBe('BUTTON');
    expect(decl[0]!.textContent?.trim()).toBe('Cat is a kind of');
    expect(decl[0]!.closest('li')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('Cat is a kind of Animal');
    decl[0]!.click();
    fixture.detectChanges();
    expect(state.settingsTab()).toBe('schema');
    expect(state.schemaCollTab()).toBe('entity');
    expect(state.schSelectedType).toEqual({ kt: 'entity', name: 'Cat' });
  });

  it('a cut count is said as "N or more"', async () => {
    const { q } = await switchOff({ er: () => ({ spaceId: 'platform', entityTypes: [], relationships: [{ from: 'Cat', to: 'Cat', label: 'sameAs', count: 14 }], truncated: { scan: 'edges', limit: 5000 } }) });
    const text = q('rdf-switch-warning')?.textContent ?? '';
    expect(text).toContain('keeps 1 type declaration and 14 or more stored edges exactly');
    expect(text).toContain('14 or more sameAs and differentFrom edges');
    expect(text).toContain('14 or more edges');
  });

  it('a count from a list that leaves relationships out is said the same way', async () => {
    const { q } = await switchOff({ er: () => ({
      spaceId: 'platform', entityTypes: [], relationships: [{ from: 'Cat', to: 'Cat', label: 'sameAs', count: 14 }], truncated: null,
      notListed: { entityTypes: 0, entities: 0, relationships: 300, edges: 300, limit: 5000 },
    }) });
    expect(q('rdf-switch-warning')?.textContent ?? '').toContain('14 or more sameAs and differentFrom edges');
  });

  it('draws the mockup\'s structure: the headline and what saving keeps, then each section as heading, sentence, list, what happens to them (final drive 2, G1)', async () => {
    const { q } = await switchOff();
    const warning = q('rdf-switch-warning')!;
    const flat = (e: Element) => (e.textContent ?? '').replace(/\s+/g, ' ').trim();
    // The order of the parts, not only that each is present: the declarations' list came before its heading, and the edges had no heading.
    // The head row is the warning icon beside the headline over what saving keeps (final drive 3: the box stacks, `alert-stack`).
    expect([...warning.children].map(c => c.tagName)).toEqual(['DIV', 'SECTION', 'SECTION']);
    expect(warning.classList.contains('alert-stack'), 'an alert lays its children in one row unless it stacks').toBe(true);
    const head = warning.children[0]!;
    expect([...head.children].map(c => c.tagName)).toEqual(['svg', 'DIV']);
    expect(head.children[0]!.getAttribute('aria-hidden')).toBe('true');
    expect([...head.children[1]!.children].map(c => c.tagName)).toEqual(['H4', 'P']);
    expect(flat(head.children[1]!.children[0]!)).toBe(en['rdf.switchWarning.off.headline']);
    const [decls, edges] = [q('rdf-switch-declarations')!, q('rdf-switch-edges')!];
    expect([...warning.children].slice(1)).toEqual([decls, edges]);
    for (const section of [decls, edges]) expect([...section.children].map(c => c.tagName), section.getAttribute('data-testid')!).toEqual(['H5', 'P', 'UL', 'P']);
    expect(flat(decls.children[0]!)).toBe('1 type declaration');
    expect(flat(decls.children[1]!)).toBe('“Is a kind of”, “means the same as” and “can never also be”. While RDF is off, nothing is inherited from them and none is checked.');
    expect([...decls.querySelectorAll('li')].map(flat)).toEqual(['Cat is a kind of Animal']);
    expect(flat(decls.children[3]!)).toBe('Kept in the schema, as written.');
    expect(flat(edges.children[0]!)).toBe('17 sameAs and differentFrom edges');
    expect(flat(edges.children[1]!)).toBe('While RDF is off, these no longer count as “the same” or “different” in reads, exports and SPARQL.');
    expect([...edges.querySelectorAll('li')].map(flat)).toEqual(['sameAs 14 edges Show them in Brain', 'differentFrom 3 edges Show them in Brain']);
    expect(flat(edges.children[3]!)).toBe('Kept as ordinary edges.');
  });

  it('while the count runs or after it failed, the declarations section stands and the edges section is not drawn', async () => {
    const { q } = await switchOff({ erRead: () => NEVER });
    expect(q('rdf-switch-declarations')).not.toBeNull();
    expect(q('rdf-switch-edges')).toBeNull();
  });

  it('says it is counting while the read runs, and that the count is unavailable when the read failed', async () => {
    const loading = await switchOff({ erRead: () => NEVER });
    expect(loading.q('rdf-edges-state')?.textContent?.trim()).toBe(en['rdf.switchWarning.off.edgesLoading']);
    expect(loading.q('rdf-edges-in-brain')).toBeNull();
    const failed = await switchOff({ erRead: () => throwError(() => ({ status: 500 })) });
    expect(failed.q('rdf-edges-state')?.textContent?.trim()).toBe(en['rdf.switchWarning.off.edgesUnavailable']);
    expect(failed.q('rdf-switch-warning')?.textContent).toContain(en['rdf.switchWarning.off.keepsUncounted']);
  });

  it('counts the labels the schema package fixes, read from the lazy rules module, never a copy and never a direct import (L3.1)', () => {
    // The package's closure entry stays out of the settings popup's chunk (only-companion-rules-imports-the-schema-entries).
    const source = readFileSync(join(process.cwd(), 'src', 'app', 'pages', 'settings', 'space-rdf-card.component.ts'), 'utf8');
    expect(source).toMatch(/\.RDF_FIXED_LABELS\b/);
    expect(source).not.toMatch(/from '@ythril-network\/schema/);
    expect(source).not.toMatch(/\[\s*'sameAs'\s*,\s*'differentFrom'\s*\]/);
  });

  describe('"Show them in Brain" closes the dialog through its unsaved-changes guard, then Brain shows the edges (final drive 2, G2)', () => {
    async function inBrain(o: Opts = {}) {
      const m = await switchOff(o);
      const router = TestBed.inject(Router);
      // What the dialog held at the moment Brain was asked to show the edges: it must already be closed.
      const dialogWhenNavigated: (string | null)[] = [];
      const navigate = vi.spyOn(router, 'navigate').mockImplementation(() => { dialogWhenNavigated.push(m.state.settingsSpace()?.id ?? null); return Promise.resolve(true); });
      const click = async (init: MouseEventInit = {}) => {
        const link = m.el.querySelector<HTMLAnchorElement>('li a[href*="type=sameAs"]')!;
        const ev = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init });
        link.dispatchEvent(ev);
        await m.fixture.whenStable();
        await Promise.resolve();
        return ev;
      };
      return { ...m, navigate, dialogWhenNavigated, click };
    }

    it('asks once about the unsaved switch, closes the dialog, and only then opens the edges of that label', async () => {
      const { navigate, dialogWhenNavigated, click, confirm, state } = await inBrain();
      expect(state.isDirty(), 'the unticked switch is the unsaved edit the guard asks about').toBe(true);
      const ev = await click();
      expect(ev.defaultPrevented).toBe(true);
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(state.settingsSpace(), 'the dialog stayed open over Brain').toBeNull();
      expect(navigate).toHaveBeenCalledTimes(1);
      expect(navigate).toHaveBeenCalledWith(['/brain'], { queryParams: { space: 'platform', tab: 'edges', type: 'sameAs' } });
      expect(dialogWhenNavigated, 'Brain was asked to show the edges while the dialog was still open').toEqual([null]);
    });

    it('a declined guard changes nothing: the dialog stays, Brain is not opened', async () => {
      const { navigate, click, confirm, state } = await inBrain({ confirm: false });
      await click();
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(state.settingsSpace()?.id).toBe('platform');
      expect(navigate).not.toHaveBeenCalled();
    });

    it('with nothing unsaved it closes without asking', async () => {
      const { navigate, click, confirm, state, q, fixture } = await inBrain();
      (q('rdf-switch') as HTMLInputElement).click();   // ticked again: the draft is the stored setting
      fixture.detectChanges();
      state.rdfForm = { enabled: false, base: BASE, vocab: '' };
      state.markPristine();
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      expect(state.isDirty()).toBe(false);
      await click();
      expect(confirm).not.toHaveBeenCalled();
      expect(state.settingsSpace()).toBeNull();
      expect(navigate).toHaveBeenCalledTimes(1);
    });

    it('a click for another tab (a modifier key) is the browser\'s: nothing is asked, nothing closed', async () => {
      const { navigate, click, confirm, state } = await inBrain();
      const ev = await click({ ctrlKey: true });
      expect(ev.defaultPrevented).toBe(false);
      expect(confirm).not.toHaveBeenCalled();
      expect(state.settingsSpace()?.id).toBe('platform');
      expect(navigate).not.toHaveBeenCalled();
    });
  });
});
