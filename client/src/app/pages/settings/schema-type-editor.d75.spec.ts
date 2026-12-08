/**
 * Q-775 (C3): the type editor sets every D-75 declaration, as the owner's green-lit mockup draws it (E:/TMP/Ythril/scratch/b276/mockup/r2,
 * edge pane variant 1, entity pane layout A, the RDF-off pane starting at the property schemas).
 *
 * ## What it prevents
 *
 * - Declarations writable only through the API: each control writes its state field, and load-then-save keeps every D-75 field.
 * - A contradiction found only by the server, in its English, with no field: the draft is judged by the package's own tables while it is
 *   edited, and each issue shows at the control it is about, in en, de and pl; a refused save's causes mark the same fields.
 * - An explainer as hint text under a control (the owner: "the explainer text can go to the help button").
 * - A hierarchy picker offering another kind or the type itself, or dropping a target the space no longer declares.
 * - Relation declarations shown while RDF is off, when they mean nothing (the owner: "start with property schemas").
 */
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { dictionary, LOCALES, type Locale } from '../../testing/i18n-dictionary';
import { getTranslocoModule } from '../../testing/transloco-testing';
import type { KnowledgeType, Space } from '../../core/api.types';
import { CompanionRulesService } from '../../core/companion-rules.service';
import { SchemaTypeEditorComponent } from './schema-type-editor.component';
import { of } from 'rxjs';
import { SpacesApi } from '../../core/spaces-api.service';
import { SpaceSettingsState, emptyTypeSchemaState, typeSchemaFromState, typeStateFromSchema, type TypeSchemaState } from './space-settings-state.service';

type DraftMap = Partial<Record<KnowledgeType, Record<string, TypeSchemaState>>>;
interface Mount { kt: KnowledgeType; name: string; map: DraftMap; rdfOn?: boolean; lang?: Locale; refusal?: unknown[]; beforeTables?: (el: HTMLElement) => void }

async function mount(o: Mount) {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({ imports: [SchemaTypeEditorComponent, getTranslocoModule({ translation: { en: dictionary(o.lang ?? 'en') } })] });
  const f = TestBed.createComponent(SchemaTypeEditorComponent);
  document.body.appendChild(f.nativeElement);
  f.componentRef.setInput('knowledgeType', o.kt);
  f.componentRef.setInput('draft', o.map[o.kt]![o.name]!);
  f.componentRef.setInput('typeName', o.name);
  f.componentRef.setInput('entityTypeNames', Object.keys(o.map.entity ?? {}));
  f.componentRef.setInput('typeMap', o.map);
  f.componentRef.setInput('rdfOn', o.rdfOn ?? false);
  f.componentRef.setInput('declarationRefusal', o.refusal ?? []);
  f.detectChanges();
  o.beforeTables?.(f.nativeElement as HTMLElement);
  // The tables load lazily; the editor asks for them itself, and waiting on the same single load lets the spec see them arrive.
  await (TestBed.inject(CompanionRulesService) as Partial<CompanionRulesService>).loadClosure?.();
  f.detectChanges();
  const el = f.nativeElement as HTMLElement;
  const q = <T extends Element>(sel: string): T | null => el.querySelector<T>(sel);
  const change = (sel: string, value?: string) => {
    const c = q<HTMLInputElement | HTMLSelectElement>(sel)!;
    expect(c, sel).toBeTruthy();
    if (value === undefined) (c as HTMLInputElement).click();
    else { c.value = value; c.dispatchEvent(new Event(c instanceof HTMLSelectElement ? 'change' : 'input')); }
    f.detectChanges();
  };
  return { f, el, q, change };
}

const edges = (map: Record<string, Partial<TypeSchemaState>>): DraftMap => ({
  entity: { Person: emptyTypeSchemaState(), Place: emptyTypeSchemaState() },
  edge: Object.fromEntries(Object.entries(map).map(([k, v]) => [k, emptyTypeSchemaState(v)])),
});
const fill = (text: string, p: Record<string, string>) => text.replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, n: string) => p[n] ?? `UNFILLED:${n}`);

afterEach(() => { document.body.innerHTML = ''; });

