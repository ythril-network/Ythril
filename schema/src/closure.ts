/**
 * `@ythril-network/schema/closure`: what an edge label reads as (`schema-closure.ts`) and what the type relations of a space mean
 * (`type-closure.ts`), with the fixed RDF definitions they read, for a browser as well as a server (Q-775).
 *
 * The editor judges a draft by these very tables (`labelDeclarationIssues`, `typeRelationIssues`), finds the field a refusal's cause names
 * (`declarationPlace`, `relationPlace`) and words its reason by the package's reason types, so it reads them here instead of a copy. The
 * main entry is not browser-safe (`node:util`, zod); this entry is a leaf: schema-closure, type-closure, rdf-fixed-definitions and
 * vocabulary, no package, held by `the-closure-entry-stays-a-leaf.test.js`. The main and internal entries re-export the same names.
 */
export {
  labelReadings, typeDeclarationIssues, labelDeclarationIssues, declarationPlace, RESERVED_EDGE_LABELS,
  type LabelReadings, type LabelReading, type LabelDeclarationIssue, type LabelDeclarationReason,
} from './schema-closure.js';
export {
  typeRelationIssues, typeClosure, relationPlace, withoutContradictoryRelations, RELATION_KINDS, effectiveTypeSchemas, inheritedFromOf, alsoPatternsOf,
  declaredRelationFields, type TypeRelationIssue, type TypeRelationReason, type TypeClosure,
} from './type-closure.js';
export {
  RDF_FIXED_DEFINITIONS, RDF_FIXED_LABELS, RDF_TYPE_RELATION_FIELDS, rdfIsOn, withRdfFixedDefinitions, isFixedDefinition, type TypeRelationField,
} from './rdf-fixed-definitions.js';
