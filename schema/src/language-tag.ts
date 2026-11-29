/**
 * Is this text a language tag, and what is its canonical spelling (Q-989)? The one reader of a language tag, for the companion keys
 * of a property in several languages (`label@de`), every door that writes one, RDF export and import, and both editors.
 *
 * ## The rule
 *
 * A tag is valid when it parses under the RFC 5646 grammar (section 2.1) and its language, extlang, script, region and variant
 * subtags are in the IANA Language Subtag Registry (section 2.2.9; deprecated subtags stay valid); no variant and no extension
 * singleton is repeated. An RDF 1.2 base direction (`--ltr`, `--rtl`, the Turtle spelling `"x"@ar--rtl`) is split off first. The
 * answer is spelled in RFC 5646 canonical case (section 2.1.1: language lower, script title, region upper, the rest lower; a
 * grandfathered tag as the registry spells it). No alias replacement: `iw` stays `iw`, so a value round-trips through RDF unchanged.
 *
 * ## What it prevents
 *
 * A reader that takes `english` as a tag, or spells `zh-hant` two ways, stores two keys for one language and refuses on one door what
 * another accepts. The length bound sits first, so no caller can hand the grammar an unbounded string, and every refusal quotes its
 * input through `peerText`, so a 200-character key cannot make the sentence a payload. `unit` is never a tag: a 4-letter primary
 * subtag is reserved by RFC 5646 and the registry holds none, so `weight@unit` cannot be read as a language.
 *
 * Browser-safe: imports only the generated subtag list and the package's text quoting, never a Node module or zod
 * (`the-companions-entry-imports-no-node-module.test.js`).
 */
import { LANGUAGE_SUBTAGS } from './language-subtags.js';
import { peerText } from './text.js';

/** The longest tag read, direction included; a longer input is refused before any parse. A property key is at most 200. */
export const LANGUAGE_TAG_MAX = 64;

/** A valid tag. `tag` is the canonical spelling with the direction (`ar--rtl`), `language` without it (`ar`): two keys are one language when their `language` is equal. */
export interface LanguageTag {
  readonly tag: string;
  readonly language: string;
  readonly direction?: 'ltr' | 'rtl';
}

/** Why a tag is refused: its length or type, the grammar, a subtag the registry lacks, a repeated variant or extension singleton. */
export type LanguageTagRefusalReason = 'shape' | 'grammar' | 'unregistered' | 'repeated-variant' | 'repeated-singleton';

/** A refused tag: the one code, the reason, and the one sentence every reason gives. */
export interface LanguageTagRefusal {
  readonly refused: true;
  readonly code: 'language_tag_invalid';
  readonly reason: LanguageTagRefusalReason;
  readonly sentence: string;
}

/** What `canonicalLanguageTag` throws for a bad tag, carrying the refusal's reason and sentence. */
export class LanguageTagRefused extends Error {
  readonly code = 'language_tag_invalid';
  readonly reason: LanguageTagRefusalReason;
  readonly sentence: string;
  constructor(refusal: LanguageTagRefusal) {
    super(refusal.sentence);
    this.name = 'LanguageTagRefused';
    this.reason = refusal.reason;
    this.sentence = refusal.sentence;
  }
}

/** RFC 5646 section 2.1 `langtag`, read on the lower-cased text. */
const LANGTAG = /^(?<language>[a-z]{2,3}(?:-[a-z]{3}){0,3}|[a-z]{4}|[a-z]{5,8})(?:-(?<script>[a-z]{4}))?(?:-(?<region>[a-z]{2}|[0-9]{3}))?(?<variants>(?:-(?:[a-z0-9]{5,8}|[0-9][a-z0-9]{3}))*)(?<extensions>(?:-[0-9a-wy-z](?:-[a-z0-9]{2,8})+)*)(?:-(?<privateuse>x(?:-[a-z0-9]{1,8})+))?$/;
/** RFC 5646 section 2.1 `privateuse` as a whole tag. */
const PRIVATE_USE = /^x(?:-[a-z0-9]{1,8})+$/;
/** The RDF 1.2 base direction at the end of a tag. */
const DIRECTION = /--(ltr|rtl)$/i;

/** One subtag class: the single subtags, and the private-use ranges written `a..b` (bounds of one length, compared as text). */
interface SubtagClass { readonly single: ReadonlySet<string>; readonly ranges: ReadonlyArray<readonly [string, string]> }

interface Registry {
  readonly language: SubtagClass;
  readonly extlang: SubtagClass;
  readonly script: SubtagClass;
  readonly region: SubtagClass;
  readonly variant: SubtagClass;
  /** Lower-cased grandfathered tag to the registry's spelling. */
  readonly grandfathered: ReadonlyMap<string, string>;
}

