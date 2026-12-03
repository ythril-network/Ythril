/**
 * The names the schema package's app entry (`.`) exports: the ONE list, for the gates that hold something else to it.
 *
 * ## The question it answers
 *
 * *"Which values and which types is the package's public surface?"* Two gates ask it: the surface test
 * (`the-schema-packages-app-entry-names-a-fixed-surface.test.js`, which holds the built entry to these lists) and the README gate
 * (`the-schema-readme-names-every-name-of-the-app-entry.test.js`, which holds `schema/README.md`'s export table to them). A copy in
 * the second would drift from the first on the day an export is added, and the README would then be held to a surface that no longer
 * exists.
 *
 * A new public name is a deliberate edit here, in the same change as the export and the README row.
 */

/** The app entry's values. */
export const APP_VALUES = [
  'ALL_VIEW_FIELDS', 'BOOLEAN_MERGE_FNS', 'ConvertRecordsZ', 'DATE_PASSED_VALUES', 'ENUM_LITERAL_MAX', 'EndpointMemberZ', 'InlineTypeSchemaZ', 'KNOWLEDGE_TYPES',
  'LIBRARY_REF_PREFIX', 'LIBRARY_SCHEMA_KEYS', 'LOG_VALUE_MAX', 'LONGEST_CHECKED_STRING', 'MAX_APPLICABLE_RULES', 'MAX_MESSAGE_LENGTH',
  'MAX_PATTERN_LENGTH', 'MAX_RULES_PER_SPACE', 'MAX_RULES_PER_TYPE', 'MAX_RULE_LENGTH', 'MAX_UNKNOWN_NAMES', 'MERGE_FNS',
  'META_FIELD_KINDS', 'NAME_QUOTED', 'NUMERIC_MERGE_FNS', 'PER_TYPE_META_FIELD', 'PROPERTY_DESCRIPTION_MAX', 'PropertySchemaZ',
  'REDOS_REFUSAL', 'REFUSAL_NAMES_MAX', 'RULE_NAME_PATTERN', 'SCHEMA_DESCRIPTION_MAX', 'SERVER_OWNED_META_FIELDS', 'SPACE_PURPOSE_MAX',
  'SpaceMetaBody', 'SpaceRuleZ', 'TypeRuleZ', 'TypeSchemaZ', 'TypeSchemasZ', 'UNTRANSLATED_REASONS', 'VIEW_FIELDS', 'applicableRuleIssues',
  'collectionScopeIssues', 'currentSchemaLibrary', 'hasReDoSRisk', 'libraryDefinitionOf', 'libraryDeletePathProblem',
  'libraryEntryNameOf', 'libraryRefRefusal', 'metaFieldKind', 'parseInlineDefinition', 'parseSpaceMeta', 'parseTypeSchema', 'peerList',
  'peerText', 'readingStoredRules', 'refusalOfParse', 'ruleMapIssues', 'spaceRuleIssues', 'stripServerOwnedMeta',
  'takeBackLibraryDefinition', 'typeRuleIssues', 'typesOfSpaceMeta', 'unknownMetaFields', 'unrecognizedKeysIssue', 'validateSpaceMeta',
  'withSchemaLibrary',
  // Q-748 (bundle-269 slice A): the RDF names.
  'IriZ', 'NamespaceIriZ', 'BaseIriZ', 'PrefixZ', 'RESERVED_PREFIXES', 'IRI_MAX', 'RDF_BASE_EPOCH_MAX', 'RDF_ADOPTED_EPOCH_MAX', 'iriSegment', 'iriFragment',
  // Q-989: the language-tag reader and the companion-key naming rule (also the ./companions entry).
  'LANGUAGE_TAG_MAX', 'LanguageTagRefused', 'readLanguageTag', 'canonicalLanguageTag', 'companionOf', 'companionKey', 'companionsOf',
  // Q-993: the one wording of each companion refusal, which a server row and the drawer both render.
  'languageTagSentence', 'companionKindSentence', 'languageRepeatedSentence',
  'declaredCompanionClashes', 'LANGUAGE_SUBTAGS',
  // Q-990: the UCUM converter (also the ./units entry, all but defaultUcumTable).
  'UCUM_CODE_MAX', 'UCUM_TABLE_SOURCE', 'UCUM_TABLE_VERSION', 'UcumRefused', 'UcumTableRefused', 'readUcumTable', 'readUcum', 'ucumConvert',
  'ucumComparable', 'suggestUcum', 'ucumRefusalSentence', 'defaultUcumTable', 'loadedUcumTable',
  // Q-1004: which companion row goes on which key (also ./companions); Q-1005: a unit described from the table (also ./units).
  'companionViolations', 'unitUnknownSentence', 'describeUcum',
  // Q-769/Q-770: what the RDF switch gives a space, so an app reads a schema as the server does.
  'RDF_FIXED_DEFINITIONS', 'RDF_FIXED_LABELS', 'RDF_TYPE_RELATION_FIELDS', 'withRdfFixedDefinitions', 'isFixedDefinition', 'rdfIsOn',
];

/**
 * The from-typescript entry's values (the package's `./from-typescript` export, `schema/dist/from-typescript.js`): the ONE list, held to the built
 * entry by `the-schema-packages-from-typescript-entry-names-a-fixed-surface.test.js` and to its README section by
 * `the-schema-readme-names-every-name-of-the-from-typescript-entry.test.js` (Q-687, design v3 items 1, 11, 12). The entry is behind its own
 * export and re-exported by neither `.` nor `./internal`, so none of these names is in `APP_VALUES` or `APP_TYPES`.
 */
export const FROM_TYPESCRIPT_VALUES = ['SOURCE_MAX', 'UNREPRESENTED_REASONS', 'spaceMetaFromTypeScript'];

/** The from-typescript entry's types: the call's options, its answer, and the two entries of that answer (what was not read, what was refused). */
export const FROM_TYPESCRIPT_TYPES = ['FromTypeScriptOptions', 'FromTypeScriptResult', 'NotRead', 'Refusal'];

/** The app entry's types (names with no value). */
export const APP_TYPES = [
  'BooleanMergeFn', 'ChangedRuleParts', 'ConvertRecords', 'DatePassedPolicy', 'KnowledgeType', 'MergeFn', 'MetaFieldKind', 'MetaParse',
  'MetaParseOptions', 'NumericMergeFn', 'ParseIssueLike', 'ParseRefusal', 'ParseRefusalIssue', 'ParseRefusalOptions', 'ParsedSpaceMeta',
  'ParsedTypeSchema', 'PropertySchema', 'RuleIssue', 'SchemaLibraryEntryLike', 'SchemaLibrarySource', 'SchemaRule', 'SpaceMeta',
  'SpaceSchemaRule', 'TypeSchema', 'TypeScriptOptions', 'TypeScriptSource', 'Untranslated', 'ValidateSpaceMetaOptions', 'ValidationMode',
  'ViewField', 'ViewKind', 'WrongKindLibraryRef',
  // Q-748 (bundle-269 slice A).
  'RdfSetting', 'RdfBaseConflict',
  // Q-989.
  'LanguageTag', 'LanguageTagRefusal', 'LanguageTagRefusalReason', 'Companion', 'CompanionCode', 'CompanionIssue', 'PropertyCompanions',
  'RecordCompanions',
  // Q-990.
  'UcumTable', 'UcumUnit', 'UcumKind', 'UcumRational', 'UcumRefusal', 'UcumRefusalReason',
  // Q-991.
  'PropertyCarries',
  // Q-1004, Q-1005.
  'CompanionRow', 'CompanionUnitReason', 'CompanionViolation', 'UcumDescription',
];
