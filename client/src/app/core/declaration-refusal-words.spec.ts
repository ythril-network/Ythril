/**
 * Q-775 (C3): every reason the schema package refuses a declaration for has words in en, de and pl, and a refusal of edge-label
 * declarations (`label_declaration_refused`) is worded from its causes, never as the server's English.
 *
 * ## What it prevents
 *
 * - A reason the package adds later shown as nothing, or as a raw id: both word tables are typed `Record<Reason, string>` (design O-3 (c)),
 *   so tsc refuses a table that lacks a reason (the two assignments below are that check, run by `typecheck:client`), and this spec refuses
 *   a key without words in a locale.
 * - A label refusal shown in the server's English on a screen in German or Polish: the shipped client words only the relation refusal.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { dictionary, LOCALES } from '../testing/i18n-dictionary';
import type { LabelDeclarationReason, TypeRelationReason } from './companion-rules';
import { LABEL_REASON_KEYS, REASON_KEYS, labelRefusalText, isLabelRefusal, fieldIssueText } from './declaration-refusal-words';

// The type check: a reason the package adds without a key here is a tsc error, not a silent gap.
const labelTable: Readonly<Record<LabelDeclarationReason, string>> = LABEL_REASON_KEYS;
const relationTable: Readonly<Record<TypeRelationReason, string>> = REASON_KEYS;

/** The label reasons the package's table answers today (schema-closure.ts `LabelDeclarationReason`), written out to compare the table with. */
const LABEL_REASONS = [
  'self', 'names-a-label', 'reserved', 'claimed-twice', 'inverse-and-symmetric', 'transitive-and-functional', 'unequal-endpoints',
  'transitive-and-inverse-functional', 'inverse-functional-and-symmetric', 'functional-on-inverse-name',
  // Q-778 A6: the label hierarchy's reasons, each its own name, none borrowing the type hierarchy's `self`, `missing` or `cycle`.
  'sub-label-self', 'sub-label-missing', 'sub-label-cycle', 'functional-hierarchy', 'fixed-in-hierarchy', 'equivalent-reads-differently', 'endpoints-outside-parent',
  // Q-1256: the labels read more of each other than one space may hold.
  'hierarchy-too-large',
];
/** The reasons Q-778 adds, and the field each is shown at (A6: `subLabelOf` or `equivalentLabel`; `functional-hierarchy` is named at both labels). */
const HIERARCHY_REASONS: readonly { reason: string; field: 'subLabelOf' | 'equivalentLabel' }[] = [
  { reason: 'sub-label-self', field: 'subLabelOf' },
  { reason: 'sub-label-missing', field: 'subLabelOf' },
  { reason: 'sub-label-cycle', field: 'subLabelOf' },
  { reason: 'functional-hierarchy', field: 'subLabelOf' },
  { reason: 'fixed-in-hierarchy', field: 'subLabelOf' },
  { reason: 'equivalent-reads-differently', field: 'equivalentLabel' },
  { reason: 'endpoints-outside-parent', field: 'subLabelOf' },
  { reason: 'sub-label-self', field: 'equivalentLabel' },
  { reason: 'sub-label-missing', field: 'equivalentLabel' },
  { reason: 'sub-label-cycle', field: 'equivalentLabel' },
  { reason: 'functional-hierarchy', field: 'equivalentLabel' },
  { reason: 'fixed-in-hierarchy', field: 'equivalentLabel' },
];

const words = (lang: string) => {
  const dict = dictionary(lang);
  return { dict, translate: (k: string, p: Record<string, unknown> = {}) => (dict[k] ?? `MISSING:${k}`).replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, n: string) => String(p[n] ?? `UNFILLED:${n}`)) };
};

const SERVER_ENGLISH = 'edge "knows" declares both inverseOf "knownBy" and symmetric: a symmetric label is its own inverse, so declare one of the two';
const refused = (labels: unknown, relations?: unknown) => ({
  status: 422, error: { error: SERVER_ENGLISH, code: 'label_declaration_refused', causes: { labels, ...(relations ? { relations } : {}) } },
});

