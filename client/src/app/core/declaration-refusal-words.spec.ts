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
    expect(shown).toContain(dict['spaces.schema.refusal.label_declaration_refused']);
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
