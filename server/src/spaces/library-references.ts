/**
 * The `$ref`s a schema-library group's entries put in a space's own definitions (`POST /api/schema-library/groups/:group/apply`).
 *
 * ## What it prevents
 *
 * The same rule written at three sites of the group apply (the map the refusals judge, the map the commit writes, the map the unit check
 * prices), each with its own spelling of "a `library:<entry>` reference at `<kind>.<type>`, over what the kind already holds": a site that
 * drifted would judge or price a map the commit does not write. One function lays the references, so the three maps are one map.
 */
import { LIBRARY_REF_PREFIX } from './library-ref-name.js';
import type { SpaceMeta } from '../config/types.js';

type TypeSchemas = NonNullable<SpaceMeta['typeSchemas']>;

/** A group entry applied to a space: the kind and the type it is the definition of, and the library entry it is. */
export interface AppliedReference { knowledgeType: string; typeName: string; entryName: string }

/** `types` with each applied entry's reference at its kind and type, over whatever the kind held; `types` itself is not changed. */
export function withReferences(types: SpaceMeta['typeSchemas'], applied: readonly AppliedReference[]): TypeSchemas {
  const out: Record<string, Record<string, unknown>> = { ...types };
  for (const a of applied) out[a.knowledgeType] = { ...out[a.knowledgeType], [a.typeName]: { $ref: `${LIBRARY_REF_PREFIX}${a.entryName}` } };
  return out as TypeSchemas;
}

/** The references alone, as a map of types: what is written over a space's own definitions. */
export const referencesOf = (applied: readonly AppliedReference[]): TypeSchemas => withReferences(undefined, applied);
