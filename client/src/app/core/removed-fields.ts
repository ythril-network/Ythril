import type { KnowledgeType } from './api.types';

/**
 * What an update has to send when a field is taken out of a record (Q-1155, Q-1195): the one answer for every editor.
 *
 * An update leaves alone what it does not name, so an editor that leaves an emptied field out of its request keeps the old value stored and
 * still says "Saved". For each kind a field is one of three things:
 *
 * - removed by its name, in `deleteFields` (the server's own list, `DELETABLE_FIELDS`; `what-is-taken-out-of-the-json.spec.ts` holds the two
 *   together);
 * - cleared by a value, where the server refuses a removal by name;
 * - neither. Then it is named in `impossible`, a field this module does not know included, so that the editor says so and nobody reads silence
 *   as success.
 */
const BY_NAME: Record<KnowledgeType, readonly string[]> = {
  fact: ['description', 'tags', 'properties'],
  entity: ['description', 'tags', 'properties'],
  edge: ['description', 'tags', 'properties', 'weight', 'validFrom', 'validUntil'],
  chrono: ['description', 'tags', 'properties', 'recurrence', 'endsAt', 'confidence', 'suppressEmbeddings'],
};

const BY_VALUE: Record<KnowledgeType, Fields> = {
  fact: { type: '', linkEntities: [], superseded: false, suppressEmbeddings: false },
  entity: { type: '', superseded: false, suppressEmbeddings: false },
  edge: { type: '', superseded: false, suppressEmbeddings: false },
  chrono: { linkEntities: [], linkFacts: [], superseded: false },
};

/** The kinds whose tags the server unites with the stored ones, so that a list with one tag less removes nothing. */
const UNITES_TAGS: readonly KnowledgeType[] = ['entity', 'edge'];

type Fields = Readonly<Record<string, unknown>>;

export interface Removal {
  /** The removals by name, for the request's `deleteFields`. */
  deleteFields: string[];
  /** The fields that are cleared by a value, with that value. */
  cleared: Record<string, unknown>;
  /** The names that cannot be taken out: a field, a property, or one tag. */
  impossible: string[];
}

const isBag = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);

/** What takes everything out of the stored record `was` that `now` no longer holds. A field with another value is an edit, not a removal. */
export function removalOf(kind: KnowledgeType, was: Fields, now: Fields): Removal {
  const removal: Removal = { deleteFields: [], cleared: {}, impossible: [] };
  for (const [field, stored] of Object.entries(was)) {
    if (stored === undefined) continue;
    const gone = !Object.hasOwn(now, field);
    if (field === 'properties') {
      // One path for each stored key: a property that somebody else added since stays. A removal is a path, so a dot in a name leads elsewhere.
      if (!isBag(stored) || !(gone || isBag(now[field]))) continue;
      const kept = isBag(now[field]) ? now[field] : {};
      for (const key of Object.keys(stored).filter(k => !Object.hasOwn(kept, k))) {
        if (key.includes('.')) removal.impossible.push(key); else removal.deleteFields.push(`properties.${key}`);
      }
    } else if (field === 'tags' && !gone && UNITES_TAGS.includes(kind)) {
      const left = now[field];
      if (!Array.isArray(stored) || !Array.isArray(left)) continue;
      const missing = stored.filter(tag => !left.includes(tag));
      if (missing.length && !left.length) removal.deleteFields.push(field); else removal.impossible.push(...missing.map(String));
    } else if (gone) {
      const cleared = BY_VALUE[kind][field];
      if (BY_NAME[kind].includes(field)) removal.deleteFields.push(field);
      else if (cleared === undefined) removal.impossible.push(field);
      else if (JSON.stringify(stored) !== JSON.stringify(cleared)) removal.cleared[field] = cleared;
    }
  }
  return removal;
}
