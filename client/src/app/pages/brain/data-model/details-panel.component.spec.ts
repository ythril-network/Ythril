/**
 * The Data model tab's right panel (bundle-431, Q-1058; design 3, 8.6, 9.8, 9.9, 10.7, 10.8, 10.10): the selected item's schema.
 *
 * A type: its description, its count as the link `typeRecordsLink` gives, one row per field (name, type, description, required, allowed values,
 * pattern) with an inherited field naming its source type and taking its schema row from it, its rules as sentences, its relationships. The
 * pencil only with `canEdit`, emitting `editType`. A line: its relationships with their descriptions. A kind: its totals. Nothing selected:
 * nothing. A meta of null: what the ER model alone gives, and "schema unavailable" once when the read failed (`metaFailed`), not while it is still out.
 * A meta without `typeSchemas` (the space stores no schema): the same, the rules of the space, and no such notice. A type named `constructor` or
 * `__proto__` reads no inherited object property.
 *
 * The DOM the build follows: `.dp-description`; `a.dp-count` (the count, its href from `typeRecordsLink`); `.dp-fields li` per field with
 * `.dp-field-name`, `.dp-field-type`, `.dp-field-desc`, `.dp-field-required` (only on a required field), `.dp-field-values`, `.dp-field-pattern`
 * and `.dp-field-from` (only on an inherited field); `.dp-rules li` per sentence; `.dp-relationships li` per relationship of a type, the other end
 * a `button.dp-name` that emits `pick`; `.dp-pair li` per relationship of a line with `.dp-rel-desc`; a kind's `.dp-total` and `.dp-kind li`;
 * `button.dp-edit` the pencil; `.dp-schema-unavailable` the one notice, worded `brain.dataModel.details.schemaUnavailable`; right above `.dp-rules`, in
 * a space whose validation is off, the sentence `brain.dataModel.details.rulesUnchecked`.
 */
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { SpaceMetaResponse, TypeSchema } from '../../../core/api.types';
import type { ErModel } from '../../../core/er-model.types';
import { getTranslocoModule } from '../../../testing/transloco-testing';
import { pairKeyOf } from './er-scene-model';
import type { Selection } from './selection';
import { DetailsPanelComponent } from './details-panel.component';

/** The count link must come from the helper: the helper is replaced by one that marks its link, so a hand-written link shows. */
vi.mock('../../../core/brain-links', () => ({
  typeRecordsLink: (spaceId: string, type: string) => ({ commands: ['/brain'], queryParams: { space: spaceId, tab: 'entities', type, via: 'typeRecordsLink' } }),
}));

const SPACE = 'flows';
const UNAVAILABLE = 'brain.dataModel.details.schemaUnavailable';
const UNCHECKED = 'brain.dataModel.details.rulesUnchecked';
const WORDS = {
  'spaces.schema.history.facet.required': 'required',
  'spaces.schema.history.facet.enum': 'one of ({{value}})',
  'spaces.schema.history.facet.pattern': 'pattern {{value}}',
  'spaces.schema.history.facet.minimum': 'at least {{value}}',
  'spaces.schema.history.facet.maximum': 'at most {{value}}',
};

/**
 * Phase (12 records): `title` inherited from Base, `status` with allowed values, `code` required with a pattern. Gate guards Phase, Phase opens
 * Gate, Phase follows itself. Memories link to Phase (3) and Gate (2), Files to Phase (1).
 */
function modelOf(): ErModel {
  return {
    spaceId: SPACE,
    entityTypes: [
      { type: 'Phase', count: 12, declared: true, linkedFrom: { facts: 3, chrono: 0, files: 1 }, properties: [
        { name: 'title', type: 'string', required: true, inheritedFrom: 'Base' },
        { name: 'status', type: 'string', required: false, enumValues: ['open', 'done'] },
        { name: 'code', type: 'string', required: true },
      ] },
      { type: 'Base', count: 0, declared: true, linkedFrom: { facts: 0, chrono: 0, files: 0 }, properties: [{ name: 'title', type: 'string', required: true }] },
      { type: 'Gate', count: 3, declared: true, linkedFrom: { facts: 2, chrono: 0, files: 0 }, properties: [] },
    ],
    relationships: [
      { from: 'Gate', to: 'Phase', label: 'guards', count: 4 },
      { from: 'Phase', to: 'Gate', label: 'opens', count: 2 },
      { from: 'Phase', to: 'Phase', label: 'follows', count: 1 },
    ],
    danglingEdges: 0, truncated: null, totals: { entities: 15, edges: 7 },
  };
}

