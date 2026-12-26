/**
 * The refusal of a save after which a space could no longer read what its types, or its edge labels, inherit from each other (Q-1256).
 *
 * ## What it prevents
 *
 * A limit that one door does not ask is no limit. Every door judges what it WRITES (`typeSchemasRefusal`), and what a space RUNS can be more: its own
 * definitions lie under each network's layer, and a type can be a library entry. Each of them within the limit, they can pass it together, and then the
 * space would read no hierarchy of that kind although every save was accepted.
 *
 * ## The rule
 *
 * - Asked with the schema the space runs before the save and the one it would run after it, each `$ref` resolved.
 * - Refused only for a kind that the space reads now and would not read afterwards: a space that is past the limit already can still be changed.
 * - In the words of every other door. What the two parts contradict in one another besides is no reason to refuse here; it is left out and named, as before.
 */
import { rdfIsOn } from '@ythril-network/schema/internal';
import type { SpaceMeta } from '../config/types.js';
import { typeSchemasRefusal, typeSchemasRefusalBody, type ParsedLibraryEntry } from './body-schemas.js';
import { reservedEdgeNames } from './reserved-edge-names.js';
import { kindsNotRead } from './schema-validation.js';

/** The status of a schema that a save door refuses. */
const NOT_READ_STATUS = 422 as const;

/** The refusal of the save that leads from `before` to `after`, or `undefined`. `library`: the entries as the save leaves them, when it changes them. */
export function hierarchyNotReadRefusal(
  before: SpaceMeta, after: SpaceMeta, library?: readonly ParsedLibraryEntry[],
): { status: typeof NOT_READ_STATUS; body: ReturnType<typeof typeSchemasRefusalBody> } | undefined {
  const unread = kindsNotRead(after);
  if (unread.length === 0) return undefined;
  const already = kindsNotRead(before);
  if (unread.every(kind => already.includes(kind))) return undefined;
  // Nothing is WRITTEN here: a reference nobody can resolve is no fault of this save.
  const refusal = typeSchemasRefusal(undefined, {
    after: after.typeSchemas, before: before.typeSchemas, rdf: { before: rdfIsOn(before), after: rdfIsOn(after) }, reserved: reservedEdgeNames(), ...(library ? { library } : {}),
  });
  return refusal === null ? undefined : { status: NOT_READ_STATUS, body: typeSchemasRefusalBody(refusal) };
}
