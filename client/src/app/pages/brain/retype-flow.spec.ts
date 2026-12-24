/**
 * Retype under strict (Q-93, plan v3 section 4 "Retype", R6-14): what every record editor does when the server refuses a
 * type change because it would leave properties the new type does not declare.
 *
 * ## The rule
 *
 * Under strict a write whose NEW type does not declare a key the record carries is refused with HTTP 422 and the structured
 * body (`introduced` rows, `preExisting` rows). A key declared on the OLD type and undeclared on the new one is INTRODUCED by
 * the retype; a key undeclared on both is PRE-EXISTING and does not block. The plan's flow, one helper (`saveWithRetype`) that
 * every brain update goes through:
 *
 * - every introduced row an UNDECLARED-KEY row (`properties.<key>`, carrying `declared`) -> ask once, through
 *   `RetypeConfirmService.confirm([{ key, value }])` (key WITHOUT the `properties.` prefix);
 * - yes -> send the update AGAIN with `deleteFields: ['properties.<key>', ...]` and a `properties` map without those keys
 *   (the server cap is 100 per write, so a larger set comes back as a second refusal and a second confirm);
 * - no -> no second update, and the type/kind/label control goes back to what it was;
 * - any introduced row that is NOT an undeclared-key row (a rule, a type mismatch) -> no confirm: that is an ordinary refusal
 *   and is shown as one;
 * - a refusal that lists only pre-existing rows never opens the confirm; a write that succeeds (warn/off mode) never asks.
 *
 * ## Why behavioural, over every surface, and what is derived
 *
 * Eight places change a record's type: the four tabs' inline edit rows and the record drawer's four kinds. Each used to call
 * `brainApi.update*` itself, which is how a flow added to one is absent from the next. The behavioural scenarios run over all
 * eight; the gate at the bottom DERIVES the call sites by scanning the client sources (so a ninth, `entry-popup.component.ts`
 * is not in the list because someone remembered it) and holds each to the helper.
 *
 * The confirm service is spied on the real instance when it exists, and replaced by a bare spy when it does not, so on the
 * unchanged base the failure is "the confirm was never asked" and not an import error.
 */
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, vi } from 'vitest';
import { throwError, of, type Observable } from 'rxjs';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { PropertySchema, SpaceMetaResponse } from '../../core/api.types';
import { BrainStore } from './brain-store.service';
import { CLIENT_ROOT, trackedAppSources } from '../../testing/tracked-sources';
import { stripComments } from '../../testing/strip-comments';
import {
  DRAWER_EDITORS, TAB_EDITORS, httpFailure, mountDrawer, mountTab, refusalBody, settle,
  type WireRow,
} from '../../testing/brain-editors-harness';

type Props = Record<string, string | number | boolean>;
type Kind = 'entity' | 'fact' | 'edge' | 'chrono';
type Mode = 'inline' | 'drawer';
type UpdateBody = { type?: string; label?: string; properties?: Props; deleteFields?: string[] };

/** The record starts on type `A`, which declares `keep` and `drop`; `B` declares `keep` and `extra`, so `drop` is what a retype introduces. */
const KINDS: { kind: Kind; a: string; b: string }[] = [
  { kind: 'entity', a: 'Person', b: 'Company' },
  { kind: 'edge', a: 'knows', b: 'works_at' },
  { kind: 'chrono', a: 'deadline', b: 'event' },
  { kind: 'fact', a: 'decision', b: 'note' },
];
const A_DECLARES = ['keep', 'drop'];
const B_DECLARES = ['keep', 'extra'];

const schemaOf = (keys: string[]): Record<string, PropertySchema> => Object.fromEntries(keys.map(k => [k, {}]));

/** What type A declares: the keys alone, or each with its schema. */
type Declared = string[] | Record<string, PropertySchema>;

function metaFor(declared: Declared = A_DECLARES): SpaceMetaResponse {
  const ofA = Array.isArray(declared) ? schemaOf(declared) : declared;
  const typeSchemas: Record<string, Record<string, { propertySchemas: Record<string, PropertySchema> }>> = {};
  for (const { kind, a, b } of KINDS) {
    typeSchemas[kind] = { [a]: { propertySchemas: ofA }, [b]: { propertySchemas: schemaOf(B_DECLARES) } };
  }
  return { typeSchemas } as unknown as SpaceMetaResponse;
}