/** The meta as the shell reads it: Phase's own schema (with a decoy `title` its inherited row must not read), Base's, the edge types, space rules. */
function metaOf(): SpaceMetaResponse {
  return {
    spaceId: SPACE, spaceName: 'Flows', stats: { spaceId: SPACE, facts: 0, entities: 15, edges: 7, chrono: 0, files: 0 },
    typeSchemas: {
      entity: {
        Phase: {
          description: 'A step of a flow.',
          propertySchemas: {
            title: { description: 'OWN-DECOY' },
            status: { type: 'string', enum: ['open', 'done'], description: 'Where it stands.' },
            code: { type: 'string', required: true, pattern: '^P-[0-9]+$', description: 'The phase code.' },
          },
          rules: { codeOk: { rule: 'true', message: 'A code is unique per flow.' }, broken: { rule: 'self.gone >', message: 'SKIPPED-RULE' } },
        },
        Base: { description: 'Anything with a title.', propertySchemas: { title: { type: 'string', required: true, description: 'What it is called.', pattern: '^[A-Z]' } } },
        Gate: { description: 'A check between phases.' },
      },
      edge: { guards: { description: 'A gate guards a phase.' }, opens: { description: 'A phase opens the next gate.' } },
    },
    rules: { everyKind: { rule: 'true', message: 'SPACE-ANY' }, factsOnly: { rule: 'true', message: 'SPACE-FACTS', kinds: ['fact'] } },
    invalidRules: ['typeSchemas.entity.Phase.rules.broken'],
  } as SpaceMetaResponse;
}

const PHASE: Selection = { kind: 'type', id: 'Phase' };
const text = (el: Element | null): string => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();