describe('the edge pane: checks at the ends, one reading dropdown, a chain checkbox (variant 1)', () => {
  it('the source-end check writes functional and the target-end check writes inverseFunctional', async () => {
    const map = edges({ owns: {} });
    const m = await mount({ kt: 'edge', name: 'owns', map });
    m.change('[data-testid="end-check-from"]');
    m.change('[data-testid="end-check-to"]');
    expect(map.edge!['owns']!.functional).toBe(true);
    expect(map.edge!['owns']!.inverseFunctional).toBe(true);
    m.change('[data-testid="end-check-to"]');
    expect(map.edge!['owns']!.inverseFunctional).toBe(false);
  });

  it('the name field shows only for "another name", and the dropdown never holds an inverse name with symmetric', async () => {
    const map = edges({ knows: { symmetric: true } });
    const m = await mount({ kt: 'edge', name: 'knows', map });
    expect(m.q<HTMLSelectElement>('[data-testid="edge-reading"]')!.value).toBe('symmetric');
    expect([...m.el.querySelectorAll('[data-testid="edge-reading"] option')].map(o => (o as HTMLOptionElement).value)).toEqual(['none', 'symmetric', 'inverseOf']);
    expect(m.q('[data-testid="edge-inverse-name"]')).toBeNull();
    m.change('[data-testid="edge-reading"]', 'inverseOf');
    m.change('[data-testid="edge-inverse-name"]', 'knownBy');
    expect(map.edge!['knows']!.inverseOf).toBe('knownBy');
    expect(map.edge!['knows']!.symmetric).not.toBe(true);
    m.change('[data-testid="edge-reading"]', 'symmetric');
    expect(map.edge!['knows']!.inverseOf).toBeUndefined();
    expect(map.edge!['knows']!.symmetric).toBe(true);
    expect(m.q('[data-testid="edge-inverse-name"]')).toBeNull();
  });

  it('the chain checkbox writes transitive', async () => {
    const map = edges({ partOf: {} });
    const m = await mount({ kt: 'edge', name: 'partOf', map });
    m.change('[data-testid="edge-transitive"]');
    expect(map.edge!['partOf']!.transitive).toBe(true);
  });

  it('every explainer sits behind its own ? button (aria-expanded, aria-controls, a distinct name), and no hint text under a control', async () => {
    const m = await mount({ kt: 'edge', name: 'owns', map: edges({ owns: {} }) });
    const pane = m.q<HTMLElement>('[data-testid="edge-pane"]')!;
    expect(pane).toBeTruthy();
    const buttons = [...pane.querySelectorAll<HTMLButtonElement>('app-help-toggle button')];
    expect(buttons.length).toBe(5);
    expect(new Set(buttons.map(b => b.getAttribute('aria-label'))).size).toBe(5);
    for (const b of buttons) {
      const box = document.getElementById(b.getAttribute('aria-controls') ?? '');
      expect(b.getAttribute('aria-expanded')).toBe('false');
      expect(box?.hidden).toBe(true);
      b.click();
      m.f.detectChanges();
      expect(b.getAttribute('aria-expanded')).toBe('true');
      expect(box?.hidden).toBe(false);
    }
    expect(pane.querySelectorAll('.sch-hint').length, 'hint text under a control of the edge pane').toBe(0);
    const en = dictionary('en');
    for (const key of ['spaces.schema.ends.functionalHint', 'spaces.schema.ends.inverseFunctionalHint', 'spaces.schema.reading.helpInverse', 'spaces.schema.reading.transitiveHelp']) {
      const holders = [...pane.querySelectorAll('*')].filter(e => e.children.length === 0 && e.textContent?.includes(en[key]!.slice(0, 30)));
      expect(holders.length, key).toBeGreaterThan(0);
      for (const h of holders) expect(h.closest('.explain'), key).not.toBeNull();
    }
  });
});

/** The mockup README's label table: each combination, the field it shows at, and the name its words fill in. */
const LABEL_TABLE: { draft: Record<string, Partial<TypeSchemaState>>; label: string; field: string; reason: string; name?: string }[] = [
  { draft: { partOf: { transitive: true, functional: true } }, label: 'partOf', field: 'transitive', reason: 'transitive-and-functional' },
  { draft: { partOf: { transitive: true, inverseFunctional: true } }, label: 'partOf', field: 'transitive', reason: 'transitive-and-inverse-functional' },
  { draft: { knows: { symmetric: true, inverseFunctional: true } }, label: 'knows', field: 'inverseFunctional', reason: 'inverse-functional-and-symmetric' },
  { draft: { knows: { symmetric: true, endpoints: { from: ['Person'], to: ['Place'] } } }, label: 'knows', field: 'symmetric', reason: 'unequal-endpoints' },
  { draft: { knows: { inverseOf: 'knows' } }, label: 'knows', field: 'inverseOf', reason: 'self', name: 'knows' },
  { draft: { owns: { inverseOf: 'holds' }, holds: {} }, label: 'owns', field: 'inverseOf', reason: 'names-a-label', name: 'holds' },
];

