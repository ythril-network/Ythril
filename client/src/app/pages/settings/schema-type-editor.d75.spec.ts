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
interface Mount {
  kt: KnowledgeType; name: string; map: DraftMap; rdfOn?: boolean; lang?: Locale; refusal?: unknown[]; beforeTables?: (el: HTMLElement) => void;
  /** The edge types the space's network layers declare. */
  layerEdges?: Record<string, unknown>;
}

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
  if (o.layerEdges) f.componentRef.setInput('layerEdges', o.layerEdges);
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
    // Each explainer of the pane, the label hierarchy group's among them (S2).
    expect(buttons.length).toBe(6);
    expect(new Set(buttons.map(b => b.getAttribute('aria-label'))).size).toBe(6);
    expect(pane.querySelectorAll('[data-testid="label-hierarchy"] app-help-toggle button').length, 'the label hierarchy group has one help toggle').toBe(1);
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

/**
 * Q-778 (design i, A10): the edge label's declarations gain a group "Label hierarchy" after the reading group, with two chip pickers
 * (`subLabelOf`: sub-label of, `equivalentLabel`: equivalent to) offering the OTHER edge labels, and a read-only "Also read as" line from the
 * hierarchy's reading. Its words are keys of its own (`spaces.schema.labelHierarchy.*`), never the type hierarchy's.
 *
 * ## What it prevents
 *
 * - A label hierarchy declarable only through the API (the editor had no control for it).
 * - A picker offering the label itself, a name already picked, or a type of another kind; a stale target dropped rather than kept and marked.
 * - The type hierarchy's words ("Type hierarchy", "Is a kind of") shown over a label picker, in any locale.
 * - A removed chip that leaves the keyboard on the page (lens L4.2), as the type pickers hand the focus back.
 */
