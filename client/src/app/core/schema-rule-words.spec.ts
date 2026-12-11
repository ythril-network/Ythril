/**
 * An entity type's rules as sentences (bundle-431, Q-1058; design 3, 8.6, 10.7): one sentence per facet that constrains a write (required,
 * allowed values, pattern, minimum, maximum), written `<property>: <facet words>` with the history dialog's facet words; each CEL rule of the
 * type as its message; each space rule that applies to entities as its message. A rule the server names invalid is never a sentence.
 *
 * The words the build follows: the facet words are `spaces.schema.history.facet.<required|enum|pattern|minimum|maximum>` with `{{value}}`, an
 * enum's values joined by ", " (as `type-change-words.ts` says them). `invalid` holds `rules.<name>` for a type rule and `meta.rules.<name>` for a
 * space rule. Order: the facets property by property (required, enum, pattern, minimum, maximum), then the type's rules, then the space rules.
 */
import { describe, it, expect } from 'vitest';
import type { SpaceSchemaRule, TypeSchema } from './api.types';
import { schemaRuleWords } from './schema-rule-words';

const WORDS: Record<string, string> = {
  'spaces.schema.history.facet.required': 'required',
  'spaces.schema.history.facet.enum': 'one of ({{value}})',
  'spaces.schema.history.facet.pattern': 'pattern {{value}}',
  'spaces.schema.history.facet.minimum': 'at least {{value}}',
  'spaces.schema.history.facet.maximum': 'at most {{value}}',
};
const say = (key: string, params: Record<string, string> = {}): string => (WORDS[key] ?? key).replace(/\{\{(\w+)\}\}/g, (_m, p: string) => params[p] ?? '');

const NONE: ReadonlySet<string> = new Set();
const NO_SPACE_RULES: Readonly<Record<string, SpaceSchemaRule>> = {};

describe('schemaRuleWords', () => {
  it('gives one sentence per facet: required, allowed values, pattern, minimum and maximum, in that order, property by property', () => {
    const schema: TypeSchema = {
      propertySchemas: {
        email: { type: 'string', required: true, pattern: '^.+@.+$' },
        status: { type: 'string', enum: ['open', 'closed'] },
        size: { type: 'number', minimum: 1, maximum: 9 },
      },
    };
    expect(schemaRuleWords(schema, NO_SPACE_RULES, NONE, say)).toEqual([
      'email: required', 'email: pattern ^.+@.+$', 'status: one of (open, closed)', 'size: at least 1', 'size: at most 9',
    ]);
  });

  it('a facet that constrains nothing is no sentence: required false, a description, a type, a default', () => {
    const schema: TypeSchema = { propertySchemas: { note: { type: 'string', required: false, description: 'Free text.', default: 'x' } } };
    expect(schemaRuleWords(schema, NO_SPACE_RULES, NONE, say)).toEqual([]);
  });

  it('a CEL rule of the type gives its message, after the facets', () => {
    const schema: TypeSchema = {
      propertySchemas: { age: { type: 'number', required: true } },
      rules: { ageOk: { rule: 'self.properties.age >= 0', message: 'An age is never negative.' } },
    };
    expect(schemaRuleWords(schema, NO_SPACE_RULES, NONE, say)).toEqual(['age: required', 'An age is never negative.']);
  });

  it('a space rule is drawn only when its kinds are absent or name entity', () => {
    const space: Record<string, SpaceSchemaRule> = {
      everyKind: { rule: 'true', message: 'Every record says what it is.' },
      entities: { rule: 'true', message: 'An entity has a name.', kinds: ['fact', 'entity'] },
      factsOnly: { rule: 'true', message: 'A fact has a subject.', kinds: ['fact'] },
    };
    expect(schemaRuleWords({}, space, NONE, say)).toEqual(['Every record says what it is.', 'An entity has a name.']);
  });

  it('a rule the server names invalid is never a sentence: neither the type\'s nor the space\'s', () => {
    const schema: TypeSchema = {
      rules: {
        kept: { rule: 'true', message: 'This one runs.' },
        broken: { rule: 'self.gone >', message: 'This one is skipped.' },
      },
    };
    const space: Record<string, SpaceSchemaRule> = {
      kept: { rule: 'true', message: 'A space rule that runs.' },
      broken: { rule: 'self.gone >', message: 'A space rule that is skipped.' },
    };
    const invalid = new Set(['rules.broken', 'meta.rules.broken']);
    expect(schemaRuleWords(schema, space, invalid, say)).toEqual(['This one runs.', 'A space rule that runs.']);
  });
});
