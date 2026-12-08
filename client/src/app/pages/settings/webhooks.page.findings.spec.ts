/**
 * The Settings -> Webhooks page after its review (Q-149, bundle-35 fix round 3b): what a reader who cannot see the colours, uses the
 * keyboard, or meets a failed read is told. The page is mounted whole against the real en, de and pl dictionaries (`webhooks.page.harness.ts`).
 *
 * - **A failed read says so**: stats, catalogue, spaces and networks, and the delivery log each get a state with a Retry; a failed stats
 *   read paints no slot green and a new load clears the old figures; of two quick reloads the newer stats answer wins.
 * - **The filter survives a reload**: the status select shows what the filter keeps.
 * - **Names**: each focusable row names its endpoint and status; each group's select-all button names its group; the strip's summary is
 *   a counted sentence in each language (a plural form of its own for the failing count).
 * - **Keys**: a slot is reached by focus (one tab stop a strip, arrows between slots) and shows its tooltip; the save refusal is an alert
 *   brought into view; Escape in the picker's open list closes the list and leaves the dialog.
 * - **Words**: the empty-state sentence names every family of event, and the "From" filter's placeholder fits its column.
 */
import { describe, it, expect } from 'vitest';
import { of, Subject, throwError } from 'rxjs';
import {
  CATALOGUE, LANGS, STATS, byId, click, dict, editor, mount, order, rowOf, settle, slotOf, slots, type Lang,
} from '../../testing/webhooks-page-harness';

const boom = () => throwError(() => new Error('boom'));
const alphaOf = (p: Awaited<ReturnType<typeof mount>>) => rowOf(p, 'alpha.example.com')!;
const keydown = (key: string) => new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });

describe('a failed read says so (findings 2, 3, L4.6)', () => {
  it('a failed stats read paints no slot green, says so with a Retry, and the Retry reads again', async () => {
    let fail = true;
    const p = await mount('en', { admin: { getWebhookStats: () => (fail ? boom() : of(STATS)) } });
    expect(slots(alphaOf(p)).filter(s => s.dataset['state'] === 'good'), 'a slot reads green with no figures').toEqual([]);
    expect(byId(p, 'webhooks-stats-error'), 'a failed stats read says nothing').toBeTruthy();
    fail = false;
    await click(p, byId(p, 'webhooks-stats-error')!.querySelector('button'));
    expect(p.admin['getWebhookStats']).toHaveBeenCalledTimes(2);
    expect(byId(p, 'webhooks-stats-error')).toBeNull();
    expect(slotOf(alphaOf(p), 'fact.created')?.dataset['state']).toBe('failed');
  });

  it('a new load clears the figures of the last one, so a failed reload shows none of them', async () => {
    let fail = false;
    const p = await mount('en', { admin: { getWebhookStats: () => (fail ? boom() : of(STATS)) } });
    expect(slotOf(alphaOf(p), 'fact.created')?.dataset['state']).toBe('failed');
    fail = true;
    await click(p, byId(p, 'webhooks-refresh'));
    expect(slotOf(alphaOf(p), 'fact.created')?.dataset['state'], 'the old figures stayed on a failed reload').toBe('unknown');
    expect(byId(p, 'webhooks-stats-error')).toBeTruthy();
    expect(rowOf(p, 'alpha.example.com')!.querySelector('[data-testid="webhook-last-delivery"]')?.textContent?.trim()).toBe('—');
  });

  it('of two quick reloads the newer stats answer wins, whichever arrives last', async () => {
    const first = new Subject<unknown>(), second = new Subject<unknown>();
    let calls = 0;
    const p = await mount('en', { admin: { getWebhookStats: () => (++calls === 1 ? first : second) } });
    await click(p, byId(p, 'webhooks-refresh'));
    second.next(STATS);
    second.complete();
    await settle(p);
    expect(slotOf(alphaOf(p), 'fact.created')?.dataset['state']).toBe('failed');
    const older = { ...STATS, webhooks: [{ ...STATS.webhooks[0]!, events: [{ ...STATS.webhooks[0]!.events[0]!, lastSuccess: true }] }] };
    first.next(older);
    await settle(p);
    expect(slotOf(alphaOf(p), 'fact.created')?.dataset['state'], 'an older answer replaced the newer one').toBe('failed');
  });

  it('a failed catalogue read says so with a Retry, and after the Retry Add webhook opens the editor', async () => {
    let fail = true;
    const p = await mount('en', { admin: { getWebhookCatalogue: () => (fail ? boom() : of(CATALOGUE)) } });
    expect(byId(p, 'webhooks-catalogue-error'), 'a failed catalogue read says nothing').toBeTruthy();
    await click(p, byId(p, 'webhook-create'));
    expect(editor(p), 'the editor opened with no catalogue').toBeNull();
    fail = false;
    await click(p, byId(p, 'webhooks-catalogue-error')!.querySelector('button'));
    expect(byId(p, 'webhooks-catalogue-error')).toBeNull();
    await click(p, byId(p, 'webhook-create'));
    expect(editor(p), 'Add webhook still opens nothing after the Retry').toBeTruthy();
  });

  it('a failed spaces or networks read says so with a Retry', async () => {
    for (const wiring of [{ spaces: boom }, { networks: boom }]) {
      const p = await mount('en', wiring);
      expect(byId(p, 'webhooks-refs-error'), `a failed read of ${Object.keys(wiring)[0]} says nothing`).toBeTruthy();
    }
  });

  it('a failed delivery-log read says so with a Retry instead of "no deliveries"', async () => {
    let fail = true;
    const p = await mount('en', { admin: { getWebhookDeliveries: () => (fail ? boom() : of({ deliveries: [] })) } });
    await click(p, alphaOf(p).querySelector('[data-testid="webhook-log"]'));
    expect(byId(p, 'webhooks-deliveries-error'), 'a failed log read says nothing').toBeTruthy();
    expect(p.el.textContent, 'a failed log read reads as an empty one').not.toContain(p.t['webhooks.deliveries.empty']);
    fail = false;
    await click(p, byId(p, 'webhooks-deliveries-error')!.querySelector('button'));
    expect(byId(p, 'webhooks-deliveries-error')).toBeNull();
    expect(p.el.textContent).toContain(p.t['webhooks.deliveries.empty']);
  });
});

