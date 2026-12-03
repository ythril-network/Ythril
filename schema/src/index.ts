/**
 * `@ythril-network/schema` — the vocabulary of a Ythril space schema and the validator the server runs on it.
 *
 * Start with {@link validateSpaceMeta}: hand it a space meta (and the schema-library entries its `$ref`s name) and it answers what a
 * Ythril instance would answer, without one. The rest is what that call is built from, for an app that needs one piece of it: the
 * types (`TypeSchema`, `SpaceMeta`, ...), the tuples (`KNOWLEDGE_TYPES`, `MERGE_FNS`, ...), the limits, the zod bodies and the parses.
 */
export * from './vocabulary.js';
export * from './limits.js';
export * from './redos.js';
export * from './view-fields.js';
// Named, not `export *` (Q-668): a helper the server needs is not app API by being written in a module this entry re-exports. The
// server-only names (merging, peer and stored reads, the library installer, the `$ref` finders) are in `./internal`.
export {
  META_FIELD_KINDS, metaFieldKind, PER_TYPE_META_FIELD, unknownMetaFields, MAX_UNKNOWN_NAMES, type MetaFieldKind,
} from './meta-fields.js';
export * from './library-ref-name.js';
// Q-748: the address validators and the one segment encoder.
export { IRI_MAX, RDF_BASE_EPOCH_MAX, RDF_ADOPTED_EPOCH_MAX, IriZ, NamespaceIriZ, BaseIriZ, PrefixZ, RESERVED_PREFIXES, iriSegment, iriFragment } from './iri.js';
export {
  withSchemaLibrary, currentSchemaLibrary, libraryDefinitionOf, takeBackLibraryDefinition,
  type SchemaLibraryEntryLike, type SchemaLibrarySource,
} from './library.js';
export {
  MAX_RULE_LENGTH, MAX_MESSAGE_LENGTH, MAX_RULES_PER_TYPE, MAX_RULES_PER_SPACE, MAX_APPLICABLE_RULES, RULE_NAME_PATTERN,
  LONGEST_CHECKED_STRING, TypeRuleZ, SpaceRuleZ, typeRuleIssues, spaceRuleIssues, applicableRuleIssues, ruleMapIssues,
  readingStoredRules, type RuleIssue, type ChangedRuleParts,
} from './rules.js';
export {
  NAME_QUOTED, LOG_VALUE_MAX, REFUSAL_NAMES_MAX, peerText, peerList, refusalOfParse, unrecognizedKeysIssue,
  type ParseRefusal, type ParseRefusalIssue, type ParseRefusalOptions, type ParseIssueLike,
} from './text.js';
export {
  PropertySchemaZ, EndpointMemberZ, TypeSchemaZ, InlineTypeSchemaZ, TypeSchemasZ, SpaceMetaBody, collectionScopeIssues,
  SERVER_OWNED_META_FIELDS, stripServerOwnedMeta, parseSpaceMeta, parseTypeSchema, parseInlineDefinition, LIBRARY_SCHEMA_KEYS,
  libraryDeletePathProblem,
  type ParsedTypeSchema, type ParsedSpaceMeta, type MetaParse, type MetaParseOptions, type WrongKindLibraryRef,
} from './space-meta.js';
export { validateSpaceMeta, libraryRefRefusal, type ValidateSpaceMetaOptions } from './validate.js';
// Q-769/Q-770: what the RDF switch gives a space, and the type fields that only mean something with it on.
export {
  RDF_FIXED_DEFINITIONS, RDF_FIXED_LABELS, RDF_TYPE_RELATION_FIELDS, withRdfFixedDefinitions, isFixedDefinition, rdfIsOn, type TypeRelationField,
} from './rdf-fixed-definitions.js';
// The body a schema save's `convertRecords` takes (Q-745): named, because a server or an app that accepts it must parse it with the one body. The
// checks, the canonical text and what a step makes of a record are the server's (`./internal`).
export { ConvertRecordsZ, type ConvertRecords } from './conversion-steps.js';
// Q-989: the language-tag reader and the companion-key naming rule, also behind the browser-safe `./companions` entry.
export {
  LANGUAGE_TAG_MAX, LanguageTagRefused, readLanguageTag, canonicalLanguageTag, companionOf, companionKey, companionsOf,
  declaredCompanionClashes, LANGUAGE_SUBTAGS, languageTagSentence, companionKindSentence, languageRepeatedSentence,
  type LanguageTag, type LanguageTagRefusal, type LanguageTagRefusalReason, type Companion, type CompanionCode, type CompanionIssue,
  type PropertyCompanions, type RecordCompanions, companionViolations, unitUnknownSentence, type CompanionViolation, type CompanionRow,
  type CompanionUnitReason,
} from './companions.js';
// Q-990: the UCUM converter, also behind the browser-safe `./units` entry; here the shipped table is the default one.
export * from './units.js';
export { defaultUcumTable } from './ucum-default.js';
// The table a conversion with none passed uses, or why it cannot load: what a stored converted value names its table by.
export { loadedUcumTable } from './ucum.js';
export {
  typesOfSpaceMeta, UNTRANSLATED_REASONS, ENUM_LITERAL_MAX, type TypeScriptOptions, type TypeScriptSource, type Untranslated,
} from './typescript.js';