describe('the details panel (Q-1058)', () => {
  let fixture: ComponentFixture<DetailsPanelComponent>;
  let el: HTMLElement;
  let edits: string[];
  let picks: Selection[];

  beforeEach(() => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ imports: [DetailsPanelComponent, getTranslocoModule({ translation: { en: WORDS } })], providers: [provideRouter([])] });
  });
  afterEach(() => el?.remove());

  function mount(selection: Selection | null, { meta = metaOf() as SpaceMetaResponse | null, metaFailed = false, canEdit = false, model = modelOf() } = {}): HTMLElement {
    fixture = TestBed.createComponent(DetailsPanelComponent);
    edits = []; picks = [];
    fixture.componentInstance.editType.subscribe((t) => edits.push(t));
    fixture.componentInstance.pick.subscribe((s) => picks.push(s));
    fixture.componentRef.setInput('model', model);
    fixture.componentRef.setInput('meta', meta);
    if (metaFailed) fixture.componentRef.setInput('metaFailed', true);
    fixture.componentRef.setInput('selection', selection);
    fixture.componentRef.setInput('spaceId', SPACE);
    fixture.componentRef.setInput('canEdit', canEdit);
    el = fixture.nativeElement as HTMLElement;
    document.body.appendChild(el);
    fixture.detectChanges();
    return el;
  }
  const fieldRow = (name: string): HTMLElement => {
    const r = [...el.querySelectorAll<HTMLElement>('.dp-fields li')].find((x) => text(x.querySelector('.dp-field-name')) === name);
    expect(r, `no field row of ${name}`).toBeDefined();
    return r!;
  };
  const part = (row: HTMLElement, cls: string): string => text(row.querySelector(`.${cls}`));

  it('a type: its description', () => {
    mount(PHASE);
    expect(text(el.querySelector('.dp-description'))).toBe('A step of a flow.');
  });

  it('a type: its count, as the link typeRecordsLink gives', () => {
    mount(PHASE);
    const a = el.querySelector<HTMLAnchorElement>('a.dp-count');
    expect(a, 'the count is no link').not.toBeNull();
    expect(text(a)).toContain('12');
    const url = TestBed.inject(Router).parseUrl(a!.getAttribute('href') ?? '');
    expect(url.queryParams, 'the link is not the one typeRecordsLink gives').toEqual({ space: SPACE, tab: 'entities', type: 'Phase', via: 'typeRecordsLink' });
  });

  it('a type: one row per field, with its name, type, description, required, allowed values and pattern', () => {
    mount(PHASE);
    expect([...el.querySelectorAll('.dp-fields li')].map((r) => text(r.querySelector('.dp-field-name')))).toEqual(['title', 'status', 'code']);
    const code = fieldRow('code');
    expect(part(code, 'dp-field-type')).toBe('string');
    expect(part(code, 'dp-field-desc')).toBe('The phase code.');
    expect(code.querySelector('.dp-field-required'), 'code is required and its row does not say so').not.toBeNull();
    expect(part(code, 'dp-field-pattern')).toBe('^P-[0-9]+$');
    const status = fieldRow('status');
    expect(status.querySelector('.dp-field-required'), 'status is not required and its row says so').toBeNull();
    expect(part(status, 'dp-field-desc')).toBe('Where it stands.');
    expect(part(status, 'dp-field-values')).toContain('open');
    expect(part(status, 'dp-field-values')).toContain('done');
  });

  it('an inherited field names its source type and takes its description and pattern from that type\'s schema, not its own', () => {
    mount(PHASE);
    const title = fieldRow('title');
    expect(part(title, 'dp-field-from')).toContain('Base');
    expect(part(title, 'dp-field-desc')).toBe('What it is called.');
    expect(part(title, 'dp-field-pattern')).toBe('^[A-Z]');
    expect(text(title), 'the inherited row read the type\'s own decoy').not.toContain('OWN-DECOY');
    expect(fieldRow('code').querySelector('.dp-field-from'), 'a field the type declares itself names a source').toBeNull();
  });

  it('a type: its rules as sentences; an invalid rule and a space rule for facts are not drawn', () => {
    mount(PHASE);
    const rules = [...el.querySelectorAll('.dp-rules li')].map(text);
    for (const s of ['code: required', 'code: pattern ^P-[0-9]+$', 'status: one of (open, done)', 'A code is unique per flow.', 'SPACE-ANY']) {
      expect(rules, `the rules do not say "${s}"`).toContain(s);
    }
    expect(rules.join(' | ')).not.toContain('SKIPPED-RULE');
    expect(rules.join(' | ')).not.toContain('SPACE-FACTS');
  });

  // with validation off a record may be stored that breaks its type's rules; a space that never said is `off`
  const NO_RULES: SpaceMetaResponse = { ...metaOf(), rules: undefined };
  for (const [name, mode, type, base, said] of [
    ['validation off', 'off', 'Phase', metaOf(), true],
    ['no validation mode set', undefined, 'Phase', metaOf(), true],
    ['validation that warns', 'warn', 'Phase', metaOf(), false],
    ['validation that refuses', 'strict', 'Phase', metaOf(), false],
    ['validation off and a type without rules', 'off', 'Gate', NO_RULES, false],
  ] as const) {
    it(`a space with ${name}: the panel says ${said ? 'right above the rules' : 'nowhere'} that validation is off`, () => {
      mount({ kind: 'type', id: type }, { meta: { ...base, validationMode: mode } });
      expect(el.querySelectorAll('.dp-rules li').length > 0, 'premise: the type has rules, or has none').toBe(type === 'Phase');
      expect(text(el).split(UNCHECKED).length - 1, 'how often the panel says it').toBe(said ? 1 : 0);
      if (said) expect(text(el.querySelector('.dp-rules')!.previousElementSibling), 'the sentence is not right above the list').toBe(UNCHECKED);
    });
  }

  it('a type: its relationships, each other end a name that picks it', () => {
    mount(PHASE);
    const rows = [...el.querySelectorAll<HTMLElement>('.dp-relationships li')];
    expect(rows.map(text).join(' | ')).toContain('guards');
    expect(rows.map(text).join(' | ')).toContain('opens');
    expect(rows.map(text).join(' | ')).toContain('follows');
    const gate = [...el.querySelectorAll<HTMLButtonElement>('.dp-relationships button.dp-name')].find((b) => text(b) === 'Gate');
    expect(gate, 'Gate is no name that picks it').toBeDefined();
    gate!.click();
    expect(picks).toEqual([{ kind: 'type', id: 'Gate' }]);
  });

  it('the pencil shows only with canEdit, and emits editType with the type', () => {
    mount(PHASE, { canEdit: false });
    expect(el.querySelector('button.dp-edit'), 'a pencil without the right').toBeNull();
    expect(text(el), 'premise: the panel is drawn').toContain('A step of a flow.');
    el.remove();
    mount(PHASE, { canEdit: true });
    const pen = el.querySelector<HTMLButtonElement>('button.dp-edit');
    expect(pen, 'no pencil with the right').not.toBeNull();
    pen!.click();
    expect(edits).toEqual(['Phase']);
  });

  it('the pencil is the scene\'s: for a type of the model only, never for an endpoint that is no entity type', () => {
    mount({ kind: 'type', id: 'edge:has-child-with' }, { canEdit: true });
    expect(text(el.querySelector('.dp-subject')), 'premise: the endpoint is the subject').toBe('edge:has-child-with');
    expect(el.querySelector('button.dp-edit'), 'a pencil for an endpoint').toBeNull();
    el.remove();
    mount({ kind: 'type', id: 'Gate' }, { canEdit: true });
    expect(el.querySelector('button.dp-edit'), 'no pencil for a type of the model').not.toBeNull();
  });

  it('a line: its relationships both ways, each with its description', () => {
    mount({ kind: 'pair', key: pairKeyOf('Gate', 'Phase'), a: 'Gate', b: 'Phase' });
    const rows = [...el.querySelectorAll<HTMLElement>('.dp-pair li')];
    expect(rows.length, 'not one row per relationship of the pair').toBe(2);
    const row = (label: string): HTMLElement => { const r = rows.find((x) => text(x).includes(label)); expect(r, `no row of ${label}`).toBeDefined(); return r!; };
    expect(part(row('guards'), 'dp-rel-desc')).toBe('A gate guards a phase.');
    expect(part(row('opens'), 'dp-rel-desc')).toBe('A phase opens the next gate.');
    expect(rows.map(text).join(' | '), 'a relationship of another pair is listed').not.toContain('follows');
  });

  it('a kind: its totals, in all and per type it links to', () => {
    mount({ kind: 'record-kind', key: 'facts' });
    expect(text(el.querySelector('.dp-total'))).toContain('5');
    const rows = [...el.querySelectorAll<HTMLElement>('.dp-kind li')].map(text);
    expect(rows.length).toBe(2);
    expect(rows.find((r) => r.includes('Phase'))).toContain('3');
    expect(rows.find((r) => r.includes('Gate'))).toContain('2');
  });

  it('is absent when nothing is selected, and drawn once something is', () => {
    mount(null);
    expect(text(el), 'the panel says something with nothing selected').toBe('');
    expect(el.querySelector('[class^="dp-"], [class*=" dp-"]')).toBeNull();
    fixture.componentRef.setInput('selection', PHASE);
    fixture.detectChanges();
    expect(el.querySelector('.dp-fields'), 'selecting a type draws nothing').not.toBeNull();
  });

  const WITHOUT_SCHEMAS = metaOf();
  delete WITHOUT_SCHEMAS.typeSchemas;
  // how often the panel says that the schema could not be read, and the rules it lists, for each meta that holds no schema
  for (const [name, meta, metaFailed, notices, rules] of [
    ['a meta that could not be read', null, true, 1, []],
    ['a meta that is not read yet', null, false, 0, []],
    ['a meta without typeSchemas (the space stores no schema)', WITHOUT_SCHEMAS, false, 0, ['SPACE-ANY']],
    ['a meta with empty typeSchemas', { ...WITHOUT_SCHEMAS, typeSchemas: {} }, false, 0, ['SPACE-ANY']],
  ] as const) {
    it(`${name}: draws what the ER model gives, and says ${notices ? 'once' : 'nowhere'} that the schema is unavailable`, () => {
      mount(PHASE, { meta: meta as SpaceMetaResponse | null, metaFailed });
      expect([...el.querySelectorAll('.dp-fields li')].map((r) => text(r.querySelector('.dp-field-name')))).toEqual(['title', 'status', 'code']);
      expect(part(fieldRow('code'), 'dp-field-type')).toBe('string');
      expect(fieldRow('code').querySelector('.dp-field-required')).not.toBeNull();
      expect(part(fieldRow('status'), 'dp-field-values')).toContain('open');
      expect(part(fieldRow('title'), 'dp-field-from')).toContain('Base');
      expect(el.querySelectorAll('.dp-schema-unavailable').length, 'the notice').toBe(notices);
      expect(text(el).split(UNAVAILABLE).length - 1, 'how often the panel says that the schema is unavailable').toBe(notices);
      expect([...el.querySelectorAll('.dp-rules li')].map(text), 'the rules that hold for the type').toEqual(rules);
      expect(el.querySelector('a.dp-count'), 'the count link needs no schema').not.toBeNull();
    });
  }

  it('a line of a space that stores no schema: its relationships, and no notice', () => {
    mount({ kind: 'pair', key: pairKeyOf('Gate', 'Phase'), a: 'Gate', b: 'Phase' }, { meta: WITHOUT_SCHEMAS });
    expect(el.querySelectorAll('.dp-pair li').length, 'not one row per relationship of the pair').toBe(2);
    expect(el.querySelector('.dp-schema-unavailable')).toBeNull();
  });

  it('a type named __proto__ or constructor reads no inherited object property of the schema maps', () => {
    /** What a read that does not check own properties would find for these two names. */
    const poison: TypeSchema = { description: 'INHERITED', propertySchemas: { x: { description: 'INHERITED-X', pattern: 'INHERITED-P' } }, rules: { r: { rule: 'true', message: 'INHERITED-RULE' } } };
    const proto = { ...poison, constructor: poison };
    const meta = { ...metaOf(), typeSchemas: { entity: Object.create(proto) as Record<string, TypeSchema>, edge: Object.create(proto) as Record<string, TypeSchema> } } as SpaceMetaResponse;
    const t = (type: string) => ({ type, count: 2, declared: false, linkedFrom: { facts: 0, chrono: 0, files: 0 }, properties: [{ name: 'x', type: 'number' as const, required: false }] });
    const model: ErModel = { ...modelOf(), entityTypes: [t('__proto__'), t('constructor')], relationships: [{ from: '__proto__', to: 'constructor', label: 'constructor', count: 1 }] };
    for (const selection of [{ kind: 'type', id: '__proto__' }, { kind: 'type', id: 'constructor' }, { kind: 'pair', key: pairKeyOf('__proto__', 'constructor'), a: '__proto__', b: 'constructor' }] as Selection[]) {
      el?.remove();
      mount(selection, { meta, model });
      const label = JSON.stringify(selection);
      if (selection.kind === 'type') expect(text(fieldRow('x').querySelector('.dp-field-name')), `${label}: no row of x`).toBe('x');
      else expect(el.querySelectorAll('.dp-pair li').length, `${label}: no row of the relationship`).toBe(1);
      expect(text(el), `${label}: an inherited object property was read as a schema`).not.toContain('INHERITED');
    }
  });
});
