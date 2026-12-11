/**
 * The Data model tab's phone view (Q-1060; design 3, the corrections and the vet fold): a labelled native type picker, and the selected box with
 * its neighbours drawn flat in an SVG, the selected box in the left column and its neighbours in one column to its right, the lines routed by
 * the desktop's router.
 *
 * Each case is a clause of the design:
 * - the picker lists the drawn boxes in list order (types by count then name, then the kind boxes), its values are indexes, never names (B3);
 * - a pick in the picker, and Enter or Space on a box, emit its selection (a kind box as a `record-kind`);
 * - nothing selected: the drawing says how to start and only the picker shows;
 * - the drawing is one Tab stop holding the selected box first; Up and Down move along the column; Escape leaves the selection (A9);
 * - a line selected centres on its `a` end and outlines the line and its `b` end (B5, C7);
 * - a long or non-ASCII name is cut with an ellipsis and its `<title>` holds it whole; a name is text, never markup, and never an id (B2, B3);
 * - the search's marks outline the boxes and lead the picker (C6);
 * - joins past the router's cap are said, and the shelf is counted under the drawing (A8, B12).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { getTranslocoModule } from '../../../testing/transloco-testing';
import type { ErModel } from '../../../core/er-model.types';
import { kindWordKey } from '../../../core/graph-cloud/record-kinds';
import { kindId, sceneModelOf, type SceneModel } from './er-scene-model';
import { linePairs, type Selection } from './selection';
import { listOrderOf } from './scene-geometry';
import { recordKindOfBox } from './categories';
import { PhoneViewComponent } from './phone-view.component';
import { yflowsErModel } from './er-model.fixture';
import { routeStepsProvider, syncRouteSteps } from './route-steps-harness';

const WORDS: Record<string, string> = {
  'brain.dataModel.phone.picker': 'Type',
  'brain.dataModel.phone.pickerNone': 'Choose a type',
  'brain.dataModel.phone.empty': 'Pick a type to see it with its neighbours',
  'brain.dataModel.phone.keys': 'Boxes: Up and Down move, Enter picks',
  'brain.dataModel.phone.matches': 'Matches',
  'brain.dataModel.phone.unrouted.one': '{{count}} line not drawn',
  'brain.dataModel.phone.unrouted.other': '{{count}} lines not drawn',
  'brain.dataModel.shelf': 'With no records or joins ({{count}})',
  'brain.dataModel.records.one': '{{name}}, {{count}} record',
  'brain.dataModel.records.other': '{{name}}, {{count}} records',
  [kindWordKey('fact')]: 'Memories',
  [kindWordKey('chrono')]: 'Chrono',
  [kindWordKey('file')]: 'Files',
};

const t = (type: string, count: number, declared = true) => ({ type, count, declared, properties: [], linkedFrom: { facts: 0, chrono: 0, files: 0 } });
const er = (entityTypes: ErModel['entityTypes'], relationships: [string, string][]): ErModel => ({
  spaceId: 's', danglingEdges: 0, truncated: null, totals: { entities: 0, edges: 0 }, entityTypes,
  relationships: relationships.map(([from, to]) => ({ from, to, label: 'joins', count: 1 })),
});

interface Mounted { fixture: ComponentFixture<PhoneViewComponent>; el: HTMLElement; picks: Selection[]; leaves: number[] }

function mount(scene: SceneModel, selection: Selection | null = null, marked: ReadonlySet<string> = new Set(), current: string | null = null): Mounted {
  TestBed.configureTestingModule({ imports: [PhoneViewComponent, getTranslocoModule({ translation: { en: WORDS } })], providers: [routeStepsProvider(syncRouteSteps)] });
  const fixture = TestBed.createComponent(PhoneViewComponent);
  fixture.componentRef.setInput('shown', scene);
  fixture.componentRef.setInput('selection', selection);
  fixture.componentRef.setInput('marked', marked);
  fixture.componentRef.setInput('current', current);
  const picks: Selection[] = [], leaves: number[] = [];
  fixture.componentInstance.pick.subscribe((s) => picks.push(s));
  fixture.componentInstance.leave.subscribe(() => leaves.push(1));
  const el = fixture.nativeElement as HTMLElement;
  document.body.appendChild(el);
  fixture.detectChanges();
  return { fixture, el, picks, leaves };
}

/** A box's name as a reader sees it: a type by its name, a kind box by its word. */
const wordOf = (scene: SceneModel, id: string): string => { const k = scene.nodes.find((n) => n.id === id)?.kindKey; return k ? WORDS[kindWordKey(recordKindOfBox(k))]! : id; };
const yflows = (): SceneModel => sceneModelOf(yflowsErModel());
const boxes = (el: HTMLElement): SVGGElement[] => [...el.querySelectorAll<SVGGElement>('svg.pv-drawing g.pv-box')];
const nameOf = (g: Element): string => g.querySelector('title')?.textContent ?? '';
const key = (target: Element, k: string): KeyboardEvent => { const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }); target.dispatchEvent(e); return e; };

