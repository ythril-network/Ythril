/**
 * A language tag is read by one rule: the RFC 5646 grammar, its subtags looked up in the IANA Language Subtag Registry, the answer in
 * RFC 5646 canonical case, an RDF 1.2 base direction (`--ltr`, `--rtl`) split off first (Q-989).
 *
 * ## The defect this prevents
 *
 * Companion keys (`label@de`) are written by every door, read by RDF export and import and by both editors. A reader that takes
 * `english` as a tag, or spells `zh-hant` two ways, stores two keys for one language and refuses on one door what another accepts.
 * The rule is `readLanguageTag` in the schema package, and this table is its truth table: valid tags with their canonical spelling,
 * invalid ones with the reason, and the one refusal sentence every reason gives, byte for byte.
 *
 * ## What is held
 *
 * - The 32-case table of the design probe (`probe-q989-tags.mjs`, registry File-Date 2026-11-18).
 * - `iw` stays `iw`: no alias replacement, so a value round-trips through RDF unchanged.
 * - `unit` is never a tag (a 4-letter primary subtag is reserved and none is registered), so `weight@unit` cannot be read as a language.
 * - The refusal sentence for `english`, byte for byte; a 200-character input is quoted bounded, not whole.
 * - `canonicalLanguageTag` throws on a bad tag rather than answering empty.
 *
 * Run: node --test testing/standalone/a-language-tag-is-read-by-rfc-5646-and-the-registry.test.js
 * (requires a prior `npm --prefix schema run build`)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as schema from '../../schema/dist/index.js';

const { readLanguageTag, canonicalLanguageTag } = schema;

/** [input, canonical tag or null when refused, the refusal reason]. */
const TABLE = [
  ['en', 'en'], ['EN-gb', 'en-GB'], ['zh-hant', 'zh-Hant'], ['zh-hant-tw', 'zh-Hant-TW'], ['ar--rtl', 'ar--rtl'], ['AR--RTL', 'ar--rtl'],
  ['he--ltr', 'he--ltr'], ['de-AT', 'de-AT'], ['sr-latn-rs', 'sr-Latn-RS'], ['es-419', 'es-419'], ['de-ch-1901', 'de-CH-1901'],
  ['en-us-x-twain', 'en-US-x-twain'], ['x-klingon', 'x-klingon'], ['i-klingon', 'i-klingon'], ['art-lojban', 'art-lojban'],
  ['zh-yue', 'zh-yue'], ['iw', 'iw'], ['en-a-bbb-x-a-ccc', 'en-a-bbb-x-a-ccc'], ['qaa', 'qaa'], ['en-Zzzz-ZZ', 'en-Zzzz-ZZ'],
  ['english', null, 'unregistered'], ['unit', null, 'unregistered'], ['xx', null, 'unregistered'], ['en--up', null, 'grammar'],
  ['e', null, 'grammar'], ['en-', null, 'grammar'], ['en-GB-GB', null, 'grammar'], ['de-ch-1901-1901', null, 'repeated-variant'],
  ['en-a-bbb-a-ccc', null, 'repeated-singleton'], ['', null, 'shape'], ['de@x', null, 'grammar'], ['ar---rtl', null, 'grammar'],
];

describe('a language tag is read by RFC 5646 and the registry', () => {
  for (const [input, want, reason] of TABLE) {
    it(`${JSON.stringify(input)} ${want ? `is ${want}` : `is refused (${reason})`}`, () => {
      const got = readLanguageTag(input);
      if (want) {
        assert.equal(got.refused, undefined, `refused: ${got.sentence}`);
        assert.equal(got.tag, want);
        assert.equal(canonicalLanguageTag(input).tag, want);
      } else {
        assert.equal(got.refused, true, `accepted as ${got.tag}`);
        assert.equal(got.code, 'language_tag_invalid');
        assert.equal(got.reason, reason);
        assert.throws(() => canonicalLanguageTag(input), err => err.reason === reason && err.sentence === got.sentence);
      }
    });
  }

  it('the direction is split off: language is the tag without it, so ar and ar--rtl are one language', () => {
    const rtl = readLanguageTag('AR--RTL');
    assert.deepEqual({ ...rtl }, { tag: 'ar--rtl', language: 'ar', direction: 'rtl' });
    assert.deepEqual({ ...readLanguageTag('ar') }, { tag: 'ar', language: 'ar' });
    assert.equal(readLanguageTag('zh-hant-tw').language, 'zh-Hant-TW');
  });

  it('refuses english with the one sentence, byte for byte', () => {
    assert.equal(readLanguageTag('english').sentence, '"english" is not a language tag. Use a code such as en or en-GB.');
  });

  it('every reason gives the same sentence shape', () => {
    for (const input of ['', 'en--up', 'de-ch-1901-1901', 'en-a-bbb-a-ccc', 'unit']) {
      assert.match(readLanguageTag(input).sentence, /^".*" is not a language tag\. Use a code such as en or en-GB\.$/);
    }
  });

  it('a 200-character input is refused by its length and quoted bounded and escaped, not whole', () => {
    const long = 'a'.repeat(198) + '\r\n';
    const got = readLanguageTag(long);
    assert.equal(got.reason, 'shape');
    assert.ok(got.sentence.length < 160, `the sentence carries ${got.sentence.length} characters`);
    assert.ok(!/[\r\n]/.test(got.sentence), 'a line break reached the sentence');
  });

  it('a non-string is refused, never thrown on', () => {
    assert.equal(readLanguageTag(undefined).reason, 'shape');
    assert.equal(readLanguageTag(42).reason, 'shape');
  });
});
