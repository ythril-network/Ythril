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
import { facetWords, type Say } from './type-change-words';

/** The facets that constrain a write, in the order a property's sentences are said. */
const CONSTRAINING_FACETS = ['required', 'enum', 'pattern', 'minimum', 'maximum'] as const;

/** Whether a facet's value constrains anything: `required: false` and an empty list of allowed values do not. */
function constrains(facet: (typeof CONSTRAINING_FACETS)[number], v: unknown): boolean {
  if (v === undefined || v === null) return false;
  if (facet === 'required') return v === true;
  if (facet === 'enum') return Array.isArray(v) && v.length > 0;
  return true;
}

export function schemaRuleWords(
  schema: TypeSchema,
  spaceRules: Readonly<Record<string, SpaceSchemaRule>>,
  invalid: ReadonlySet<string>,
  say: Say,
): string[] {
  const out: string[] = [];
  for (const [name, def] of Object.entries(schema.propertySchemas ?? {})) {
    for (const facet of CONSTRAINING_FACETS) {
      const v: unknown = def[facet];
      if (!constrains(facet, v)) continue;
      const words = facetWords(facet, v, say);
      if (words !== null) out.push(`${name}: ${words}`);
    }
  }
  for (const [name, r] of Object.entries(schema.rules ?? {})) {
    if (!invalid.has(`rules.${name}`)) out.push(r.message);
  }
  for (const [name, r] of Object.entries(spaceRules)) {
    if (invalid.has(`meta.rules.${name}`)) continue;
    if (!r.kinds || r.kinds.includes('entity')) out.push(r.message);
  }
  return out;
}