describe('the Data model phone view (Q-1060)', () => {
  afterEach(() => { document.body.innerHTML = ''; TestBed.resetTestingModule(); });

  it('the picker is a labelled native select listing every drawn box in list order, a kind box by its word, its values indexes', () => {
    const scene = yflows();
    const { el } = mount(scene);
    const select = el.querySelector<HTMLSelectElement>('label.pv-picker select.pv-select')!;
    expect(select, 'no labelled select').toBeTruthy();
    expect(el.querySelector('label.pv-picker')!.textContent).toContain('Type');
    const opts = [...select.querySelectorAll('option')];
    expect(opts[0]!.textContent!.trim()).toBe('Choose a type');
    const listed = opts.slice(1).map((o) => o.textContent!.trim());
    const order = listOrderOf(scene).map((n) => wordOf(scene, n.id));
    expect(listed).toEqual(order);
    expect(opts.slice(1).every((o, i) => o.value === String(i)), 'an option value is not its index').toBe(true);
  });

  it('a pick in the picker emits the type, or a kind box as a record-kind', () => {
    const scene = yflows();
    const { el, picks } = mount(scene);
    const select = el.querySelector<HTMLSelectElement>('select.pv-select')!;
    const order = listOrderOf(scene);
    const typeAt = order.findIndex((n) => n.kind === 'type'), kindAt = order.findIndex((n) => n.kind === 'kind');
    select.value = String(typeAt); select.dispatchEvent(new Event('change'));
    select.value = String(kindAt); select.dispatchEvent(new Event('change'));
    expect(picks).toEqual([{ kind: 'type', id: order[typeAt]!.id }, { kind: 'record-kind', key: order[kindAt]!.kindKey }]);
  });

  it('with nothing selected the drawing says how to start, and no box is drawn', () => {
    const { el } = mount(yflows());
    expect(el.querySelector('.pv-empty')!.textContent).toContain('Pick a type to see it with its neighbours');
    expect(el.querySelector('svg.pv-drawing')).toBeNull();
  });

  it('a selected type is drawn first with aria-current, its neighbours after it in list order, one line per routed join', () => {
    const scene = yflows(), name = 'Phase';
    const { el } = mount(scene, { kind: 'type', id: name });
    const gs = boxes(el);
    expect(nameOf(gs[0]!)).toBe(name);
    expect(gs[0]!.getAttribute('aria-current')).toBe('true');
    expect(gs.slice(1).every((g) => g.getAttribute('aria-current') === null)).toBe(true);
    const nbs = new Set(linePairs(scene).filter(([a, b]) => a === name || b === name).map(([a, b]) => (a === name ? b : a)));
    const expected = listOrderOf(scene).map((n) => n.id).filter((id) => nbs.has(id));
    expect(gs.slice(1).map(nameOf)).toEqual(expected.map((id) => wordOf(scene, id)));
    expect(el.querySelectorAll('polyline.pv-line').length).toBeGreaterThanOrEqual(nbs.size);
    const vb = el.querySelector('svg.pv-drawing')!.getAttribute('viewBox')!.split(' ').map(Number);
    expect(vb).toHaveLength(4);
    expect(vb[2]).toBeGreaterThan(0);
    expect(el.querySelector('g.pv-lines')!.getAttribute('aria-hidden')).toBe('true');
  });

  it('a selected kind box is the centre', () => {
    const { el } = mount(yflows(), { kind: 'record-kind', key: 'facts' });
    expect(nameOf(boxes(el)[0]!)).toBe('Memories');
    expect(boxes(el)[0]!.classList.contains('kindbox')).toBe(true);
  });

  it('a selected line centres on its a end, outlines its b end, and draws the line in the accent', () => {
    const scene = yflows(), pair = scene.pairs.find((p) => !p.self && !p.link)!;
    const { el } = mount(scene, { kind: 'pair', key: pair.key, a: pair.a, b: pair.b });
    const gs = boxes(el);
    expect(nameOf(gs[0]!)).toBe(pair.a);
    const bEnd = gs.find((g) => nameOf(g) === pair.b)!;
    expect(bEnd.classList.contains('end')).toBe(true);
    const focused = [...el.querySelectorAll('polyline.pv-line.focused')];
    expect(focused).toHaveLength(1);
  });

  it('the drawing is one Tab stop on the selected box; Down and Up move the stop and the focus along the column', () => {
    const { el } = mount(yflows(), { kind: 'type', id: 'Phase' });
    const gs = boxes(el);
    expect(gs.filter((g) => g.getAttribute('tabindex') === '0')).toEqual([gs[0]]);
    expect(el.querySelector('svg.pv-drawing')!.getAttribute('role')).toBe('group');
    gs[0]!.focus();
    key(gs[0]!, 'ArrowDown');
    expect(document.activeElement).toBe(boxes(el)[1]);
    key(boxes(el)[1]!, 'ArrowDown');
    expect(document.activeElement).toBe(boxes(el)[2]);
    key(boxes(el)[2]!, 'ArrowUp');
    expect(document.activeElement).toBe(boxes(el)[1]);
    expect(boxes(el).filter((g) => g.getAttribute('tabindex') === '0')).toEqual([boxes(el)[1]]);
  });

  it('Enter or Space on a box picks it; Escape leaves the selection', () => {
    const { el, picks, leaves } = mount(yflows(), { kind: 'type', id: 'Phase' });
    const nb = boxes(el)[1]!, name = nameOf(nb);
    expect(key(nb, 'Enter').defaultPrevented).toBe(true);
    key(nb, ' ');
    expect(picks).toEqual([{ kind: 'type', id: name }, { kind: 'type', id: name }]);
    key(nb, 'Escape');
    expect(leaves).toHaveLength(1);
  });

  it('focusBox puts the focus on the box of an id', () => {
    const { fixture, el } = mount(yflows(), { kind: 'type', id: 'Phase' });
    const target = boxes(el)[2]!;
    fixture.componentInstance.focusBox(nameOf(target));
    expect(document.activeElement).toBe(target);
  });

  it('a long or non-ASCII name is cut with an ellipsis, its title whole; a name is text, never markup or an id', () => {
    const long = 'A'.repeat(60), wide = 'Żółć-ĘĄŚ-über-Straße-naïve-東京-数据模型-Ωμέγα', quoted = 'a"b]', markup = '<b>x</b>';
    const scene = sceneModelOf(er([t(long, 3), t(wide, 2), t(quoted, 1), t(markup, 1)], [[long, wide], [long, quoted], [long, markup]]));
    const { el } = mount(scene, { kind: 'type', id: long });
    const gs = boxes(el), byTitle = (n: string) => gs.find((g) => nameOf(g) === n)!;
    for (const n of [long, wide]) {
      const shown = byTitle(n).querySelector('text.pv-name')!.textContent!;
      expect(shown.endsWith('…'), `${n} is not cut`).toBe(true);
      expect(Array.from(shown).length).toBeLessThan(Array.from(n).length);
    }
    expect(byTitle(markup).querySelector('text.pv-name')!.textContent).toBe(markup);
    expect(byTitle(markup).querySelector('b')).toBeNull();
    expect(byTitle(quoted)).toBeTruthy();
    const ids = [...el.querySelectorAll('[id]')].map((x) => x.id);
    for (const n of [long, wide, quoted, markup]) expect(ids.some((id) => id.includes(n)), `an id holds ${n}`).toBe(false);
    const values = [...el.querySelectorAll('option')].map((o) => o.value);
    for (const n of [quoted, markup]) expect(values).not.toContain(n);
  });

  it('the search marks outline their boxes, the current hit more, and lead the picker in a group of their own', () => {
    const { el } = mount(yflows(), { kind: 'type', id: 'Phase' }, new Set(['Phase', 'Gate']), 'Gate');
    const gs = boxes(el);
    const gate = gs.find((g) => nameOf(g) === 'Gate')!;
    expect(gs[0]!.classList.contains('hit')).toBe(true);
    expect(gate.classList.contains('hit-current')).toBe(true);
    const group = el.querySelector('select.pv-select optgroup')!;
    expect(group.getAttribute('label')).toBe('Matches');
    expect([...group.querySelectorAll('option')].map((o) => o.textContent!.trim()).sort()).toEqual(['Gate', 'Phase']);
  });

  it('a kind of record that is drawn is dashed in its colour, an undeclared type dashed amber', () => {
    const scene = sceneModelOf({ ...er([t('Hub', 4), t('Raw', 1, false)], [['Hub', 'Raw']]), entityTypes: [{ ...t('Hub', 4), linkedFrom: { facts: 2, chrono: 0, files: 0 } }, t('Raw', 1, false)] });
    const { el } = mount(scene, { kind: 'type', id: 'Hub' });
    const gs = boxes(el);
    expect(gs.find((g) => nameOf(g) === 'Raw')!.classList.contains('undeclared')).toBe(true);
    const kind = gs.find((g) => g.classList.contains('kindbox'))!;
    expect(kind.getAttribute('style') ?? '').toContain('--kc');
    expect(el.querySelector('polyline.pv-line[data-link="facts"]')).toBeTruthy();
  });

  it('"Choose a type" picked while a type is selected leaves the selection, once; with nothing selected it asks nothing (review 1060 #1)', () => {
    const chosen = mount(yflows(), { kind: 'type', id: 'Phase' });
    const select = chosen.el.querySelector<HTMLSelectElement>('select.pv-select')!;
    select.value = ''; select.dispatchEvent(new Event('change'));
    expect(chosen.leaves, 'the none option left the selection standing while the picker says none').toHaveLength(1);
    expect(chosen.picks).toEqual([]);
    TestBed.resetTestingModule(); document.body.innerHTML = '';
    const none = mount(yflows());
    const empty = none.el.querySelector<HTMLSelectElement>('select.pv-select')!;
    empty.value = ''; empty.dispatchEvent(new Event('change'));
    expect(none.leaves).toEqual([]);
  });

  it('each card\'s words stand in a nested svg the size of the card less its inset, with no id, so no glyph width draws past the card (review 1060 #2)', () => {
    const wide = '東京数据模型東京数据模型東京数据模型', quoted = 'a"b]';
    const scene = sceneModelOf(er([t(wide, 3), t(quoted, 1)], [[wide, quoted]]));
    const { el } = mount(scene, { kind: 'type', id: wide });
    for (const g of boxes(el)) {
      const rect = g.querySelector('rect.pv-rect')!, clip = g.querySelector('svg.pv-clip');
      expect(clip, `${nameOf(g)}: its words are not clipped to the card`).not.toBeNull();
      expect(clip!.querySelector('text.pv-name'), `${nameOf(g)}: the name stands outside the clip`).not.toBeNull();
      expect(clip!.querySelector('text.pv-count'), `${nameOf(g)}: the count stands outside the clip`).not.toBeNull();
      const n = (e: Element, a: string): number => Number(e.getAttribute(a));
      expect(n(clip!, 'x')).toBeGreaterThanOrEqual(n(rect, 'x'));
      expect(n(clip!, 'x') + n(clip!, 'width')).toBeLessThanOrEqual(n(rect, 'x') + n(rect, 'width'));
      expect(n(clip!, 'y')).toBeGreaterThanOrEqual(n(rect, 'y'));
      expect(n(clip!, 'y') + n(clip!, 'height')).toBeLessThanOrEqual(n(rect, 'y') + n(rect, 'height'));
    }
    expect([...el.querySelectorAll('[id], [clip-path]')], 'a clip built an id or a url(#…)').toEqual([]);
    // a wide glyph counts twice: eighteen CJK characters are cut where eighteen Latin ones would not be
    const shown = boxes(el).find((g) => nameOf(g) === wide)!.querySelector('text.pv-name')!.textContent!;
    expect(shown.endsWith('…')).toBe(true);
    expect(Array.from(shown).length, 'a wide name is cut by the Latin budget').toBeLessThanOrEqual(9);
  });

  it('Enter on a neighbour: once the parent selects it, the focus is on its box, now first in the column, not on the body (review 1060, unproven)', () => {
    const { fixture, el, picks } = mount(yflows(), { kind: 'type', id: 'Phase' });
    const nb = boxes(el)[1]!, name = nameOf(nb);
    nb.focus();
    key(nb, 'Enter');
    fixture.componentRef.setInput('selection', picks.at(-1)!);
    fixture.detectChanges();
    expect(nameOf(boxes(el)[0]!)).toBe(name);
    expect(document.activeElement, 'the focus fell off the drawing when the picked box moved').toBe(boxes(el)[0]);
  });

  it('every line\'s count stands inside the viewBox, so a label on the right-most piece is not cut (review 1060, unproven)', () => {
    /** 11 px monospace: a digit is about 0.6 em wide; half a line of 11 px above and below the middle. */
    const DIGIT = 11 * 0.6, HALF_LINE = 11 / 2;
    const scene = yflows();
    for (const n of listOrderOf(scene).filter((x) => x.kind === 'type')) {
      const { el } = mount(scene, { kind: 'type', id: n.id });
      const [x, y, w, h] = el.querySelector('svg.pv-drawing')!.getAttribute('viewBox')!.split(' ').map(Number) as [number, number, number, number];
      for (const l of el.querySelectorAll('text.pv-lbl')) {
        const lx = Number(l.getAttribute('x')), ly = Number(l.getAttribute('y')), half = (Array.from(l.textContent!).length * DIGIT) / 2;
        expect(lx - half >= x && lx + half <= x + w, `${n.id}: the count ${l.textContent} at x ${lx} runs past the drawing [${x}, ${x + w}]`).toBe(true);
        expect(ly - HALF_LINE >= y && ly + HALF_LINE <= y + h, `${n.id}: the count ${l.textContent} at y ${ly} runs past the drawing`).toBe(true);
      }
      TestBed.resetTestingModule(); document.body.innerHTML = '';
    }
  });

  it('joins past the router\'s cap are said under the drawing, and the shelf is counted', () => {
    const names = ['Hub', ...Array.from({ length: 30 }, (_, i) => `T${i}`)];
    const rel: [string, string][] = [];
    for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) rel.push([names[i]!, names[j]!]);
    const scene = sceneModelOf(er([...names.map((n) => t(n, 1)), t('Lonely', 0)], rel));
    const { el } = mount(scene, { kind: 'type', id: 'Hub' });
    const unrouted = rel.length - 300;
    expect(el.querySelector('.pv-unrouted')!.textContent).toContain(`${unrouted} lines not drawn`);
    // Lonely and the three kinds no record links from
    expect(el.querySelector('.pv-shelf')!.textContent).toContain('(4)');
    expect(scene.shelf).toContain(kindId('chrono'));
  });
});