const undeclaredRow = (key: string, value: unknown): WireRow =>
  ({ field: `properties.${key}`, value, reason: `property '${key}' is not declared on this type`, declared: B_DECLARES });

const NAME_OF: Record<Kind, Record<Mode, { exact: string[]; re: RegExp }>> = {
  entity: { inline: { exact: ['editEntType'], re: /^edit.*type$/i }, drawer: { exact: ['drwEntType'], re: /^drw.*type$/i } },
  edge: { inline: { exact: ['editEdgeLabel'], re: /^edit.*label$/i }, drawer: { exact: ['drwEdgeLabel'], re: /^drw.*label$/i } },
  chrono: { inline: { exact: ['editChronoKind'], re: /^edit.*kind$/i }, drawer: { exact: ['drwChronoKind'], re: /^drw.*kind$/i } },
  fact: { inline: { exact: [], re: /^edit.*type$/i }, drawer: { exact: ['drwMemType'], re: /^drw.*type$/i } },
};

function typeControl(host: HTMLElement, kind: Kind, mode: Mode): HTMLSelectElement | HTMLInputElement | null {
  const { exact, re } = NAME_OF[kind][mode];
  const all = [...host.querySelectorAll<HTMLSelectElement | HTMLInputElement>('select[name], input[name]')];
  for (const n of exact) {
    const hit = all.find(c => c.getAttribute('name') === n);
    if (hit) return hit;
  }
  return all.find(c => re.test(c.getAttribute('name') ?? '')) ?? null;
}

/** The confirm: the real service's `confirm` spied when the service exists, a bare spy when it does not (so the red is "never asked"). */
async function spyConfirm(answer: (keys: { key: string; value: unknown }[]) => boolean) {
  const path = '../../core/retype-confirm.service';
  let Service: (new () => { confirm(k: { key: string; value: unknown }[]): Promise<boolean> }) | undefined;
  try { Service = (await import(/* @vite-ignore */ path)).RetypeConfirmService; } catch { /* absent on the base */ }
  if (!Service) return vi.fn(async (_keys: { key: string; value: unknown }[]) => false);
  const real = TestBed.inject(Service);
  return vi.spyOn(real, 'confirm').mockImplementation(async (...args: unknown[]) => answer(args[0] as { key: string; value: unknown }[]));
}

interface Run {
  host: HTMLElement;
  api: ReturnType<typeof mountTab>['api'];
  updateApi: string;
  confirm: Awaited<ReturnType<typeof spyConfirm>>;
  /** Pick the new type in the editor's own control. */
  setType(type: string): Promise<void>;
  typeValue(): string;
  keys(): string[];
  save(): void;
  /** Render and let the pending promises of the last action run (the retype flow is asynchronous). */
  settled(): Promise<void>;
  saveButton(): HTMLButtonElement | null;
  /** Every update call's body, in order. */
  sent(): UpdateBody[];
  /** The refusal text a person can see: every role=alert region. */
  alerts(): string;
}

type ServerFn = (body: UpdateBody) => Observable<unknown>;

/** Open the editor of `mode` for `kind` on a record of type `a` storing `stored`, with the update API answered by `server`. */
async function run(
  kind: Kind, mode: Mode, stored: Props, server: ServerFn, answer: (k: { key: string; value: unknown }[]) => boolean,
  aKeys: Declared = A_DECLARES,
): Promise<Run> {
  const { a } = KINDS.find(k => k.kind === kind)!;
  const over = { [kind === 'edge' ? 'label' : 'type']: a, properties: stored };
  if (mode === 'drawer') {
    const editor = DRAWER_EDITORS.find(e => e.kind === kind)!;
    const m = mountDrawer(editor);
    TestBed.inject(BrainStore).spaceMeta.set(metaFor(aKeys));
    m.api[editor.updateApi].mockImplementation((_s: string, _id: string, body: UpdateBody) => server(body));
    m.state.open(kind as never, editor.record(over) as never);
    await settle(m.fixture);
    await settle(m.fixture);
    const confirm = await spyConfirm(answer);
    return finish(m.fixture, m.host, m.api, editor.updateApi, confirm, kind, mode, () => m.state.save(),
      () => m.host.querySelector<HTMLButtonElement>('.drawer-header button.btn-primary'));
  }
  const editor = TAB_EDITORS.find(e => e.kind === kind)!;
  const m = mountTab(editor);
  m.c['store'].spaceMeta.set(metaFor(aKeys));
  m.api[editor.updateApi].mockImplementation((_s: string, _id: string, body: UpdateBody) => server(body));
  const record = editor.record(over);
  m.c['store'][editor.storeList].set([record]);
  editor.openEdit(m.c, record);
  await settle(m.fixture);
  await settle(m.fixture);
  const confirm = await spyConfirm(answer);
  return finish(m.fixture, m.host, m.api, editor.updateApi, confirm, kind, mode, () => editor.submitEdit(m.c, 'r1'),
    () => m.host.querySelector<HTMLButtonElement>('td button.btn-primary'));
}