describe('the overview after a reload and for the keyboard (findings 4, 5, D1)', () => {
  it('the status select still shows the filter after a reload, and the rows agree with it', async () => {
    const p = await mount();
    const pick = async () => {
      const select = byId(p, 'webhook-status-filter') as HTMLSelectElement;
      select.value = 'failing';
      select.dispatchEvent(new Event('change'));
      await settle(p);
    };
    await pick();
    await click(p, byId(p, 'webhooks-refresh'));
    expect((byId(p, 'webhook-status-filter') as HTMLSelectElement).value, 'the select reads All while the filter hides rows').toBe('failing');
    expect(order(p)).toEqual(['beta']);
  });

  for (const lang of LANGS) {
    it(`${lang}: every focusable row has an accessible name, its endpoint and its status`, async () => {
      const p = await mount(lang);
      for (const [host, status] of [['alpha', 'active'], ['beta', 'failing'], ['gamma', 'disabled']] as const) {
        const row = rowOf(p, `${host}.example.com`)!;
        const name = row.getAttribute('aria-label') ?? '';
        expect(name, `the ${host} row has no accessible name`).toContain(`https://${host}.example.com/h`);
        expect(name, `the ${host} row's name lacks its status`).toContain(p.t[`webhooks.status.${status}`]);
      }
    });
  }

  it('a slot is reached by focus: one tab stop a strip, arrows between slots, the tooltip on focus, and Enter on it opens no editor', async () => {
    const p = await mount();
    const alpha = alphaOf(p);
    const all = slots(alpha);
    expect(all.filter(s => s.tabIndex === 0), 'a strip is not exactly one tab stop').toHaveLength(1);
    const target = slotOf(alpha, 'entity.created')!;
    expect((target.getAttribute('aria-label') ?? ''), 'a slot has no accessible name').toContain(p.t['webhooks.eventName.entity.created']);
    target.focus();
    await settle(p);
    const tip = () => (byId(p, 'webhook-slot-tip')?.textContent ?? '').replace(/\s+/g, ' ');
    expect(tip(), 'focusing a slot showed no tooltip').toContain(p.t['webhooks.eventName.entity.created']);
    target.dispatchEvent(keydown('ArrowRight'));
    await settle(p);
    expect(document.activeElement, 'ArrowRight did not move to the next slot').toBe(all[all.indexOf(target) + 1]);
    expect(tip()).toContain(p.t['webhooks.eventName.link_violation.created']);
    (document.activeElement as HTMLElement).dispatchEvent(keydown('Enter'));
    await settle(p);
    expect(editor(p), 'Enter on a slot opened the editor').toBeNull();
    (document.activeElement as HTMLElement).blur();
    await settle(p);
    expect(byId(p, 'webhook-slot-tip'), 'the tooltip stays after the slot lost focus').toBeNull();
  });

  it('de: the strip says "1 schlägt fehl" for one failing event and "0 schlagen fehl" for none', async () => {
    const p = await mount('de');
    const label = (host: string) => rowOf(p, `${host}.example.com`)!.querySelector('[data-testid="webhook-strip"]')?.getAttribute('aria-label') ?? '';
    expect(label('alpha')).toMatch(/\b1 schlägt fehl/);
    expect(label('beta')).toMatch(/\b0 schlagen fehl/);
  });
});

