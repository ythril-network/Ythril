/**
 * Which language does this record answer in, for this ask? (Q-998)
 *
 * A property a type marks `carries: { kind: 'languages' }` keeps each language under a companion key (`label@de`, Q-989). A read that asks
 * `lang` gets one language per marked property under the plain key: RFC 4647 section 3.4 lookup of the asked range over the stored tags,
 * else the plain value, else the first stored tag in canonical order; every language companion of that property is removed, and
 * `languages: {<property>: <tag given, with its direction> | null}` says which one each property answers in (`null`: the plain value).
 *
 * ## What it prevents
 *
 *  - **A reply that changes when nobody asked.** Without an ask `inLanguage` returns the record itself and `chooseThenProject` is the
 *    caller's projection alone, so every reply without `lang` is byte for byte what it was. The guarantee is inside, not at each door.
 *  - **A projection that hides the choice.** A store read projected to `{"properties.label": 1}` would read the plain key only and answer the
 *    plain text with `null`; `projectionForLanguageRead` reads `properties` whole and the type key, and the caller's projection is applied
 *    after the choice. `languages` names only the properties the projected record still holds.
 *  - **Two accounts of the parameter.** `LANG_SCHEMA` is the one declaration every read tool spreads, so name, meaning and wording live here.
 *
 * Keys of other properties, and a quantity's `<q>@unit`, are never touched. Cost: one `companionsOf` and one more
 * pass over the keys per record answered with an ask, however many properties the type marks.
 */
import { readLanguageTag, companionOf, companionsOf, LANGUAGE_TAG_MAX, type LanguageTag } from '@ythril-network/schema';
import type { KnowledgeType, SpaceMeta } from '../config/types.js';
import { applyProjection, normaliseProjection, type NormalisedProjection } from './projection.js';
import { typeSchemaOf } from './converted-values.js';
import { toolRefusalOfAct, BAD_LANG } from '../util/errors.js';

/** The `lang` parameter of every read tool that returns record bodies: spread into its input schema. */
export const LANG_SCHEMA = {
  lang: {
    type: 'string',
    maxLength: LANGUAGE_TAG_MAX,
    description: 'Answer each property marked as text in several languages in ONE language: a BCP 47 tag such as de or de-AT. Each such property '
      + 'is answered under its plain key, in the language RFC 4647 lookup picks (de-AT falls back to de, never the other way), else its plain value, '
      + 'else its first stored language; its other language keys are left out, and `languages` on each record says which language each property '
      + 'gave (the tag, or null for the plain value). Omit it to get every language key as stored. Costs nothing on records of no marked property.',
  },
} as const;

/** The asked language, none, or the tag reader's refusal. One range only: a list or `*` is refused by the reader. */
export function readLangAsk(args: Readonly<Record<string, unknown>>): { ask?: LanguageTag } | { error: string } {
  const raw = args['lang'];
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'string') return { error: '`lang` must be one language tag, such as de or en-GB.' };
  const read = readLanguageTag(raw);
  return 'refused' in read ? { error: read.sentence } : { ask: read };
}

/** The status a `lang` the tag reader refuses is answered with. */
const BAD_REQUEST = 400;

/**
 * The asked language, or `undefined` when none was asked; a `lang` the tag reader refuses is thrown as a `400` with `code: 'bad_lang'`, the same
 * body on every door. The one reading a tool handler makes, before it reads anything, so none repeats the throw or answers it without the code.
 * @throws ToolRefusal (400, {@link BAD_LANG})
 */
export function langOf(args: Readonly<Record<string, unknown>>): LanguageTag | undefined {
  const read = readLangAsk(args);
  if ('error' in read) throw toolRefusalOfAct(BAD_REQUEST, read.error, { error: read.error, code: BAD_LANG });
  return read.ask;
}

/**
 * RFC 4647 section 3.4 lookup of `range` over `available` (each a canonical language tag without direction): the range progressively
 * truncated from the end, a singleton dropped with the subtag after it, until a tag matches. Canonical spelling makes the case-insensitive
 * match an equality. Never widens: `de` does not pick `de-CH`.
 */
export function lookupLanguage(range: LanguageTag, available: Iterable<string>): string | undefined {
  const have = new Set(available);
  const subtags = range.language.split('-');
  while (subtags.length > 0) {
    const tag = subtags.join('-');
    if (have.has(tag)) return tag;
    subtags.pop();
    if (subtags.length > 0 && subtags[subtags.length - 1]!.length === 1) subtags.pop();
  }
  return undefined;
}

