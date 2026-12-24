/**
 * Takes the configured model keys out of a text that people who are no administrators may read.
 *
 * A model server that refuses a call can repeat the key it was sent. Its answer becomes the reason stored on a failed job or run, and the
 * answer to a search. So the two readers of such an answer (`util/bounded-read.ts`) and every place that stores a reason pass it through
 * {@link withoutModelKeys} FIRST: before anything rewrites the text (a key with a slash in it would no longer be found whole) and before
 * anything cuts it.
 *
 * The redaction in `peerText` stays needed beside this: it knows the SHAPE of a credential (`Bearer …`, a password in a web address), and this
 * knows the VALUES, wherever they stand in a sentence.
 */
import {
  getDocAssistApiKey, getDocAssistFallbackApiKey, getEmbeddingApiKey, getMediaEmbeddingConfig, getNliApiKey, getRerankApiKey, getSecrets,
} from './loader.js';
import { getDecisionApiKey } from './decision-model.js';
import type { ModelSlot } from './model-slots.js';

type KeyReader = () => string | undefined;

const visionKey: KeyReader = () => getMediaEmbeddingConfig().vision?.apiKey;

/** The keys each model slot is called with. A record over all slots, so a new slot does not compile until it says where its key is. */
const KEYS_OF_SLOT: Record<ModelSlot, readonly KeyReader[]> = {
  vision: [visionKey],
  stt: [() => getMediaEmbeddingConfig().stt?.apiKey],
  embedding: [getEmbeddingApiKey],
  rerank: [getRerankApiKey],
  nli: [getNliApiKey],
  assist: [getDocAssistApiKey, getDocAssistFallbackApiKey],
  // The page reader and its two helpers run on the vision endpoint's settings and have no key of their own.
  docVlm: [visionKey],
  docRepair: [visionKey],
  docVerify: [visionKey],
  faceExternal: [() => (getSecrets().mediaEmbedding as { faceApiKey?: string } | undefined)?.faceApiKey],
  decision: [getDecisionApiKey],
};

/** A shorter value is a placeholder such as `ollama` or `none`: taking it out would tear ordinary words out of a message. */
const SHORTEST_KEY = 8;

/** What stands where a key was. */
const KEY_MARK = '[key]';

/** The configured keys, each once. */
function configuredKeys(): string[] {
  const found = new Set<string>();
  for (const read of Object.values(KEYS_OF_SLOT).flat()) {
    try {
      const key = read()?.trim();
      if (key && key.length >= SHORTEST_KEY) found.add(key);
    } catch { /* before the setup there is no settings or secrets file, and no key in one */ }
  }
  return [...found];
}

/** The most backslashes that escape one character: `\"`, and `\\\"` inside a quoted JSON. */
const MOST_ESCAPES = 3;

/** What one backslash of a key becomes in a text that was written as JSON twice: doubled, and doubled again. */
const BACKSLASH_IN_JSON_TWICE = 4;

/** The hexadecimal digits of a `\uXXXX`. */
const UNICODE_DIGITS = 4;
const HEXADECIMAL = 16;

/** One character of a key, or a run of its backslashes, in the ways a server may write it. */
interface Piece {
  /** As it is. */
  plain: string;
  /** Letters and digits are written in no other way. */
  onlyPlain: boolean;
  /** Percent-encoded, in lower case. */
  percent: string;
  /** The hexadecimal digits of each `\uXXXX`, in lower case. */
  unicode: string[];
  /** It follows a run of backslashes, which has taken the ones that escape this character. */
  afterRun: boolean;
}

function piecesOf(key: string): Piece[] {
  return (key.match(/\\+|[^\\]/gu) ?? []).map((plain, i, all) => ({
    plain,
    onlyPlain: /^[A-Za-z\d]$/.test(plain),
    percent: Buffer.from(plain, 'utf8').toString('hex').replace(/../g, '%$&'),
    unicode: Array.from({ length: plain.length }, (_, unit) => plain.charCodeAt(unit).toString(HEXADECIMAL).padStart(UNICODE_DIGITS, '0')),
    afterRun: i > 0 && all[i - 1]!.startsWith('\\'),
  }));
}

/** Where the backslashes that stand at `at` end, `most` of them at the most. */
function afterBackslashes(text: string, at: number, most: number): number {
  let end = at;
  while (end < at + most && text[end] === '\\') end++;
  return end;
}

