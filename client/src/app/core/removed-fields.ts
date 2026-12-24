import type { KnowledgeType } from './api.types';
import { anySpellingOf } from './companion-keys';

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

/** An entity's type is in neither table: the server refuses an entity without one. */
const BY_VALUE: Record<KnowledgeType, Fields> = {
  fact: { type: '', linkEntities: [], superseded: false, suppressEmbeddings: false },
  entity: { superseded: false, suppressEmbeddings: false },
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
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Whether a path can name this property. A dot in it leads elsewhere, an empty part is refused, and `*` stands for every element of a list. */
const hasPath = (key: string): boolean => key !== '' && key !== '*' && !key.includes('.');
const pathOf = (key: string): string => `properties.${key}`;

/** What takes everything out of the stored record `was` that `now` no longer holds. A field with another value is an edit, not a removal. */
export function removalOf(kind: KnowledgeType, was: Fields, now: Fields): Removal {
  const removal: Removal = { deleteFields: [], cleared: {}, impossible: [] };
  for (const [field, stored] of Object.entries(was)) {
    if (stored === undefined) continue;
    const gone = !Object.hasOwn(now, field);
    if (field === 'properties') {
      // One path for each stored key: a property that somebody else added since stays.
      if (!isBag(stored) || !(gone || isBag(now[field]))) continue;
      const kept = isBag(now[field]) ? now[field] : {};
      for (const key of Object.keys(stored).filter(k => !Object.hasOwn(kept, k))) {
        if (hasPath(key)) removal.deleteFields.push(pathOf(key)); else removal.impossible.push(key || '""');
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
      else if (!same(stored, cleared)) removal.cleared[field] = cleared;
    }
  }
  return removal;
}

const pathsIn = (body: Fields): readonly unknown[] => Array.isArray(body['deleteFields']) ? body['deleteFields'] : [];

export interface Edit {
  /** The request: what was changed, added or taken out, and nothing else. */
  body: Record<string, unknown>;
  deleteFields: string[];
  impossible: string[];
}

/**
 * The update that makes the stored record `was` into `now`, for an editor that shows the whole record.
 *
 * A field or a property with the value it was loaded with is not sent: somebody may have stored another one since, and a record as the server
 * answers it holds fields that no update takes. It is sent after all when one of the `unanswered` requests, which the server may or may not
 * have stored, changed it or took it out. What such a request added is taken out like a stored value, but is not called impossible: nobody
 * knows that it is stored.
 *
 * All spellings of a language are one unit, because the server treats them as one: it takes them all with a removal and puts a new one in the
 * place of the others, except those the request writes. So when one is changed or taken out, every spelling the text holds is sent.
 *
 * A removal the person typed as `deleteFields` goes out as typed: a property it names is not sent beside it, unless they changed it as well.
 */
export function editOf(kind: KnowledgeType, was: Fields, now: Fields, unanswered: readonly Fields[]): Edit {
  const { deleteFields: known, cleared, impossible } = removalOf(kind, was, now);
  const maybe = unanswered.map(({ deleteFields: _paths, ...sent }) => removalOf(kind, sent, now));
  const found = [...known, ...maybe.flatMap(r => r.deleteFields)];
  const typed = pathsIn(now);
  const deleteFields = [...new Set([...found, ...typed as string[]])];
  const body: Record<string, unknown> = Object.assign({}, ...maybe.map(r => r.cleared), cleared, deleteFields.length ? { deleteFields } : {});

  /** Whether one of them wrote the field or took it out, or a part of it: only an object has parts that a path takes out, a list has none. */
  const touched = (field: string): boolean => unanswered.some(b => Object.hasOwn(b, field)
    || pathsIn(b).some(path => path === field || (isBag(now[field]) && String(path).startsWith(`${field}.`))));
  /** The paths an unanswered request wrote to or took out. */
  const maybeTouched = unanswered.flatMap(b => [...(isBag(b['properties']) ? Object.keys(b['properties']).map(pathOf) : []), ...pathsIn(b).map(String)]);

  for (const [field, value] of Object.entries(now)) {
    if (field === '_id' || deleteFields.includes(field) || (field === 'deleteFields' && (value === null || Array.isArray(value)))) continue;
    const stored = was[field];
    if (field === 'properties' && isBag(value) && (stored === undefined || isBag(stored))) {
      const paths = Object.keys(value).map(pathOf);
      const changed = new Set(Object.keys(value).filter(key => !stored || !Object.hasOwn(stored, key) || !same(value[key], stored[key])).map(pathOf));
      const units = new Set([...found, ...changed, ...maybeTouched, ...paths.filter(path => typed.includes(path))].map(anySpellingOf));
      const sent = Object.entries(value).filter(([key]) => {
        const path = pathOf(key);
        return (units.has(field) || units.has(anySpellingOf(path))) && (changed.has(path) || !typed.includes(path));
      });
      if (sent.length) body[field] = Object.fromEntries(sent);
    } else if (!Object.hasOwn(was, field) || !same(value, stored) || touched(field)) {
      body[field] = value;
    }
  }
  return { body, deleteFields, impossible };
}
