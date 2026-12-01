/**
 * `@ythril-network/schema/companions`: the language-tag reader, the companion-key naming rule and the IANA subtag list, for a
 * browser as well as a server (Q-989).
 *
 * The package's main entry is not browser-safe (it imports `node:util` and zod); this entry and everything it imports use neither,
 * held by `the-companions-entry-imports-no-node-module.test.js`. The main entry re-exports the same names, so a server and a client
 * read companion keys by the one rule.
 */
export {
  LANGUAGE_TAG_MAX, LanguageTagRefused, readLanguageTag, canonicalLanguageTag, languageTagSentence,
  type LanguageTag, type LanguageTagRefusal, type LanguageTagRefusalReason,
} from './language-tag.js';
export {
  companionOf, companionKey, companionsOf, declaredCompanionClashes, companionKindSentence, languageRepeatedSentence,
  type Companion, type CompanionCode, type CompanionIssue, type PropertyCompanions, type RecordCompanions,
} from './companion-keys.js';
export { LANGUAGE_SUBTAGS } from './language-subtags.js';
// Q-1004: which companion row goes on which key, the one placement the server's validator and the record drawer read.
export {
  companionViolations, unitUnknownSentence, type CompanionViolation, type CompanionRow, type CompanionUnitReason,
} from './companion-violations.js';