describe('a contradiction in the draft shows at its field while editing, in every locale', () => {
  it.each([...LOCALES])('%s: every combination of the label table at the field it names', async (lang) => {
    const dict = dictionary(lang);
    for (const row of LABEL_TABLE) {
      const m = await mount({ kt: 'edge', name: row.label, map: edges(row.draft), lang });
      const at = m.q(`[data-field="${row.field}"] .sch-msg[data-reason="${row.reason}"]`);
      expect(at, `${lang} ${row.reason} at ${row.field}`).not.toBeNull();
      expect(at!.textContent!.trim()).toBe(fill(dict[`spaces.schema.refusal.label.${row.reason}`]!, { label: row.label, name: row.name ?? '' }));
      document.body.innerHTML = '';
    }
  });

  it('a subtype loop in the draft shows at the "is a kind of" picker', async () => {
    const map: DraftMap = { entity: { Cat: emptyTypeSchemaState({ subTypeOf: ['Kitten'] }), Kitten: emptyTypeSchemaState({ subTypeOf: ['Cat'] }) } };
    const m = await mount({ kt: 'entity', name: 'Cat', map, rdfOn: true });
    expect(m.q('[data-field="subTypeOf"] .sch-msg[data-reason="cycle"]')).not.toBeNull();
  });
});

describe('the type hierarchy (layout A, RDF on)', () => {
  const map = (): DraftMap => ({
    entity: { Animal: emptyTypeSchemaState(), Cat: emptyTypeSchemaState({ subTypeOf: ['Pet'] }), Kitten: emptyTypeSchemaState() },
    fact: { Thing: emptyTypeSchemaState() },
  });

  it('three pickers, each offering same-kind types only, without the type itself; a stale target kept and marked', async () => {
    const drafts = map();
    const m = await mount({ kt: 'entity', name: 'Cat', map: drafts, rdfOn: true });
    for (const field of ['subTypeOf', 'equivalentTo', 'disjointWith']) expect(m.q(`[data-field="${field}"]`), field).not.toBeNull();
    const offered = [...m.el.querySelectorAll<HTMLOptionElement>('[data-testid="add-subTypeOf"] option')].map(o => o.value).filter(Boolean);
    expect(offered).toEqual(['Animal', 'Kitten']);
    const stale = m.q('[data-field="subTypeOf"] .chip.is-stale');
    expect(stale?.textContent).toContain('Pet');
    m.change('[data-testid="add-subTypeOf"]', 'Animal');
    expect(drafts.entity!['Cat']!.subTypeOf).toEqual(['Pet', 'Animal']);
  });

  it('the inherited block names each source and is read-only', async () => {
    const drafts: DraftMap = { entity: {
      Animal: emptyTypeSchemaState({ propertySchemas: [{ key: 'legs', s: { type: 'number', required: true }, _enumInput: '' }] }),
      Mammal: emptyTypeSchemaState({ subTypeOf: ['Animal'], propertySchemas: [{ key: 'furColor', s: { type: 'string' }, _enumInput: '' }] }),
      Feline: emptyTypeSchemaState({ propertySchemas: [{ key: 'purrs', s: { type: 'boolean' }, _enumInput: '' }] }),
      Cat: emptyTypeSchemaState({ subTypeOf: ['Mammal'], equivalentTo: ['Feline'] }),
    } };
    const m = await mount({ kt: 'entity', name: 'Cat', map: drafts, rdfOn: true });
    const block = m.q<HTMLElement>('[data-testid="inherited"]')!;
    expect(block).toBeTruthy();
    const from = (key: string) => block.querySelector(`tr[data-key="${key}"]`)?.getAttribute('data-source');
    expect([from('legs'), from('furColor'), from('purrs')]).toEqual(['Animal', 'Mammal', 'Feline']);
    expect(block.textContent).toContain('Animal');
    expect(block.querySelectorAll('input, select, textarea').length).toBe(0);
  });

  it.each([...LOCALES])('%s: with RDF off the pane holds no picker, no carried declaration and no word "RDF"', async (lang) => {
    const drafts: DraftMap = { entity: { Animal: emptyTypeSchemaState(), Place: emptyTypeSchemaState(), Cat: emptyTypeSchemaState({ subTypeOf: ['Animal'], disjointWith: ['Place'] }) } };
    const m = await mount({ kt: 'entity', name: 'Cat', map: drafts, rdfOn: false, lang });
    expect(m.q('[data-testid="type-hierarchy"]')).toBeNull();
    expect(m.q('[data-testid="inherited"]')).toBeNull();
    expect(m.el.textContent).not.toMatch(/\bRDF\b|Animal|Place/);
  });

  it('with RDF off, the save of a space whose type declares relations sends them as stored, beside the edit (final review, the weak d75 test)', () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [getTranslocoModule()],
      providers: [SpaceSettingsState, { provide: SpacesApi, useValue: { getSpaceStats: () => of({ spaceId: 'zoo', facts: 0, entities: 0, edges: 0, chrono: 0, files: 0 }) } }],
    });
    const state = TestBed.inject(SpaceSettingsState);
    state.openSettings({ id: 'zoo', label: 'Zoo', meta: { rdf: { enabled: false, base: 'https://example.org/ld/zoo/' }, typeSchemas: { entity: {
      Animal: {}, Place: {}, Cat: { subTypeOf: ['Animal'], disjointWith: ['Place'], description: 'stored' },
    } } } } as unknown as Space);
    state.typeState('entity', 'Cat').description = 'edited';
    expect(state.buildMeta().typeSchemas!.entity!['Cat']).toEqual({ description: 'edited', subTypeOf: ['Animal'], disjointWith: ['Place'] });
  });
});

