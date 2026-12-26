/**
 * What a save of a schema-library entry refuses before it stores (`api/schema-library.ts`, which declares the routes): an entry filed under a
 * kind its linking spaces cannot take, an entry that contradicts itself, and one that leaves a linking space a schema its own doors would refuse.
 *
 * ## What it prevents
 *
 * - **A library save that answers in its own words.** An entry's own contradiction (an inverse name beside `symmetric`; a sub-label or an
 *   equivalent of itself, Q-778, judged where the entry is referenced under its key) was answered as a bare
 *   `{ error }` on `POST`, `PUT` and `PATCH`, so a client could not word it in the reader's language as it words the same refusal on every other
 *   save door. {@link answeredIfEntryContradicts} answers it as `label_declaration_refused` with each cause by id (Q-775 review F1), and is the one
 *   asker of the entry saves, so a fourth cannot leave it out.
 * - **A kind change that strands a reference.** {@link kindChangeRefusal}: a space that references the entry as a type of its own kind would,
 *   after the change, run fields that only mean something on another collection (Q-215).
 */
import type { Response } from 'express';
import { getConfig } from '../config/loader.js';
import { entryDeclarationRefusal, typeSchemasRefusal, typeSchemasRefusalBody, type ParsedLibraryEntry } from '../spaces/body-schemas.js';
import { currentLibraryState, libraryNamespaces, libraryRdfGuard, linksAnEntry, resolvedUnder } from '../spaces/library-terms.js';
import { hierarchyNotReadRefusal } from '../spaces/hierarchy-not-read.js';
import { libraryUsages } from '../spaces/library-usages.js';
import type { KnowledgeType, SpaceMeta } from '../config/types.js';
import { peerList, peerText } from '../util/log.js';

/** The status a schema the save doors refuse is answered with (a `$ref` or a label declaration, `typeSchemasRefusal`), as at every other door. */
export const SCHEMA_REFUSED_STATUS = 422;

/**
 * Answers a library save whose entry contradicts itself (an inverse name beside `symmetric`, and the rest of what one label decides alone; the
 * label hierarchy's reasons need the labels around it, so a group apply judges those) as every
 * save door answers a label declaration: `label_declaration_refused` and each cause by id, and says it did. `typeName` is the label the causes name.
 */
export function answeredIfEntryContradicts(res: Response, kind: KnowledgeType, typeName: string, schema: unknown): boolean {
  const refusal = entryDeclarationRefusal(kind, typeName, schema);
  if (!refusal) return false;
  res.status(SCHEMA_REFUSED_STATUS).json(typeSchemasRefusalBody(refusal));
  return true;
}

/**
 * The refusal of a library write for the schema it would leave a space that links an entry: such a space holds the entry's definition without storing it, so
 * an edit of the entry reaches it past its own doors. Each space is judged with its map resolved under the library before and after, so what it already held
 * through the entry is no change. `null` when no space is given anything to refuse.
 *
 * - RDF off: a type relation its own doors would refuse (final review SU3). An entry that got `subTypeOf` reached the space unjudged, and RDF read it the
 *   moment the space was switched on.
 * - RDF on: an entry that brings what the space's types inherit past the limit, after which it would read no hierarchy of that kind (Q-1256).
 *
 * It lives here, not in `library-terms.ts`, which `body-schemas.ts` reaches at runtime: importing the schema refusal there closed an import cycle.
 */
function linkedSchemaRefusal(next: readonly ParsedLibraryEntry[]): { status: number; body: Record<string, unknown> } | null {
  const before = currentLibraryState();
  const after = { library: next, namespaces: libraryNamespaces() };
  for (const space of getConfig().spaces) {
    const meta = space.meta;
    if (meta?.typeSchemas === undefined || !linksAnEntry(meta, [...before.library, ...next])) continue;
    const held = resolvedUnder(meta, before), left = resolvedUnder(meta, after);
    const body = meta.rdf?.enabled === true ? hierarchyNotReadRefusal(held, left, next)?.body : relationsWhileOffRefusal(held, left, next);
    if (body) return { status: SCHEMA_REFUSED_STATUS, body: { ...body, error: `in space ${peerText(space.id)}: ${body.error}`, space: space.id } };
  }
  return null;
}

function relationsWhileOffRefusal(held: SpaceMeta, left: SpaceMeta, library: readonly ParsedLibraryEntry[]): ReturnType<typeof typeSchemasRefusalBody> | undefined {
  const refusal = typeSchemasRefusal(left.typeSchemas, { library, before: held.typeSchemas, rdf: { before: false, after: false } });
  return refusal === null ? undefined : typeSchemasRefusalBody(refusal);
}

/**
 * The refusal of a library edit that saves `next`: the schema it would leave a space that links an entry, else the RDF terms it would clash or rename
 * (`libraryRdfGuard`). The schema first: past the limit a property has other addresses, since nobody reads any more what declares it above, and a caller
 * told of a rename would be told the consequence. `null` when neither.
 */
export function libraryEditRefusal(next: readonly ParsedLibraryEntry[], rebase: boolean): { status: number; body: Record<string, unknown> } | null {
  return linkedSchemaRefusal(next) ?? libraryRdfGuard(getConfig().spaces, currentLibraryState(), { library: next, namespaces: libraryNamespaces() }, rebase);
}

/**
 * Why an entry cannot be filed under another kind, or `undefined` when it can: a space that references it as a type of its OWN kind
 * would, after the change, take fields that only mean something on another collection (`Q-215`). Named by space, so the operator knows
 * which reference to move first.
 */
export function kindChangeRefusal(name: string, newKind: KnowledgeType): string | undefined {
  const holding = (libraryUsages(getConfig().spaces).get(name) ?? []).filter(u => u.knowledgeType !== newKind);
  if (holding.length === 0) return undefined;
  const spaces = [...new Set(holding.map(u => u.spaceId))];
  return `Library entry '${name}' is referenced as a ${holding[0]!.knowledgeType} type by ${peerList(spaces, ', ')} and cannot be filed under ${newKind}: `
    + 'those spaces would run fields that only mean something on another collection. Move the references first.';
}
