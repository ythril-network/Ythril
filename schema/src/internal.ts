/**
 * `@ythril-network/schema/internal` — what the Ythril server shares with this package beyond the schema API: the text renderer its logger
 * formats lines with, the bounded cache, the plain-object and object-internals questions, the canonical JSON text, and the rule
 * engine's compile hook its evaluator runs. Each is defined here once and re-exported by the server module that used to define it.
 * And the schema helpers only the server calls (Q-668): the meta merges, the reads of a peer's and a stored meta, the library
 * installer, and the `$ref` finders and their wording behind `libraryRefRefusal` — kept out of the app entry, whose names are a list.
 *
 * Not a stable API for an app: it moves with the server. An app imports `@ythril-network/schema`.
 */
export * from './index.js';
export {
  findBrokenLibraryRefs, findWrongKindLibraryRefs, brokenRefsError, wrongKindRefsError, withoutBrokenLibraryRefs,
  readPeerMeta, readStoredMeta, withoutContradictoryDeclarations, withTypeSchemas, derivedFromStored, placeUnder, TYPE_NAME_MAX, TypeNameZ,
  isDeclarableTypeName,
} from './space-meta.js';
export type { PeerMetaParse } from './space-meta.js';
export {
  typeSchemasRefusal, typeSchemasRefusalBody, entryDeclarationRefusal, relationDeclarationsOf, ownFixedLabelsOf, TYPE_RELATION_REFUSED,
  LABEL_DECLARATION_REFUSED,
  type TypeSchemasRefusalOptions, type TypeSchemasRefusal, type RdfSwitch, type TypeRelationCause, type TypeRelationCauses,
  type LabelDeclarationCause, type LabelDeclarationCauses, type TypeSchemasRefusalCauses,
} from './validate.js';
export {
  rdfSwitchWarning, RDF_SWITCHED_OFF, RDF_SWITCHED_ON, type RdfSwitchUse, type RdfSwitchWarning, type RdfSwitchDryRun,
} from './rdf-switch-warning.js';
export {
  labelReadings, typeDeclarationIssues, labelDeclarationIssues, declarationPlace, storedSideOfInversePair, endTypesAsDeclared, declaredLabelOf,
  LABEL_HIERARCHY_FIELDS, withoutEntityPrefix, SERVER_WRITTEN_EDGE_LABELS, LINK_EDGE_LABELS, RESERVED_EDGE_LABELS,
  type LabelReadings, type LabelReading, type LabelDeclarationIssue, type LabelDeclarationReason, type InverseSide,
} from './schema-closure.js';
export {
  typeRelationIssues, typeClosure, relationPlace, withoutContradictoryRelations, RELATION_KINDS, declaredRelationFields, entityAncestorsIn,
  noteStoredForm, storedFormOf,
  type TypeRelationIssue, type TypeRelationReason, type TypeClosure, type EntityAncestors,
} from './type-closure.js';
export { effectiveTypeSchemas, inheritedFromOf, alsoPatternsOf } from './type-fold.js';
export { HIERARCHY_SIZE_MAX, hierarchyBuildCount } from './hierarchy.js';
export { byCodePoint, firstOf } from './names-in-a-refusal.js';
export { mergeMetaFields, mergeTypeDefinition, eachTypeDefinition, boundedNames } from './meta-fields.js';
export { recordRenames, recordedRenameSteps, sameStepSource, RENAMED_FROM_MAX, type RecordedRename, type RenameMeta } from './renamed-from.js';
export { isWritableIri } from './iri.js';
export { useSchemaLibrary } from './library.js';
export { LruMap, type LruWeight } from './lru-map.js';
export { isPlainObject, ownValue } from './plain-object.js';
export { isObjectInternalKey, isObjectPrototypeName } from './object-internal-keys.js';
export { canonicalJson } from './canonical-json.js';
export { schemaFingerprintTextOf, SCHEMA_FINGERPRINT_FORMAT, SCHEMA_FINGERPRINT_FIELD, isSchemaFingerprint, type FingerprintedMeta } from './schema-fingerprint.js';
export { errorHeader, textOf, render, escapeLineBreaks, redact, redactSecrets, logSafe } from './text.js';
export {
  ruleEngine, ENGINE_INPUT_CAPS, compileRule, propertiesNamedIn, rulesIn, namesKinds, spaceRuleKinds, conditionIssues, ruleLimits, underSmallerRuleLimits,
  type CompiledRule, type Refs, type RuleLimits, type StoredRule,
} from './rules.js';
export { patternParts } from './rule-patterns.js';
export {
  CONVERSION_STEPS_MAX, CONVERSION_VALUES_MAX, CONVERSION_CASES_MAX, ConversionStepZ, ConvertRecordsZ, canonicalConvertRecordsText,
  conversionStepIssues, convertedRecord, unitStampsOf, targetsOf, afterNameOf,
  type ConversionStep, type ConvertedRecordOptions, type ConvertRecords, type ConversionIssueCode, type ConversionStepIssue, type ConversionMeta,
  type ConversionCheckOptions, type ConditionJudge, type RecordChange, type NotConvertible,
} from './conversion-steps.js';