/** One CSS rule of the component's styles: a selector list, its declarations, and whether it sits in the `forced-colors` block. */
interface Rule { readonly selectors: readonly string[]; readonly decls: ReadonlyMap<string, string>; readonly forced: boolean; readonly order: number }

/** The component's styles as rules in source order (comments gone; `@media (forced-colors: active)` flagged, no other block is nested). */
function styleRules(): Rule[] {
  // the compiled styles carry the component's encapsulation attributes, `[_ngcontent-%COMP%]`: they are the same on every rule
  const css = (PhoneViewComponent as unknown as { ɵcmp: { styles: string[] } }).ɵcmp.styles.join('\n').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\[_ng(?:content|host)-%COMP%\]/g, '');
  const out: Rule[] = [];
  const walk = (text: string, forced: boolean): void => {
    let i = 0;
    while (i < text.length) {
      const open = text.indexOf('{', i);
      if (open < 0) break;
      let depth = 1, j = open + 1;
      for (; j < text.length && depth; j++) depth += text[j] === '{' ? 1 : text[j] === '}' ? -1 : 0;
      const head = text.slice(i, open).trim(), body = text.slice(open + 1, j - 1);
      if (head.startsWith('@media')) walk(body, forced || /forced-colors\s*:\s*active/.test(head));
      else {
        const decls = new Map(body.split(';').map((d) => d.split(/:(.*)/s)).filter((p) => p[1] !== undefined).map((p) => [p[0]!.trim(), p[1]!.trim()] as const));
        out.push({ selectors: head.split(',').map((s) => s.trim()), decls, forced, order: out.length });
      }
      i = j;
    }
  };
  walk(css, false);
  return out;
}