type Doc = Record<string, unknown>;
const isPlain = (v: unknown): v is Doc => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * `record` answering in `ask`: each marked property's chosen text under its plain key, its language companions removed, and `languages`
 * added. `kind` is the record's knowledge kind (`entity`, `edge`, ...). The record itself when `ask` is undefined.
 */
export function inLanguage<T extends object>(record: T, kind: string, meta: SpaceMeta | undefined, ask: LanguageTag | undefined): T {
  if (!ask) return record;
  const rec = record as unknown as Doc;
  const languages: Record<string, string | null> = {};
  const type = typeSchemaOf(meta, kind as KnowledgeType, rec);
  const props = rec['properties'];
  const marked = Object.entries(type?.propertySchemas ?? {}).filter(([, p]) => p?.carries?.kind === 'languages').map(([name]) => name);
  if (!type || !isPlain(props) || marked.length === 0) return { ...rec, languages } as unknown as T;
  const read = companionsOf(props, type);
  // Every language key goes, in one pass for all marked properties, so each stored key's language is read once here however many are marked.
  const out: Doc = Object.fromEntries(Object.entries(props).filter(([key]) => companionOf(key, type).kind !== 'language'));
  for (const property of marked) {
    const found = read.byProperty.get(property);
    const langs = found?.languages ?? new Map();
    const hit = lookupLanguage(ask, langs.keys());
    if (hit !== undefined) {
      const chosen = langs.get(hit)!;
      out[property] = chosen.value;
      languages[property] = chosen.tag.tag;
    } else if (Object.hasOwn(props, property)) {
      languages[property] = null;
    } else if (langs.size > 0) {
      const first = [...langs.values()].sort((a, b) => (a.tag.tag < b.tag.tag ? -1 : a.tag.tag > b.tag.tag ? 1 : 0))[0]!;
      out[property] = first.value;
      languages[property] = first.tag.tag;
    }
  }
  return { ...rec, properties: out, languages } as unknown as T;
}

/**
 * `record` answering in `ask`, then projected by the caller's projection, with `languages` naming only the properties the projected record
 * still holds. Without an ask it is `applyProjection(record, projection)` and nothing else.
 */
export function chooseThenProject(record: object, kind: string, meta: SpaceMeta | undefined, ask: LanguageTag | undefined,
  projection: NormalisedProjection | undefined): Doc {
  if (!ask) return applyProjection(record, projection);
  const { languages, ...rest } = inLanguage(record, kind, meta, ask) as unknown as Doc & { languages: Record<string, string | null> };
  const projected = applyProjection(rest, projection);
  const props = projected['properties'];
  const kept = Object.fromEntries(Object.entries(languages).filter(([p]) => isPlain(props) && Object.hasOwn(props, p)));
  return { ...projected, languages: kept };
}

/** The keys a choice reads beside `properties`: the type key and the space whose meta answers it. */
const keysForChoice = (kind: string): string[] => [kind === 'edge' ? 'label' : 'type', 'spaceId'];

/**
 * The store projection that serves a `lang` reply, and the finish that chooses and then applies the caller's projection. `properties` is read
 * whole and the type key and `spaceId` are kept whatever the caller's projection says; the finish takes them off again by projecting.
 */
export function projectionForLanguageRead(projection: Doc | undefined, kind: string): {
  read: Doc | undefined;
  finish: (row: object, meta: SpaceMeta | undefined, ask: LanguageTag | undefined) => Doc;
} {
  const norm = normaliseProjection(projection);
  const finish = (row: object, meta: SpaceMeta | undefined, ask: LanguageTag | undefined) => chooseThenProject(row, kind, meta, ask, norm);
  if (!projection || !norm) return { read: projection, finish };
  const keep = keysForChoice(kind);
  const underProperties = (k: string) => k === 'properties' || k.startsWith('properties.');
  const read: Doc = {};
  for (const [k, v] of Object.entries(projection)) {
    if (underProperties(k)) continue;
    if (!norm.include && keep.includes(k)) continue;
    read[k] = v;
  }
  // An inclusion reads the whole bag and the keys the choice needs; this is a store PROJECTION, never a write of the bag.
  return { read: norm.include ? { ...read, ...Object.fromEntries(['properties', ...keep].map(k => [k, 1])) } : read, finish };
}