/** Where the `\uXXXX` at `at` ends, or -1. `bare`: its backslashes were taken already. */
function afterUnicode(text: string, at: number, hex: string, bare: boolean): number {
  const u = bare ? at : afterBackslashes(text, at, MOST_ESCAPES);
  if ((u === at && !bare) || text[u] !== 'u') return -1;
  const end = u + 1 + UNICODE_DIGITS;
  return text.slice(u + 1, end).toLowerCase() === hex ? end : -1;
}

/** Where `piece` ends if it stands at `at` in any writing, or -1. */
function afterPiece(text: string, at: number, piece: Piece): number {
  if (piece.onlyPlain) return text[at] === piece.plain ? at + 1 : -1;
  if (piece.plain.startsWith('\\')) return afterRunOfBackslashes(text, at, piece);
  if (text[at] === '%' && text.slice(at, at + piece.percent.length).toLowerCase() === piece.percent) return at + piece.percent.length;
  const start = piece.afterRun ? at : afterBackslashes(text, at, MOST_ESCAPES);
  if (text.startsWith(piece.plain, start)) return start + piece.plain.length;
  let end = at;
  for (const [unit, hex] of piece.unicode.entries()) {
    end = afterUnicode(text, end, hex, piece.afterRun && unit === 0);
    if (end < 0) return -1;
  }
  return end;
}

/**
 * Where the key's run of backslashes ends, with those that escape the character after it: in the text the two are one run, and nothing says
 * where the one stops. Doubled for each time the text was written as JSON.
 */
function afterRunOfBackslashes(text: string, at: number, run: Piece): number {
  const count = run.plain.length;
  let end = at;
  let encoded = 0;
  for (; encoded < count; encoded++) {
    const next = text.slice(end, end + 3).toLowerCase() === '%5c' ? end + 3 : afterUnicode(text, end, '005c', false);
    if (next < 0) break;
    end = next;
  }
  if (encoded === count) return afterBackslashes(text, end, MOST_ESCAPES);
  end = afterBackslashes(text, at, BACKSLASH_IN_JSON_TWICE * count + MOST_ESCAPES);
  return end - at >= count ? end : -1;
}

/** What of a key stands at one place of a text. */
interface Found {
  end: number;
  /** From where to look on. Behind a whole key; behind a beginning the last few characters again, since another key may start with them. */
  next: number;
}

/** The key of `pieces`, or a beginning of it of at least {@link SHORTEST_KEY} characters, at `at`. */
function keyAt(text: string, at: number, pieces: Piece[]): Found | null {
  const starts: number[] = [];
  let characters = 0;
  let end = at;
  for (const piece of pieces) {
    const after = afterPiece(text, end, piece);
    if (after < 0) break;
    starts.push(end);
    characters += piece.plain.length;
    end = after;
  }
  if (starts.length === pieces.length) return { end, next: end };
  return characters < SHORTEST_KEY ? null : { end, next: Math.max(at + 1, starts.at(1 - SHORTEST_KEY) ?? end) };
}

/**
 * `text` without any key this instance calls a model with, and without a beginning of one. See the module's docblock for where it has to stand.
 *
 * A server may cut the key it repeats, and anything can follow the cut: so a beginning goes WHATEVER follows it, and no list of followers is
 * kept here. The price is that "keys begin with sk-proj-" loses the prefix too, when such a key is configured.
 *
 * All keys are looked for at each place of the text, and the longest find counts. One key after the other would leak: keys of one provider
 * begin alike, and the beginning of the first would be cut out of the second, whose rest is then found by nothing.
 *
 * This lowers what a refused call can show; it is no guarantee for every way a server may write a key. Nothing may show such a text to more
 * people because it passed through here.
 */
export function withoutModelKeys(text: string): string {
  const keys = configuredKeys().map(key => ({ first: key[0]!, pieces: piecesOf(key) }));
  const starters = new Set(keys.flatMap(({ first, pieces }) => pieces[0]!.onlyPlain ? [first] : [first, '\\', '%']));
  let clean = '';
  let kept = 0;      // the text before it is in `clean`, or was a key
  for (let at = 0; at < text.length;) {
    if (!starters.has(text[at]!)) { at++; continue; }
    let found: Found | null = null;
    for (const { pieces } of keys) {
      const here = keyAt(text, at, pieces);
      if (here && (!found || here.end > found.end)) found = here;
    }
    if (!found) { at++; continue; }
    // One that starts inside the last find belongs to the same mark.
    if (at >= kept) clean += text.slice(kept, at) + KEY_MARK;
    kept = Math.max(kept, found.end);
    at = found.next;
  }
  return clean + text.slice(kept);
}