describe('every declaration reason has words in every locale (O-3 (c))', () => {
  it('the label table holds every reason the package answers, and nothing else', () => {
    expect(Object.keys(labelTable).sort()).toEqual([...LABEL_REASONS].sort());
  });

  it.each([...LOCALES])('%s: every key of both tables has words', (lang) => {
    const { dict } = words(lang);
    const missing = [...Object.values(labelTable), ...Object.values(relationTable)].filter(k => typeof dict[k] !== 'string' || !dict[k]!.trim());
    expect(missing).toEqual([]);
  });

  it('the label table holds a key for every reason the schema package declares in its own union (read from its source, so a reason added there without words fails here)', () => {
    const src = readFileSync(join(__dirname, '../../../../schema/src/schema-closure.ts'), 'utf8');
    const union = /export type LabelDeclarationReason =([^;]+);/.exec(src)?.[1];
    expect(union, 'the union was not found in schema/src/schema-closure.ts').toBeTruthy();
    const declared = [...union!.matchAll(/'([a-z-]+)'/g)].map(m => m[1]!);
    expect(declared.length).toBeGreaterThanOrEqual(10);
    expect(declared.filter(r => !Object.hasOwn(labelTable, r))).toEqual([]);
  });

  it.each([...LOCALES])('%s: each reason Q-778 adds has its own key and words, and no two reasons share a sentence', (lang) => {
    const { dict } = words(lang);
    const added = HIERARCHY_REASONS.map(h => h.reason);
    const keys = added.map(r => (labelTable as Readonly<Record<string, string>>)[r]);
    expect(keys.filter(k => typeof k !== 'string'), `${lang}: a reason without a key`).toEqual([]);
    expect(keys.filter(k => typeof dict[k!] !== 'string' || !dict[k!]!.trim()), `${lang}: a key without words`).toEqual([]);
    const distinctKeys = [...new Set(keys)];
    expect(new Set(distinctKeys.map(k => dict[k!])).size, `${lang}: two reasons say the same sentence`).toBe(distinctKeys.length);
  });
});