describe('the label hierarchy group of an edge label (Q-778)', () => {
  const FIELDS = ['subLabelOf', 'equivalentLabel'] as const;
  const labelMap = (over: Record<string, Partial<TypeSchemaState>> = {}): DraftMap => edges({
    relatedTo: {}, owns: {}, holds: {}, knows: {}, ...over,
  });
  const groupOf = (m: { q: <T extends Element>(sel: string) => T | null }) => {
    const group = m.q<HTMLElement>('[data-testid="label-hierarchy"]');
    expect(group, 'no group named for the label hierarchy').not.toBeNull();
    return group!;
  };

  it('shows the group after the reading group, with both pickers, on an edge label and on no other kind', async () => {
    const m = await mount({ kt: 'edge', name: 'owns', map: labelMap() });
    const group = groupOf(m);
    for (const f of FIELDS) expect(group.querySelector(`[data-field="${f}"] [data-testid="add-${f}"]`), f).not.toBeNull();
    const reading = m.q<HTMLElement>('[data-testid="edge-reading"]')!;
    expect(reading.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING, 'the group comes after the reading group').toBeTruthy();
    const ent = await mount({ kt: 'entity', name: 'Person', map: labelMap(), rdfOn: true });
    expect(ent.q('[data-testid="label-hierarchy"]')).toBeNull();
    for (const f of FIELDS) expect(ent.q(`[data-field="${f}"]`), f).toBeNull();
  });

  it('the group is shown with RDF off too: a label hierarchy acts at traversal, which is no RDF read', async () => {
    const m = await mount({ kt: 'edge', name: 'owns', map: labelMap(), rdfOn: false });
    groupOf(m);
  });

  it('each picker offers the other edge labels only, sorted, never the label itself, one already picked, or an entity type', async () => {
    const map = labelMap({ owns: { subLabelOf: ['relatedTo'], equivalentLabel: ['holds'] } });
    const m = await mount({ kt: 'edge', name: 'owns', map });
    const offered = (f: string) => [...m.el.querySelectorAll<HTMLOptionElement>(`[data-testid="add-${f}"] option`)].map(o => o.value).filter(Boolean);
    expect(offered('subLabelOf')).toEqual(['holds', 'knows']);
    expect(offered('equivalentLabel')).toEqual(['knows', 'relatedTo']);
    for (const f of FIELDS) expect(offered(f), `${f} offers an entity type`).not.toContain('Person');
  });

  it('choosing a label writes subLabelOf, and equivalentLabel, into the edited schema, once each; removing a chip takes it out', async () => {
    const map = labelMap();
    const m = await mount({ kt: 'edge', name: 'owns', map });
    m.change('[data-testid="add-subLabelOf"]', 'relatedTo');
    m.change('[data-testid="add-equivalentLabel"]', 'holds');
    m.change('[data-testid="add-subLabelOf"]', 'knows');
    const st = map.edge!['owns'] as unknown as { subLabelOf?: string[]; equivalentLabel?: string[] };
    expect(st.subLabelOf).toEqual(['relatedTo', 'knows']);
    expect(st.equivalentLabel).toEqual(['holds']);
    expect(typeSchemaFromState('edge', map.edge!['owns']!)).toEqual({ subLabelOf: ['relatedTo', 'knows'], equivalentLabel: ['holds'] });
    m.q<HTMLButtonElement>('[data-field="subLabelOf"] .chip[data-name="relatedTo"] .chip-rm')!.click();
    m.f.detectChanges();
    expect(st.subLabelOf).toEqual(['knows']);
    m.q<HTMLButtonElement>('[data-field="subLabelOf"] .chip[data-name="knows"] .chip-rm')!.click();
    m.f.detectChanges();
    expect(typeSchemaFromState('edge', map.edge!['owns']!), 'an emptied list is not sent').toEqual({ equivalentLabel: ['holds'] });
  });

  it('a target the space no longer declares stays in its list, marked as stale, and is not offered', async () => {
    const m = await mount({ kt: 'edge', name: 'owns', map: labelMap({ owns: { subLabelOf: ['gone'] } }) });
    expect(m.q('[data-field="subLabelOf"] .chip.is-stale')?.textContent).toContain('gone');
    const offered = [...m.el.querySelectorAll<HTMLOptionElement>('[data-testid="add-subLabelOf"] option')].map(o => o.value);
    expect(offered).not.toContain('gone');
  });

  it('a removed chip hands the focus to its picker, in both fields (lens L4.2)', async () => {
    for (const f of FIELDS) {
      const m = await mount({ kt: 'edge', name: 'owns', map: labelMap({ owns: { [f]: ['holds'] } }) });
      m.q<HTMLButtonElement>(`[data-field="${f}"] .chip[data-name="holds"] .chip-rm`)!.click();
      m.f.detectChanges();
      expect(document.activeElement?.getAttribute('data-testid'), f).toBe(`add-${f}`);
      document.body.innerHTML = '';
    }
  });

  it('a refused mark at either field shows there, tied to its picker by aria-describedby', async () => {
    const at = (field: string, reason: string, other: string) => ({ kind: 'edge', type: 'owns', field, reason, other });
    const m = await mount({ kt: 'edge', name: 'owns', map: labelMap({ owns: { subLabelOf: ['relatedTo'], equivalentLabel: ['holds'] } }),
      refusal: [at('subLabelOf', 'sub-label-cycle', 'relatedTo'), at('equivalentLabel', 'equivalent-reads-differently', 'holds')] });
    for (const [f, reason] of [['subLabelOf', 'sub-label-cycle'], ['equivalentLabel', 'equivalent-reads-differently']]) {
      const msg = m.q<HTMLElement>(`[data-field="${f}"] .sch-msg[data-reason="${reason}"]`);
      expect(msg, `${f} ${reason}`).not.toBeNull();
      expect(msg!.id).toBeTruthy();
      expect(m.q(`[aria-describedby~="${msg!.id}"]`), `no control names the mark at ${f}`).not.toBeNull();
    }
  });

  it('"Also read as" lists the labels the hierarchy reads with this one, without the label itself, and is read-only', async () => {
    const map = labelMap({ owns: { subLabelOf: ['relatedTo'] }, holds: { subLabelOf: ['owns'] }, knows: { equivalentLabel: ['relatedTo'] } });
    const m = await mount({ kt: 'edge', name: 'relatedTo', map });
    groupOf(m);
    const line = m.q<HTMLElement>('[data-testid="label-also-read-as"]');
    expect(line, 'no line for a label with sub-labels and an equivalent').not.toBeNull();
    const text = line!.textContent!;
    for (const n of ['holds', 'knows', 'owns']) expect(text, n).toContain(n);
    expect(text, 'the label itself is not "also" read').not.toContain('relatedTo');
    expect(line!.querySelectorAll('input, select, textarea, button').length).toBe(0);
  });

  it('"Also read as" names no other label for a label that reads only itself, or sits in a ring of the draft', async () => {
    // The line is drawn only for a label that reads another, so each case is held against one that does (the same mount, the same tables): an
    // absent line must mean "nothing to say", never "the tables did not load".
    const lineOf = (m: { q: <T extends Element>(sel: string) => T | null }) => m.q<HTMLElement>('[data-testid="label-also-read-as"]');
    const reads = await mount({ kt: 'edge', name: 'relatedTo', map: labelMap({ knows: { subLabelOf: ['relatedTo'] } }) });
    groupOf(reads);
    expect(lineOf(reads), 'the control: a label with a sub-label has the line').not.toBeNull();
    expect(lineOf(reads)!.textContent).toContain('knows');
    const alone = await mount({ kt: 'edge', name: 'relatedTo', map: labelMap() });
    groupOf(alone);
    expect(lineOf(alone), 'a label that reads only itself has no line').toBeNull();
    const ring = await mount({ kt: 'edge', name: 'owns', map: labelMap({ owns: { subLabelOf: ['holds'] }, holds: { subLabelOf: ['owns'] } }) });
    groupOf(ring);
    expect(lineOf(ring), 'a ring reads each label as itself: no line').toBeNull();
    const beside = await mount({ kt: 'edge', name: 'relatedTo', map: labelMap({ knows: { subLabelOf: ['relatedTo'] }, owns: { subLabelOf: ['holds'] }, holds: { subLabelOf: ['owns'] } }) });
    groupOf(beside);
    const text = lineOf(beside)?.textContent ?? '';
    expect(text, 'a ring beside the label does not hide what it reads').toContain('knows');
    for (const n of ['owns', 'holds']) expect(text, `${n} sits in a ring and is read as itself only`).not.toContain(n);
  });

  it.each([...LOCALES])('%s: the group\'s words are its own keys, never the type hierarchy\'s, and are translated', async (lang) => {
    const dict = dictionary(lang);
    const own = Object.keys(dictionary('en')).filter(k => k.startsWith('spaces.schema.labelHierarchy.'));
    expect(own.length, 'no keys of the group\'s own').toBeGreaterThanOrEqual(4);
    for (const k of own) expect(dict[k]?.trim(), `${lang} ${k}`).toBeTruthy();
    const m = await mount({ kt: 'edge', name: 'owns', map: labelMap({ owns: { subLabelOf: ['relatedTo'] } }), lang });
    const text = groupOf(m).textContent!;
    for (const k of ['spaces.schema.hierarchy.title', 'spaces.schema.hierarchy.subTypeOf', 'spaces.schema.hierarchy.equivalentTo', 'spaces.schema.hierarchy.disjointWith', 'spaces.schema.hierarchy.add']) {
      expect(text, `${lang}: the type hierarchy's ${k} shown in the label group`).not.toContain(dict[k]!);
    }
    expect(text).toContain(dict['spaces.schema.labelHierarchy.title']!);
    expect(text).not.toMatch(/\bRDF\b/);
  });

  it('en: the group is titled "Label hierarchy" and its pickers say "sub-label of" and "equivalent to"', () => {
    const en = dictionary('en');
    expect(en['spaces.schema.labelHierarchy.title']).toBe('Label hierarchy');
    expect(en['spaces.schema.labelHierarchy.subLabelOf']).toMatch(/sub-label of/i);
    expect(en['spaces.schema.labelHierarchy.equivalentLabel']).toMatch(/equivalent to/i);
    expect(en['spaces.schema.labelHierarchy.alsoReadAs']).toMatch(/also read as/i);
  });
});