describe('the editor for the keyboard (findings 5, 9, L1.1 to L1.5)', () => {
  const openCreate = async (lang: Lang = 'en') => { const p = await mount(lang); await click(p, byId(p, 'webhook-create')); return p; };
  const pickerBox = (p: Awaited<ReturnType<typeof mount>>, kind: string) => byId(p, `picker-${kind}`)!.querySelector<HTMLElement>('[data-testid="picker-box"]')!;
  const popOf = (p: Awaited<ReturnType<typeof mount>>, kind: string) => byId(p, `picker-${kind}`)!.querySelector('.mp-pop');

  for (const lang of LANGS) {
    it(`${lang}: each group's select-all button names its group`, async () => {
      const p = await openCreate(lang);
      const names = [...p.el.querySelectorAll<HTMLElement>('[data-testid="group-toggle"]')].map(b => b.getAttribute('aria-label') ?? '');
      expect(names).toHaveLength(CATALOGUE.groups.length);
      expect(new Set(names).size, 'two groups share one button name').toBe(names.length);
      CATALOGUE.groups.forEach((g, i) => expect(names[i], `the ${g.id} button does not name its group`).toContain(p.t[`webhooks.eventGroup.${g.id}`]));
    });
  }

  it('a refusal to save is an alert, brought into view with the focus on it', async () => {
    const p = await openCreate();
    await click(p, byId(p, 'preset-clear'));
    await click(p, byId(p, 'webhook-save'));
    const alert = byId(p, 'webhook-refusal');
    expect(alert, 'no refusal shown').toBeTruthy();
    expect(alert!.getAttribute('role')).toBe('alert');
    expect(document.activeElement, 'the refusal was not brought into view').toBe(alert);
  });

  it('Escape in the picker\'s open list closes the list and leaves the dialog; Escape with the list closed closes the dialog', async () => {
    const p = await openCreate();
    await click(p, pickerBox(p, 'spaces'));
    expect(popOf(p, 'spaces'), 'the list did not open').toBeTruthy();
    byId(p, 'picker-spaces')!.querySelector('input[type=search]')!.dispatchEvent(keydown('Escape'));
    await settle(p);
    expect(popOf(p, 'spaces'), 'Escape in the search box left the list open').toBeNull();
    expect(editor(p), 'Escape in the search box closed the dialog').toBeTruthy();
    await click(p, pickerBox(p, 'spaces'));
    pickerBox(p, 'spaces').dispatchEvent(keydown('Escape'));
    await settle(p);
    expect(popOf(p, 'spaces'), 'Escape on the box left the list open').toBeNull();
    expect(editor(p), 'Escape on the box closed the dialog').toBeTruthy();
    pickerBox(p, 'spaces').dispatchEvent(keydown('Escape'));
    await settle(p);
    expect(editor(p), 'Escape with the list closed no longer closes the dialog').toBeNull();
  });
});

describe('the words (findings 8, L1.8)', () => {
  const FAMILIES: Record<Lang, RegExp[]> = {
    en: [/record/i, /sync/i, /network/i, /vote/i, /data.quality/i],
    de: [/Datensätze|Fakten/i, /Sync/i, /Netzwerk/i, /Abstimm/i, /Datenqualität/i],
    pl: [/rekord|fakty/i, /synchroniz/i, /sie[cć]i|sieć/i, /głosowa/i, /jako\S* danych/i],
  };
  for (const lang of LANGS) {
    it(`${lang}: the empty-state sentence names records, sync, network, vote and data-quality events`, () => {
      const body = dict(lang)['webhooks.empty.body']!;
      for (const re of FAMILIES[lang]) expect(body, `${lang} webhooks.empty.body does not match ${re}`).toMatch(re);
    });

    it(`${lang}: the "From" filter's placeholder fits its column (at most 19 characters)`, () => {
      expect(dict(lang)['webhooks.filter.from']!.length).toBeLessThanOrEqual(19);
    });
  }
});