/** A selector's specificity as one number: ids, then classes, attributes and pseudo-classes, then element names. */
function specificity(selector: string): number {
  const ids = (selector.match(/#[\w-]+/g) ?? []).length;
  const classes = (selector.match(/\.[\w-]+|\[[^\]]*\]|:(?!:)[\w-]+(?:\([^)]*\))?/g) ?? []).length;
  const types = (selector.replace(/#[\w-]+|\.[\w-]+|\[[^\]]*\]|:{1,2}[\w-]+(?:\([^)]*\))?/g, ' ').match(/[a-zA-Z][\w-]*/g) ?? []).length;
  return ids * 1_000_000 + classes * 1_000 + types;
}

/**
 * The declaration that wins `prop` on the `.pv-rect` of a box with `classes`, focus-visible or not, by specificity and then by source order:
 * jsdom applies no cascade, so the winner is worked out from the component's own rules. `:focus-visible` is matched as a class on the box.
 */
function winning(rules: readonly Rule[], classes: readonly string[], focused: boolean, prop: string, forcedColors: boolean): { selector: string; value: string } | null {
  const g = document.createElement('g');
  g.className = ['pv-box', ...classes, ...(focused ? ['is-focused'] : [])].join(' ');
  const rect = document.createElement('rect');
  rect.className = 'pv-rect';
  g.appendChild(rect);
  let best: { selector: string; value: string; rank: number } | null = null;
  for (const r of rules) {
    if (r.forced && !forcedColors) continue;
    const value = r.decls.get(prop);
    if (value === undefined) continue;
    for (const selector of r.selectors) {
      let hit = false;
      try { hit = rect.matches(selector.replace(/:focus-visible/g, '.is-focused')); } catch { /* :host and the like match no box */ }
      const rank = specificity(selector) * 10_000 + r.order;
      if (hit && (!best || rank > best.rank)) best = { selector, value, rank };
    }
  }
  return best && { selector: best.selector, value: best.value };
}

describe('the focus ring of a box shows in every state (Q-1060, lens B1)', () => {
  const STATES: readonly (readonly string[])[] = [[], ['sel'], ['end'], ['sel', 'end'], ['undeclared'], ['endpoint'], ['kindbox'], ['sel', 'kindbox']];
  const width = (w: { value: string } | null): number => Number.parseFloat(w?.value ?? 'NaN');

  it('the :focus-visible rule wins stroke, stroke-width and the dashes over the selected, end, undeclared and kind box rules, with forced colours on and off', () => {
    const rules = styleRules();
    expect(rules.some((r) => r.forced), 'the styles hold no forced-colors block').toBe(true);
    for (const forced of [false, true]) {
      for (const state of STATES) {
        const name = `${state.join('+') || 'plain'}${forced ? ', forced colours' : ''}`;
        for (const prop of ['stroke', 'stroke-width', 'stroke-dasharray']) {
          const w = winning(rules, state, true, prop, forced);
          expect(w?.selector, `${name}: ${prop} is not decided by the focus rule`).toContain(':focus-visible');
        }
      }
    }
  });

  it('a box is drawn thicker focused than unfocused, whatever else it is', () => {
    const rules = styleRules();
    for (const state of STATES) {
      const before = width(winning(rules, state, false, 'stroke-width', false)), after = width(winning(rules, state, true, 'stroke-width', false));
      expect(after, `${state.join('+') || 'plain'}: focused ${after}, unfocused ${before}`).toBeGreaterThan(before);
    }
  });
});