/**
 * Q-778 (final review C1-C4, T2): the editor judges a label hierarchy as the save does, so a mark shown is a mark the save would give and a label
 * the save accepts is none.
 *
 * ## What it prevents
 *
 * - C1: a server-written label (`supersedes`) offered as a parent and shown with no mark, then refused by the save.
 * - C2: an own sub-label of a label only a network layer holds shown as a deleted label with a missing-label mark, though the save accepts it;
 *   the "Also read as" line leaving the layer's label out.
 * - C3: the words at the partner of a functional label telling the user to untick a box that label does not have.
 * - C4: two marks at one field with the same reason (one per sub-label) keyed alike, so one is dropped or the list warns.
 * - T2: a sub-label whose end is a subtype of the parent's end marked outside it, because the editor read the entity hierarchy only with RDF on.
 * - T3: the same mark at an end the save keeps, because the entity types inherit more than the limit and so no type is read as lying below another.
 */
describe('the label hierarchy is judged as the save judges it (Q-778 final review)', () => {
  const edgeMap = (labels: Record<string, Partial<TypeSchemaState>>, entity: Record<string, Partial<TypeSchemaState>> = {}): DraftMap => ({
    entity: Object.fromEntries(Object.entries({ Person: {}, Place: {}, ...entity }).map(([k, v]) => [k, emptyTypeSchemaState(v)])),
    edge: Object.fromEntries(Object.entries(labels).map(([k, v]) => [k, emptyTypeSchemaState(v)])),
  });
  const reasonsAt = (m: { el: HTMLElement }, field: string) => [...m.el.querySelectorAll(`[data-field="${field}"] .sch-msg[data-reason]`)].map(e => e.getAttribute('data-reason'));

  it('C1: a server-written label is no part of a hierarchy: the draft is marked at the field, and it reads no sub-label', async () => {
    const m = await mount({ kt: 'edge', name: 'owns', map: edgeMap({ supersedes: {}, owns: { subLabelOf: ['supersedes'] } }) });
    expect(reasonsAt(m, 'subLabelOf')).toContain('fixed-in-hierarchy');
    const parent = await mount({ kt: 'edge', name: 'supersedes', map: edgeMap({ supersedes: {}, owns: { subLabelOf: ['supersedes'] } }) });
    expect(parent.q('[data-testid="label-also-read-as"]'), 'a server-written label is read as itself only').toBeNull();
  });

  it('C2: an own sub-label of a label only a layer holds is no deleted label and has no missing-label mark; the layer label is offered and read', async () => {
    const map = edgeMap({ owns: { subLabelOf: ['remoteLabel'], equivalentLabel: ['otherRemote'] } });
    const alone = await mount({ kt: 'edge', name: 'owns', map });
    expect(alone.q('[data-field="subLabelOf"] .chip.is-stale'), 'the control: with no layer the label is a deleted one').not.toBeNull();
    expect(reasonsAt(alone, 'subLabelOf'), 'the control: with no layer the label is missing').toContain('sub-label-missing');
    const layered = await mount({ kt: 'edge', name: 'owns', map, layerEdges: { remoteLabel: {}, otherRemote: {}, spareRemote: {} } });
    expect(layered.q('.chip.is-stale')).toBeNull();
    expect(reasonsAt(layered, 'subLabelOf')).not.toContain('sub-label-missing');
    const offered = [...layered.el.querySelectorAll<HTMLOptionElement>('[data-testid="add-subLabelOf"] option')].map(o => o.value).filter(Boolean);
    expect(offered, 'a label only a layer holds is offered').toContain('spareRemote');
    expect(layered.q<HTMLElement>('[data-testid="label-also-read-as"]')?.textContent ?? '', 'the layer\'s equivalent is read with this label').toContain('otherRemote');
  });

  it('C2: a label of the draft outranks the layer\'s of the same name', async () => {
    const m = await mount({ kt: 'edge', name: 'owns', map: edgeMap({ owns: { subLabelOf: ['remoteLabel'] }, remoteLabel: { functional: true } }),
      layerEdges: { remoteLabel: {} } });
    expect(reasonsAt(m, 'subLabelOf'), 'the draft\'s own definition (functional) is the one judged').toContain('functional-hierarchy');
  });

  it.each([...LOCALES])('%s, C3: at the partner of a functional label the words name the other label\'s check, and the functional label shows its own', async (lang) => {
    const dict = dictionary(lang);
    const map = edgeMap({ knows: { equivalentLabel: ['owns'] }, owns: { functional: true } });
    const partner = await mount({ kt: 'edge', name: 'knows', map, lang });
    const msg = partner.q<HTMLElement>('[data-field="equivalentLabel"] .sch-msg[data-reason="functional-hierarchy"]');
    expect(msg, 'no mark at the partner').not.toBeNull();
    expect(msg!.textContent!.trim()).toBe(fill(dict['spaces.schema.refusal.label.functional-hierarchy-partner']!, { name: 'owns' }));
    const functional = await mount({ kt: 'edge', name: 'owns', map, lang });
    expect(reasonsAt(functional, 'functional'), 'the functional label shows the mark at its own check').toContain('functional-hierarchy');
    expect(functional.q('[data-field="equivalentLabel"] .sch-msg[data-reason="functional-hierarchy"]'), 'no partner words where the box is').toBeNull();
  });

  it('C4: two sub-labels of one functional label give two marks at its check, both shown, with no duplicate-key warning', async () => {
    const seen: string[] = [];
    const spies = (['warn', 'error'] as const).map(k => { const orig = console[k]; console[k] = (...a: unknown[]) => { seen.push(a.map(String).join(' ')); }; return () => { console[k] = orig; }; });
    try {
      const m = await mount({ kt: 'edge', name: 'owns', map: edgeMap({ owns: { functional: true }, a: { subLabelOf: ['owns'] }, b: { subLabelOf: ['owns'] } }) });
      const shown = [...m.el.querySelectorAll('[data-field="functional"] .sch-msg[data-reason="functional-hierarchy"]')].map(e => e.textContent!.trim());
      expect(shown.length, 'one mark per sub-label').toBe(2);
      expect(new Set(shown).size, 'each names its own sub-label').toBe(2);
    } finally { spies.forEach(restore => restore()); }
    expect(seen.filter(s => /NG0955|duplicate/i.test(s)), 'a duplicate track key').toEqual([]);
  });

  it('T2: an end that is a subtype of the parent\'s end is no mark, with RDF off; an end that is no subtype is one', async () => {
    const entity = { Animal: {}, Cat: { subTypeOf: ['Animal'] }, Rock: {} };
    const label = (from: string) => ({ relatedTo: { endpoints: { from: ['Animal'], to: ['Person'] } }, owns: { subLabelOf: ['relatedTo'], endpoints: { from: [from], to: ['Person'] } } });
    const subtype = await mount({ kt: 'edge', name: 'owns', map: edgeMap(label('Cat'), entity), rdfOn: false });
    expect(reasonsAt(subtype, 'subLabelOf'), 'a subtype of the parent\'s end').not.toContain('endpoints-outside-parent');
    const outside = await mount({ kt: 'edge', name: 'owns', map: edgeMap(label('Rock'), entity), rdfOn: false });
    expect(reasonsAt(outside, 'subLabelOf'), 'the control: an end outside the parent\'s').toContain('endpoints-outside-parent');
  });

  it('T3: where the entity types inherit too much to be read, no end is marked, and each type of them that names a parent is', async () => {
    const last = 2_240, name = (i: number): string => `T${i}`;
    const line = Object.fromEntries(Array.from({ length: last + 1 }, (_, i) => [name(i), i === 0 ? {} : { subTypeOf: [name(i - 1)] }]));
    const labels = { relatedTo: { endpoints: { from: [name(0)], to: ['Person'] } }, owns: { subLabelOf: ['relatedTo'], endpoints: { from: [name(last)], to: ['Person'] } } };
    const owns = await mount({ kt: 'edge', name: 'owns', map: edgeMap(labels, line) });
    expect(reasonsAt(owns, 'subLabelOf'), 'an end below the parent\'s, which nobody can see now').not.toContain('endpoints-outside-parent');
    const type = await mount({ kt: 'entity', name: name(last), map: edgeMap(labels, line), rdfOn: true });
    expect(reasonsAt(type, 'subTypeOf'), 'the control: the entity types are past the limit').toContain('hierarchy-too-large');
  });
});

describe('load, work the label hierarchy pickers, save: both fields are kept (Q-778)', () => {
  it('an edge label with a sub-label parent and an equivalent', async () => {
    const wire = { subLabelOf: ['relatedTo'], equivalentLabel: ['holds'], inverseOf: 'ownedBy' };
    const map: DraftMap = { entity: { Person: emptyTypeSchemaState() },
      edge: { owns: typeStateFromSchema(wire), relatedTo: emptyTypeSchemaState(), holds: emptyTypeSchemaState(), knows: emptyTypeSchemaState() } };
    const m = await mount({ kt: 'edge', name: 'owns', map });
    m.change('[data-testid="add-subLabelOf"]', 'knows');
    m.q<HTMLButtonElement>('[data-field="subLabelOf"] .chip[data-name="knows"] .chip-rm')!.click();
    m.f.detectChanges();
    expect(typeSchemaFromState('edge', map.edge!['owns']!)).toEqual(wire);
  });
});