describe('a refusal of label declarations is worded from its causes (label_declaration_refused)', () => {
  it('is told apart from every other answer', () => {
    expect(isLabelRefusal(refused([]))).toBe(true);
    expect(isLabelRefusal({ status: 422, error: { error: 'x', code: 'type_relation_refused' } })).toBe(false);
  });

  it.each([...LOCALES])('%s: the headline, then each label cause with its label and the name it names, no server prose', (lang) => {
    const { translate, dict } = words(lang);
    const shown = labelRefusalText({ translate }, refused(
      [{ label: 'knows', field: 'symmetric', reason: 'inverse-and-symmetric' }, { label: 'owns', field: 'inverseOf', reason: 'names-a-label', other: 'holds' }],
      [{ kind: 'entity', type: 'Cat', field: 'subTypeOf', reason: 'cycle', other: 'Kitten' }],
    ));
    expect(shown).toContain(dict['spaces.schema.refusal.label.headline']);
    for (const name of ['knows', 'owns', 'holds', 'Cat', 'Kitten']) expect(shown, `${lang}: ${name}`).toContain(name);
    expect(shown).not.toContain('declares both');
    expect(shown).not.toMatch(/MISSING|UNFILLED|\{\{/);
  });

  it.each([...LOCALES])('%s: at its field, a label issue is its reason\'s words with the name filled in', (lang) => {
    const { translate } = words(lang);
    const text = fieldIssueText(translate, { kind: 'edge', type: 'owns', field: 'inverseOf', reason: 'names-a-label', other: 'holds' });
    expect(text).toBe(translate('spaces.schema.refusal.label.names-a-label', { label: 'owns', name: 'holds' }));
    expect(text).toContain('holds');
  });
});

describe('Q-778 A6: a label-hierarchy refusal is worded as a label refusal, at subLabelOf and equivalentLabel, in every locale', () => {
  it.each([...LOCALES])('%s: at its field, each new reason is its own words with the label and the name filled in, never the generic sentence', (lang) => {
    const { translate } = words(lang);
    const generic = translate('spaces.schema.refusedUnknownReason');
    for (const h of HIERARCHY_REASONS) {
      const mark = { kind: 'edge', type: 'owns', field: h.field, reason: h.reason, other: 'relatedTo' };
      const text = fieldIssueText(translate, mark);
      expect(text, `${lang} ${h.reason} at ${h.field}`).not.toBe(generic);
      expect(text, `${lang} ${h.reason} at ${h.field}`).toBe(translate(`spaces.schema.refusal.label.${h.reason}`, { label: 'owns', name: 'relatedTo' }));
      expect(text, `${lang} ${h.reason}`).not.toMatch(/MISSING|UNFILLED|\{\{/);
    }
  });

  it.each([...LOCALES])('%s: a refused save names each new cause with its label and the other label, no server prose', (lang) => {
    const { translate, dict } = words(lang);
    const causes = HIERARCHY_REASONS.map((h, i) => ({ label: `lab${i}`, field: h.field, reason: h.reason, other: `par${i}` }));
    const shown = labelRefusalText({ translate }, refused(causes));
    expect(shown).toContain(dict['spaces.schema.refusal.label.headline']);
    causes.forEach(c => { expect(shown, `${lang}: ${c.label}`).toContain(c.label); expect(shown, `${lang}: ${c.other}`).toContain(c.other); });
    expect(shown).not.toContain('declares both');
    expect(shown).not.toMatch(/MISSING|UNFILLED|\{\{/);
  });

  it.each([...LOCALES])('%s: a functional-hierarchy mark at the partner of a functional label sends the user to the other label\'s check', (lang) => {
    const { translate, dict } = words(lang);
    const at = { kind: 'edge', type: 'knows', field: 'equivalentLabel', reason: 'functional-hierarchy', other: 'owns' } as const;
    const plain = fieldIssueText(translate, at);
    const partner = fieldIssueText(translate, { ...at, partner: true });
    expect(plain).toBe(translate('spaces.schema.refusal.label.functional-hierarchy', { label: 'knows', name: 'owns' }));
    expect(partner).toBe(translate('spaces.schema.refusal.label.functional-hierarchy-partner', { name: 'owns' }));
    expect(partner, `${lang}: the partner words say what the plain ones do`).not.toBe(plain);
    expect(partner).toContain('owns');
    expect(dict['spaces.schema.refusal.label.functional-hierarchy-partner']?.trim()).toBeTruthy();
    // A reason with no partner words is worded as ever, whatever the mark says.
    expect(fieldIssueText(translate, { ...at, reason: 'sub-label-cycle', partner: true })).toBe(translate('spaces.schema.refusal.label.sub-label-cycle', { label: 'knows', name: 'owns' }));
  });

  it('a mark at subLabelOf or equivalentLabel of an edge is a label mark; the same field on an entity is a type relation, as before', () => {
    const { translate } = words('en');
    const generic = translate('spaces.schema.refusedUnknownReason');
    for (const field of ['subLabelOf', 'equivalentLabel']) {
      expect(fieldIssueText(translate, { kind: 'edge', type: 'owns', field, reason: 'sub-label-cycle', other: 'x' }), field).not.toBe(generic);
      expect(fieldIssueText(translate, { kind: 'entity', type: 'Cat', field, reason: 'sub-label-cycle' }), `${field} on an entity`).toBe(generic);
      // A reason both tables word (`self`): at the same field, an entity's mark is worded by the type relation's table, an edge's by the label's.
      const asRelation = translate('rdf.refusal.typeRelation.self', { type: 'Cat', other: 'x', property: translate('rdf.refusal.typeRelation.word.aProperty') });
      const asLabel = translate('spaces.schema.refusal.label.self', { label: 'Cat', name: 'x' });
      expect(asRelation, 'the two tables word `self` alike: this check tells nothing').not.toBe(asLabel);
      expect(fieldIssueText(translate, { kind: 'entity', type: 'Cat', field, reason: 'self', other: 'x' }), `${field} on an entity`).toBe(asRelation);
      expect(fieldIssueText(translate, { kind: 'edge', type: 'Cat', field, reason: 'self', other: 'x' }), `${field} on an edge`).toBe(asLabel);
    }
  });
});

describe('final review F3: a reason this client has no words for is still said', () => {
  it.each([...LOCALES])('%s: a relation or label reason the server adds later is one generic sentence, never an empty box or a raw id', (lang) => {
    const { translate } = words(lang);
    const generic = translate('spaces.schema.refusedUnknownReason');
    expect(generic).not.toMatch(/MISSING/);
    for (const m of [
      { kind: 'entity', type: 'Cat', field: 'subTypeOf', reason: 'a-reason-from-later' },
      { kind: 'edge', type: 'owns', field: 'symmetric', reason: 'a-reason-from-later' },
    ]) {
      const text = fieldIssueText(translate, m);
      expect(text, m.kind).toBe(generic);
      expect(text, m.kind).not.toContain('a-reason-from-later');
    }
  });
});

describe('final review F1: the RDF-off refusal names only what the RDF-off pane can do', () => {
  it.each([...LOCALES])('%s: it says to switch RDF names on to change the relations, never to remove one (the pane has no control for that)', (lang) => {
    const { dict, translate } = words(lang);
    const text = fieldIssueText(translate, { kind: 'entity', type: 'Cat', field: 'subTypeOf', reason: 'rdf-off' });
    expect(text).toContain('Cat');
    const remove = { en: /\bremove\b/i, de: /\bentfern/i, pl: /\busu[ńn]/i }[lang];
    expect(text, `${lang} tells the user to remove a relation the RDF-off pane cannot reach`).not.toMatch(remove);
    expect(dict['rdf.refusal.typeRelation.rdf-off']).toMatch({ en: /switch RDF names on/i, de: /RDF-Namen ein/i, pl: /włącz nazwy RDF/i }[lang]);
  });
});