describe('every refusal mark is tied to its control (final review F2, lens L4.3)', () => {
  const tied = (el: HTMLElement) => {
    const msgs = [...el.querySelectorAll<HTMLElement>('.sch-msg.err[data-reason]')];
    expect(msgs.length).toBeGreaterThan(0);
    for (const msg of msgs) {
      expect(msg.id, `a mark without an id: ${msg.textContent}`).toBeTruthy();
      expect(el.querySelector(`[aria-describedby~="${msg.id}"]`), `no control names mark ${msg.id} (${msg.getAttribute('data-reason')})`).not.toBeNull();
    }
  };

  it('an edge label: the reading, the other name, the chain and both end checks', async () => {
    const at = (field: string, reason: string) => ({ kind: 'edge', type: 'knows', field, reason });
    const refusal = [at('symmetric', 'inverse-and-symmetric'), at('transitive', 'transitive-and-functional'), at('functional', 'transitive-and-functional'),
      at('inverseFunctional', 'inverse-functional-and-symmetric'), at('inverseOf', 'self')];
    tied((await mount({ kt: 'edge', name: 'knows', map: edges({ knows: {} }), refusal })).el);
    tied((await mount({ kt: 'edge', name: 'knows', map: edges({ knows: { inverseOf: 'knows' } }), refusal })).el);
  });

  it('a type\'s hierarchy pickers', async () => {
    const m = await mount({ kt: 'entity', name: 'Cat', map: { entity: { Cat: emptyTypeSchemaState(), Animal: emptyTypeSchemaState() } }, rdfOn: true,
      refusal: [{ kind: 'entity', type: 'Cat', field: 'subTypeOf', reason: 'cycle', other: 'Animal' }, { kind: 'entity', type: 'Cat', field: 'disjointWith', reason: 'self' }] });
    tied(m.el);
  });
});