function finish(
  fixture: Parameters<typeof settle>[0], host: HTMLElement, api: Run['api'], updateApi: string, confirm: Run['confirm'],
  kind: Kind, mode: Mode, doSave: () => void, button: () => HTMLButtonElement | null,
): Run {
  return {
    host, api, updateApi, confirm,
    async setType(type) {
      const control = typeControl(host, kind, mode);
      expect(control, `no type control for a ${kind} in the ${mode} editor`).toBeTruthy();
      control!.value = type;
      control!.dispatchEvent(new Event(control instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
      await settle(fixture);
      await settle(fixture);
    },
    typeValue: () => typeControl(host, kind, mode)?.value ?? '',
    keys: () => [...host.querySelectorAll<HTMLInputElement>('.prop-row .prop-key')].map(i => i.value).sort(),
    save: doSave,
    saveButton: button,
    settled: () => settle(fixture),
    sent: () => api[updateApi].mock.calls.map(c => c[2] as UpdateBody),
    alerts: () => [...host.querySelectorAll('[role="alert"]')].map(n => n.textContent ?? '').join(' | '),
  };
}

const typeOf = (body: UpdateBody): string | undefined => body.type ?? body.label;
const fail422 = (introduced: WireRow[], preExisting: WireRow[] = []) =>
  throwError(() => httpFailure(422, refusalBody({ introduced, preExisting })));

/**
 * A strict server over a record that stores `stored`: it judges the record as the write leaves it, stored values included, and refuses a write
 * that leaves one of them under a type that does not declare it. A write it takes is stored, and answered with the whole record.
 */
function strictServer(opened: Props = STORED): ServerFn {
  let stored = opened;
  return body => {
    const gone = new Set((body.deleteFields ?? []).map(f => f.replace(/^properties\./, '')));
    const after: Props = { ...stored, ...body.properties };
    for (const k of gone) delete after[k];
    const introduced = Object.keys(after).filter(k => !B_DECLARES.includes(k)).map(k => undeclaredRow(k, after[k]));
    if (introduced.length) return fail422(introduced);
    stored = after;
    return of({ _id: 'r1', ...body, properties: after });
  };
}

const SURFACES = KINDS.flatMap(k => (['inline', 'drawer'] as const).map(mode => ({ ...k, mode, label: `${k.kind} ${mode}` })));
const STORED: Props = { keep: 'k', drop: 'd' };

describe('the surfaces under test are the surfaces that change a type', () => {
  it('there is a tab row and a drawer row for every kind', () => {
    for (const k of KINDS) {
      expect(TAB_EDITORS.some(e => e.kind === k.kind), `no tab row for ${k.kind}`).toBe(true);
      expect(DRAWER_EDITORS.some(e => e.kind === k.kind), `no drawer row for ${k.kind}`).toBe(true);
    }
    expect(SURFACES.length).toBeGreaterThanOrEqual(8);
  });
});

describe.each(SURFACES)('retype from the $label editor', ({ kind, mode, a, b }) => {
  it('a refusal whose introduced rows are all undeclared keys asks ONCE, with the keys (no prefix) and their values', async () => {
    const r = await run(kind, mode, STORED, strictServer(), () => true);
    await r.setType(b);
    r.save();
    await vi.waitFor(() => expect(r.confirm, 'the confirm was never asked').toHaveBeenCalledTimes(1));
    expect(r.confirm.mock.calls[0][0]).toEqual([{ key: 'drop', value: 'd' }]);
  });

  it('on yes, sends the update again with deleteFields and no removed key in `properties` (type still the new one)', async () => {
    const r = await run(kind, mode, STORED, strictServer(), () => true);
    await r.setType(b);
    r.save();
    await vi.waitFor(() => expect(r.sent(), 'no second update was sent after the confirm').toHaveLength(2));
    const [first, second] = r.sent();
    expect(typeOf(first)).toBe(b);
    expect(first.deleteFields ?? [], 'the first attempt must not delete anything').toEqual([]);
    expect(typeOf(second)).toBe(b);
    expect(second.deleteFields).toEqual(['properties.drop']);
    // `keep` is nobody's edit, and `extra`, the start value of the new type, is empty and so not sent.
    for (const body of [first, second]) expect(body.properties ?? {}, 'a value the person did not change was sent').toEqual({});
  });

  it('a removed property goes back into the record with its old type, also when the answer to the removal was lost', async () => {
    const strict = strictServer();
    let lost = false;
    const r = await run(kind, mode, STORED, body => {
      if (lost) return of({ _id: 'r1', ...body });
      const answer = strict(body);
      lost = !!body.deleteFields?.length;
      return lost ? throwError(() => ({ status: 0 })) : answer;
    }, () => true);
    await r.setType(b);
    r.save();
    await vi.waitFor(() => expect(lost, 'the removal was never sent').toBe(true));
    await r.settled();
    await r.setType(a);
    r.save();
    await r.settled();
    expect(r.sent().at(-1)!.properties).toEqual({ drop: 'd' });
  });

  // An inline row closes with its save; the drawer stays open. Not `runIf`: that reports a skipped case for each inline row, and CI allows none.
  if (mode === 'drawer') it('after a yes the open form no longer shows the removed property, and the next save does not send it again', async () => {
    const r = await run(kind, mode, STORED, strictServer(), () => true);
    await r.setType(b);
    r.save();
    await r.settled();
    await r.settled();
    expect(r.keys()).not.toContain('drop');
    const before = r.sent().length;
    r.save();
    await r.settled();
    expect(r.sent().slice(before).map(body => Object.keys(body.properties ?? {}))).toEqual([[]]);
    expect(r.alerts()).toBe('');
  });

  it('on no, sends nothing more and puts the type control back to what it was', async () => {
    const r = await run(kind, mode, STORED, strictServer(), () => false);
    await r.setType(b);
    expect(r.typeValue()).toBe(b);
    r.save();
    await vi.waitFor(() => expect(r.confirm, 'the confirm was never asked').toHaveBeenCalledTimes(1));
    await r.settled();
    await vi.waitFor(() => expect(r.typeValue(), 'Cancel did not restore the previous type').toBe(a));
    expect(r.sent(), 'a second update went out after Cancel').toHaveLength(1);
    expect(r.keys(), 'cancelling lost a property').toEqual(expect.arrayContaining(['keep', 'drop']));
    expect(r.saveButton()?.disabled, 'Save stayed disabled after Cancel').toBe(false);
  });

  it('a rule row among the introduced rows is an ordinary refusal: no confirm, the refusal shown as an alert', async () => {
    const rule: WireRow = { field: 'rules.positive', reason: 'count must be positive', outcome: 'violated' };
    const r = await run(kind, mode, STORED, () => fail422([rule]), () => true);
    await r.setType(b);
    r.save();
    await vi.waitFor(() => expect(r.alerts(), 'the refusal is not shown in a role=alert region').toContain('count must be positive'));
    expect(r.confirm).not.toHaveBeenCalled();
    expect(r.sent()).toHaveLength(1);
  });

  it('a type-mismatch row among the introduced rows is an ordinary refusal too', async () => {
    const mismatch: WireRow = { field: 'properties.keep', value: 'k', reason: 'property \'keep\' must be a number', outcome: 'violated' };
    const r = await run(kind, mode, STORED, () => fail422([mismatch]), () => true);
    await r.setType(b);
    r.save();
    await vi.waitFor(() => expect(r.alerts()).toContain('must be a number'));
    expect(r.confirm).not.toHaveBeenCalled();
    expect(r.sent()).toHaveLength(1);
  });

  it('a mix of an undeclared-key row and a rule row opens no confirm (deleting the key would not fix the write)', async () => {
    const rule: WireRow = { field: 'rules.positive', reason: 'count must be positive', outcome: 'violated' };
    const r = await run(kind, mode, STORED, () => fail422([undeclaredRow('drop', 'd'), rule]), () => true);
    await r.setType(b);
    r.save();
    await vi.waitFor(() => expect(r.alerts()).toContain('count must be positive'));
    expect(r.confirm).not.toHaveBeenCalled();
    expect(r.sent()).toHaveLength(1);
  });

  it('a refusal with only PRE-EXISTING rows never opens the confirm, and says what it is', async () => {
    const legacy: WireRow = { field: 'properties.legacy', value: 'z', reason: 'property \'legacy\' is not declared on this type', declared: B_DECLARES };
    const r = await run(kind, mode, { ...STORED, legacy: 'z' }, () => fail422([], [legacy]), () => true);
    await r.setType(b);
    r.save();
    await vi.waitFor(() => expect(r.alerts(), 'the refusal is not shown in a role=alert region').toContain('legacy'));
    expect(r.confirm).not.toHaveBeenCalled();
    expect(r.sent()).toHaveLength(1);
  });

  it('when the write simply succeeds (warn or off mode) nothing is asked, and one update is sent', async () => {
    // The drawer renders the record the update answers with (author line), so the answer is a whole record.
    const r = await run(kind, mode, STORED, body => of({ _id: 'r1', author: { instanceId: 'test-instance', instanceLabel: 'Test Instance' }, ...body }), () => true);
    await r.setType(b);
    r.save();
    await vi.waitFor(() => expect(r.sent()).toHaveLength(1));
    await r.settled();
    expect(r.confirm).not.toHaveBeenCalled();
    expect(r.sent()[0].deleteFields ?? []).toEqual([]);
  });

  it('more than 100 introduced keys: the resend carries at most 100 deleteFields, the rest come back as a second refusal and a second confirm', async () => {
    const many = Array.from({ length: 130 }, (_v, i) => `k${String(i).padStart(3, '0')}`);
    const stored: Props = Object.fromEntries(many.map(k => [k, 'v']));
    // Declined the second time: the server refuses a write whole, so one after the other cannot remove more than 100 keys with a change of type.
    let asks = 0;
    const r = await run(kind, mode, stored, strictServer(stored), () => ++asks === 1, many);
    await r.setType(b);
    r.save();
    await vi.waitFor(() => expect(r.confirm, 'a second confirm was never asked for the keys beyond the cap').toHaveBeenCalledTimes(2), { timeout: 8000 });
    await r.settled();

    const [first, resend, ...more] = r.sent();
    expect(more, 'an update went out after the person declined').toEqual([]);
    expect(first.deleteFields ?? []).toEqual([]);
    const removed = resend.deleteFields!.map(f => f.replace(/^properties\./, ''));
    expect(removed, 'a write may delete at most 100 fields').toHaveLength(100);
    const asked = r.confirm.mock.calls.map((c: unknown[]) => (c[0] as { key: string }[]).map(k => k.key));
    expect([...asked[0]].sort()).toEqual(many);
    expect([...asked[1]].sort(), 'the second confirm lists what the resend did not remove').toEqual(many.filter(k => !removed.includes(k)));
  });
});

/**
 * Removing a stored property is a DELETE, whether or not the type changes (b23 verify D6).
 *
 * An update MERGES `properties`, so a key the editor simply leaves out of the PATCH stays stored: "Remove property" on a stored key
 * (an undeclared one, typically, which is why the editor offers the button) did nothing on save, and the server went on warning
 * that the key is not declared. The removal has to travel as `deleteFields`, the same path the retype resend uses.
 */
describe.each(SURFACES)('removing a stored property in the $label editor', ({ kind, mode }) => {
  const answered = (body: UpdateBody) => of({ _id: 'r1', author: { instanceId: 'test-instance', instanceLabel: 'Test Instance' }, ...body });

  it('sends deleteFields for the removed key, with the type unchanged', async () => {
    const r = await run(kind, mode, { keep: 'k', legacy: 'z' }, answered, () => true);
    const row = [...r.host.querySelectorAll<HTMLElement>('.prop-row')]
      .find(el => el.querySelector<HTMLInputElement>('.prop-key')?.value === 'legacy');
    expect(row, `no property row for the stored key in the ${kind} ${mode} editor`).toBeTruthy();
    row!.querySelector<HTMLButtonElement>('.prop-remove')!.click();
    await r.settled();
    expect(r.keys()).not.toContain('legacy');
    r.save();
    await vi.waitFor(() => expect(r.sent()).toHaveLength(1));
    const [body] = r.sent();
    expect(body.deleteFields, 'the removed stored key was not sent as a deletion, so the merge keeps it').toEqual(['properties.legacy']);
    expect(body.properties ?? {}).not.toHaveProperty('legacy');
    expect(r.confirm).not.toHaveBeenCalled();
  });

  it('a save that removes nothing deletes nothing', async () => {
    const r = await run(kind, mode, { keep: 'k', legacy: 'z' }, answered, () => true);
    r.save();
    await vi.waitFor(() => expect(r.sent()).toHaveLength(1));
    expect(r.sent()[0].deleteFields ?? []).toEqual([]);
  });
});

/**
 * A stored property whose field the person emptied is a removal too (Q-1200): the update leaves an empty optional property out, so without
 * one the save succeeds, the field looks empty and the old value stays stored. What the person did not empty is not removed: a field that
 * was empty when the form opened may stand for a value somebody stored since.
 */
describe.each(SURFACES)('emptying a stored property in the $label editor', ({ kind, mode }) => {
  const answered = (body: UpdateBody) => of({ _id: 'r1', author: { instanceId: 'test-instance', instanceLabel: 'Test Instance' }, ...body });
  const clear = async (r: Run, key: string) => {
    const row = [...r.host.querySelectorAll<HTMLElement>('.prop-row')].find(el => el.querySelector<HTMLInputElement>('.prop-key')?.value === key);
    const field = row!.querySelector<HTMLInputElement>('.prop-val')!;
    field.value = '';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    await r.settled();
  };

  it('removes an optional number and an optional text, and nothing that was empty before', async () => {
    const r = await run(kind, mode, { keep: 'k', weight: 5, note: 'n', blank: '' }, answered, () => true,
      { keep: {}, weight: { type: 'number' }, note: {}, blank: {}, never: {} });
    await clear(r, 'weight');
    await clear(r, 'note');
    r.save();
    await vi.waitFor(() => expect(r.sent()).toHaveLength(1));
    const [body] = r.sent();
    expect([...(body.deleteFields ?? [])].sort()).toEqual(['properties.note', 'properties.weight']);
    expect(body.properties ?? {}).toEqual({});
  });

  it('sends a required one as empty, so the server says what is missing', async () => {
    const r = await run(kind, mode, { keep: 'k', weight: 5 }, answered, () => true, { keep: {}, weight: { type: 'number', required: true } });
    await clear(r, 'weight');
    r.save();
    await vi.waitFor(() => expect(r.sent()).toHaveLength(1));
    expect(r.sent()[0].deleteFields ?? []).toEqual([]);
    expect(r.sent()[0].properties).toEqual({ weight: '' });
  });
});

/**
 * An update merges `properties`, so a value that is not sent keeps what is stored. Sent although nobody changed it, the older value on the form
 * replaces the one somebody stored since the form was filled, with no message (Q-1209).
 */
describe.each(SURFACES)('the properties of a save in the $label editor', ({ kind, mode }) => {
  const answered = (body: UpdateBody) => of({ _id: 'r1', author: { instanceId: 'test-instance', instanceLabel: 'Test Instance' }, ...body });
  const type = async (r: Run, key: string, text: string) => {
    const row = [...r.host.querySelectorAll<HTMLElement>('.prop-row')].find(el => el.querySelector<HTMLInputElement>('.prop-key')?.value === key);
    const field = row!.querySelector<HTMLInputElement>('.prop-val')!;
    field.value = text;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    await r.settled();
  };

  it('are the one the person changed, and none when they changed none', async () => {
    const stored: Props = { keep: 'k', drop: 'd', seats: 5, open: false, undeclared: 'u' };
    const untouched = await run(kind, mode, stored, answered, () => true);
    untouched.save();
    await vi.waitFor(() => expect(untouched.sent()).toHaveLength(1));
    expect(untouched.sent()[0].properties ?? {}).toEqual({});

    const r = await run(kind, mode, stored, answered, () => true);
    await type(r, 'keep', 'changed');
    r.save();
    await vi.waitFor(() => expect(r.sent()).toHaveLength(1));
    expect(r.sent()[0].properties).toEqual({ keep: 'changed' });
  });

  it('hold the start value of a required property the record lacks', async () => {
    const r = await run(kind, mode, { keep: 'k' }, answered, () => true, { keep: {}, seats: { type: 'number', required: true } });
    r.save();
    await vi.waitFor(() => expect(r.sent()).toHaveLength(1));
    expect(r.sent()[0].properties).toEqual({ seats: 0 });
  });

  it('hold a value the person set back after a save that got no answer, which may be stored', async () => {
    let answers = false;
    const r = await run(kind, mode, { keep: 'k', drop: 'd' }, body => (answers ? answered(body) : throwError(() => httpFailure(0, null))), () => true);
    await type(r, 'keep', 'changed');
    r.save();
    await vi.waitFor(() => expect(r.sent()).toHaveLength(1));
    await r.settled();
    answers = true;
    await type(r, 'keep', 'k');
    r.save();
    await vi.waitFor(() => expect(r.sent()).toHaveLength(2));
    expect(r.sent()[1].properties).toEqual({ keep: 'k' });
  });
});

/** The derived gate: nothing calls a brain update by itself. */
describe('every client source that updates a brain record goes through the retype helper', () => {
  const SOURCES = trackedAppSources().map(f => ({ file: f, text: stripComments(readFileSync(resolve(CLIENT_ROOT, f), 'utf8')) }));
  const API = 'src/app/core/brain-api.service.ts';
  const CALL = /\bupdate(Entity|Fact|Edge|Chrono)\b/;

  it('finds the four update methods in the API service (a floor, so an empty scan cannot pass)', () => {
    const api = SOURCES.find(s => s.file === API)!;
    expect(api, `${API} is not a tracked source`).toBeTruthy();
    const methods = [...api.text.matchAll(/\b(update(?:Entity|Fact|Edge|Chrono))\s*\(/g)].map(m => m[1]);
    expect(new Set(methods).size).toBeGreaterThanOrEqual(4);
  });

  it('every update method\'s body type declares deleteFields (updateChrono\'s did not)', () => {
    const api = SOURCES.find(s => s.file === API)!.text;
    const found: string[] = [];
    for (const m of api.matchAll(/\b(update(?:Entity|Fact|Edge|Chrono))\s*\(([^)]*)\)\s*:\s*Observable/g)) {
      found.push(m[1]);
      expect(m[2], `${m[1]}'s body type has no deleteFields, so a retype resend cannot carry it`).toContain('deleteFields');
    }
    expect(found.length).toBeGreaterThanOrEqual(4);
  });

  it('retype-flow.ts exists and exports saveWithRetype', () => {
    const flow = SOURCES.find(s => s.file === 'src/app/pages/brain/retype-flow.ts');
    expect(flow, 'src/app/pages/brain/retype-flow.ts is not a tracked source').toBeTruthy();
    expect(flow!.text).toMatch(/export\s+(?:async\s+)?(?:function|const)\s+saveWithRetype\b/);
  });

  it('retype-confirm.service.ts exports a root-provided RetypeConfirmService with confirm()', () => {
    const svc = SOURCES.find(s => s.file === 'src/app/core/retype-confirm.service.ts');
    expect(svc, 'src/app/core/retype-confirm.service.ts is not a tracked source').toBeTruthy();
    expect(svc!.text).toMatch(/providedIn:\s*'root'/);
    expect(svc!.text).toMatch(/export\s+class\s+RetypeConfirmService\b/);
    expect(svc!.text).toMatch(/\bconfirm\s*\(/);
  });

  it('every non-spec source that calls a brain update method references saveWithRetype or RetypeConfirmService', () => {
    // The spec helpers under testing/ are tracked non-spec sources too, and the editor harness NAMES the update methods (as strings,
    // to mock them); naming a method is not calling it, and they are not the app.
    const callers = SOURCES.filter(s => s.file !== API && !s.file.startsWith('src/app/testing/') && CALL.test(s.text));
    expect(callers.length, 'no caller of a brain update method was found').toBeGreaterThanOrEqual(1);
    const bare = callers.filter(s => !/\bsaveWithRetype\b|\bRetypeConfirmService\b/.test(s.text)).map(s => s.file);
    expect(bare, 'these call a brain update directly and bypass the retype flow').toEqual([]);
  });
});
