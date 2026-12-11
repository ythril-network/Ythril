/**
 * An entity type's rules as sentences, for the Data model tab's details panel (bundle-431, Q-1058; design 3, 8.6, 10.7).
 *
 * One sentence per rule: each property facet that constrains a write (required, allowed values, pattern, minimum, maximum) as
 * `<property>: <facet words>`, the facet words being the history dialog's own (`core/type-change-words.ts`, `spaces.schema.history.facet.*`);
 * then each CEL rule of the type, as its `message`; then each space-wide rule that applies to entities (its `kinds` absent or naming `entity`),
 * as its `message`.
 *
 * `invalid` names the rules the server skips because they no longer compile (the meta answer's `invalidRules`): a rule of the type as
 * `rules.<name>`, a space rule as `meta.rules.<name>`, the server's own spelling with the type's `typeSchemas.entity.<type>.` prefix taken off.
 *
 * ## What it prevents
 *
 * A panel that says a rule holds which the server does not enforce (an invalid rule drawn as a sentence), a space rule for facts shown on an
 * entity type, and a second set of words for the facets that the history dialog already says.
 *
 * Pure: it takes `say`, a translator, and returns text only; the caller binds the text, never markup.
 */
import type { SpaceSchemaRule, TypeSchema } from './api.types';

export function schemaRuleWords(
  schema: TypeSchema,
  spaceRules: Readonly<Record<string, SpaceSchemaRule>>,
  invalid: ReadonlySet<string>,
  say: (key: string, params?: Record<string, string>) => string,
): string[] {
  void schema; void spaceRules; void invalid; void say;
  throw new Error('not built: schemaRuleWords');
}
