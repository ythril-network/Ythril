/**
 * The reasons a label declaration can be refused for, read from the type the schema package declares them in (`LabelDeclarationReason`,
 * `schema/src/schema-closure.ts`), never listed by hand.
 *
 * ## What it prevents
 *
 * A table of rows per reason (the contradiction table, the OWL pairing table) written against today's reasons stays green the day a reason
 * is added with no row: the new refusal is then held by nothing. The union is a TypeScript type with no value at run time, so its members are
 * read from its declaration text; a reader that finds none throws, so a moved or renamed declaration cannot pass as an empty set.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SOURCE = fileURLToPath(new URL('../../schema/src/schema-closure.ts', import.meta.url));

/**
 * The reasons no row of a few labels can give, each with where it is held: a size of all labels together, not a contradiction of one with another. A table
 * by reason names them by this list, so a new reason still fails it until it has a row or stands here.
 */
export const OF_ALL_LABELS_TOGETHER = Object.freeze({
  'hierarchy-too-large': 'a-hierarchy-past-the-limit-is-refused-and-read-as-none; an RDF file: a-schema-rdf-dry-run-answers-what-the-write-answers-db',
});

/** The members of `LabelDeclarationReason`, sorted. Throws when the declaration is not found or names nothing. */
export function labelDeclarationReasons() {
  const text = readFileSync(SOURCE, 'utf8');
  const m = /export type LabelDeclarationReason\s*=([^;]*);/.exec(text);
  if (!m) throw new Error(`no \`export type LabelDeclarationReason = ...;\` in ${SOURCE}`);
  const reasons = [...m[1].matchAll(/'([^']+)'/g)].map(x => x[1]);
  if (reasons.length === 0) throw new Error(`LabelDeclarationReason in ${SOURCE} names no reason`);
  return [...new Set(reasons)].sort();
}