describe('the hierarchy pickers keep the keyboard and drop a mark once its field is edited', () => {
  it('a removed chip hands the focus to its picker (lens L4.2)', async () => {
    const m = await mount({ kt: 'entity', name: 'Cat', map: { entity: { Cat: emptyTypeSchemaState({ disjointWith: ['Dog'] }), Dog: emptyTypeSchemaState() } }, rdfOn: true });
    m.q<HTMLButtonElement>('[data-field="disjointWith"] .chip[data-name="Dog"] .chip-rm')!.click();
    m.f.detectChanges();
    expect(document.activeElement?.getAttribute('data-testid')).toBe('add-disjointWith');
  });

  it('a refused mark goes with the next edit of its type (final review F4)', async () => {
    const m = await mount({ kt: 'entity', name: 'Cat', map: { entity: { Cat: emptyTypeSchemaState(), Animal: emptyTypeSchemaState() } }, rdfOn: true,
      refusal: [{ kind: 'entity', type: 'Cat', field: 'subTypeOf', reason: 'cycle', other: 'Animal' }] });
    expect(m.q('[data-field="subTypeOf"] .sch-msg[data-reason="cycle"]')).not.toBeNull();
    m.change('[data-testid="add-subTypeOf"]', 'Animal');
    expect(m.q('[data-field="subTypeOf"] .sch-msg[data-reason="cycle"]'), 'the refused mark stayed after the field was edited').toBeNull();
  });

  it('says the declaration tables are loading until they arrive (lens L4.1)', async () => {
    let early: string | null | undefined;
    const m = await mount({ kt: 'entity', name: 'Cat', map: { entity: { Cat: emptyTypeSchemaState() } }, rdfOn: true,
      beforeTables: el => { early = el.querySelector('[data-testid="closure-loading"]')?.textContent?.trim(); } });
    expect(early, 'no line while the tables load').toBeTruthy();
    expect(early).toBe(dictionary('en')['spaces.schema.closureLoading']);
    expect(m.q('[data-testid="closure-loading"]')).toBeNull();
  });
});

describe('a refused save marks the field its cause names', () => {
  it('a label cause marks its control (label_declaration_refused)', async () => {
    const m = await mount({ kt: 'edge', name: 'knows', map: edges({ knows: {} }),
      refusal: [{ kind: 'edge', type: 'knows', field: 'symmetric', reason: 'inverse-and-symmetric' }] });
    expect(m.q('[data-field="symmetric"] .sch-msg[data-reason="inverse-and-symmetric"]')).not.toBeNull();
  });

  it('a relation cause marks its picker (type_relation_refused)', async () => {
    const m = await mount({ kt: 'entity', name: 'Cat', map: { entity: { Cat: emptyTypeSchemaState(), Animal: emptyTypeSchemaState() } }, rdfOn: true,
      refusal: [{ kind: 'entity', type: 'Cat', field: 'subTypeOf', reason: 'cycle', other: 'Animal' }] });
    expect(m.q('[data-field="subTypeOf"] .sch-msg[data-reason="cycle"]')?.textContent).toContain('Animal');
  });
});

describe('load, work every control, save: every D-75 field is kept', () => {
  it('an edge label, inverseFunctional included', async () => {
    const wire = { endpoints: { from: ['Person'], to: ['Place'] }, functional: false, inverseFunctional: true, inverseOf: 'ownedBy', symmetric: false, transitive: false };
    const map: DraftMap = { entity: { Person: emptyTypeSchemaState(), Place: emptyTypeSchemaState() }, edge: { owns: typeStateFromSchema(wire) } };
    const m = await mount({ kt: 'edge', name: 'owns', map });
    for (const sel of ['[data-testid="end-check-from"]', '[data-testid="end-check-to"]', '[data-testid="edge-transitive"]']) { m.change(sel); m.change(sel); }
    m.change('[data-testid="edge-reading"]', 'inverseOf');
    expect(m.q<HTMLInputElement>('[data-testid="edge-inverse-name"]')!.value).toBe('ownedBy');
    expect(typeSchemaFromState('edge', map.edge!['owns']!)).toEqual(wire);
  });

  it('an entity type\'s hierarchy', async () => {
    const wire = { subTypeOf: ['Animal'], equivalentTo: ['Feline'], disjointWith: ['Place'] };
    const map: DraftMap = { entity: { Animal: emptyTypeSchemaState(), Feline: emptyTypeSchemaState(), Place: emptyTypeSchemaState(), Dog: emptyTypeSchemaState(), Cat: typeStateFromSchema(wire) } };
    const m = await mount({ kt: 'entity', name: 'Cat', map, rdfOn: true });
    m.change('[data-testid="add-disjointWith"]', 'Dog');
    m.q<HTMLButtonElement>('[data-field="disjointWith"] .chip[data-name="Dog"] .chip-rm')!.click();
    m.f.detectChanges();
    expect(typeSchemaFromState('entity', map.entity!['Cat']!)).toEqual(wire);
  });
});