let registry: Registry | undefined;

function subtagClass(list: string): SubtagClass {
  const single = new Set<string>();
  const ranges: Array<readonly [string, string]> = [];
  for (const s of list.split(' ')) {
    if (!s) continue;
    const [a, b] = s.split('..');
    if (b !== undefined && a !== undefined) ranges.push([a, b]);
    else single.add(s);
  }
  return { single, ranges };
}

/** The registry Sets, built on the first call and kept. */
function registryOf(): Registry {
  if (registry) return registry;
  const grandfathered = new Map<string, string>();
  for (const tag of LANGUAGE_SUBTAGS.grandfathered.split(' ')) if (tag) grandfathered.set(tag.toLowerCase(), tag);
  registry = {
    language: subtagClass(LANGUAGE_SUBTAGS.language),
    extlang: subtagClass(LANGUAGE_SUBTAGS.extlang),
    script: subtagClass(LANGUAGE_SUBTAGS.script),
    region: subtagClass(LANGUAGE_SUBTAGS.region),
    variant: subtagClass(LANGUAGE_SUBTAGS.variant),
    grandfathered,
  };
  return registry;
}

function registered(cls: SubtagClass, subtag: string): boolean {
  return cls.single.has(subtag) || cls.ranges.some(([a, b]) => subtag.length === a.length && subtag >= a && subtag <= b);
}

/** The one sentence a bad tag is refused with: the reader's and a schema violation's (`language_tag_invalid`), so the two cannot differ. */
export function languageTagSentence(input: unknown): string {
  const quoted = peerText(typeof input === 'string' ? input : String(input), { max: LANGUAGE_TAG_MAX });
  return `"${quoted}" is not a language tag. Use a code such as en or en-GB.`;
}

function refusal(input: unknown, reason: LanguageTagRefusalReason): LanguageTagRefusal {
  return { refused: true, code: 'language_tag_invalid', reason, sentence: languageTagSentence(input) };
}

function answer(body: string, direction: 'ltr' | 'rtl' | undefined): LanguageTag {
  return direction ? { tag: `${body}--${direction}`, language: body, direction } : { tag: body, language: body };
}

/** Read `input` as a language tag: its canonical spelling, or a refusal with the reason and the one sentence. Never throws. */
export function readLanguageTag(input: string): LanguageTag | LanguageTagRefusal {
  if (typeof input !== 'string' || input.length === 0 || input.length > LANGUAGE_TAG_MAX) return refusal(input, 'shape');
  const dir = DIRECTION.exec(input);
  const direction = dir ? (dir[1]!.toLowerCase() as 'ltr' | 'rtl') : undefined;
  const low = (dir ? input.slice(0, dir.index) : input).toLowerCase();
  const reg = registryOf();
  const grandfathered = reg.grandfathered.get(low);
  if (grandfathered) return answer(grandfathered, direction);
  if (PRIVATE_USE.test(low)) return answer(low, direction);
  const g = LANGTAG.exec(low)?.groups;
  if (!g || g.language === undefined) return refusal(input, 'grammar');
  const [language = '', ...extlangs] = g.language.split('-');
  if (!registered(reg.language, language)) return refusal(input, 'unregistered');
  if (extlangs.some(e => !registered(reg.extlang, e))) return refusal(input, 'unregistered');
  if (g.script !== undefined && !registered(reg.script, g.script)) return refusal(input, 'unregistered');
  if (g.region !== undefined && !registered(reg.region, g.region)) return refusal(input, 'unregistered');
  const variants = g.variants ? g.variants.slice(1).split('-') : [];
  if (new Set(variants).size !== variants.length) return refusal(input, 'repeated-variant');
  if (variants.some(v => !registered(reg.variant, v))) return refusal(input, 'unregistered');
  // An extension subtag is 2 to 8 characters, so the one-character segments of the extensions are exactly their singletons.
  const singletons = g.extensions ? g.extensions.slice(1).split('-').filter(s => s.length === 1) : [];
  if (new Set(singletons).size !== singletons.length) return refusal(input, 'repeated-singleton');
  let body = g.language;
  if (g.script !== undefined) body += `-${g.script.charAt(0).toUpperCase()}${g.script.slice(1)}`;
  if (g.region !== undefined) body += `-${g.region.toUpperCase()}`;
  body += `${g.variants ?? ''}${g.extensions ?? ''}${g.privateuse !== undefined ? `-${g.privateuse}` : ''}`;
  return answer(body, direction);
}

/** The canonical tag of `input`; throws `LanguageTagRefused` for a bad one, never answering empty. */
export function canonicalLanguageTag(input: string): LanguageTag {
  const read = readLanguageTag(input);
  if ('refused' in read) throw new LanguageTagRefused(read);
  return read;
}
