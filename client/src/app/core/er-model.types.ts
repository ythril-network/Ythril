/**
 * The entity-relationship model types. Moved out of `api.types.ts` (bundle-26), which is past its size limit: the group is
 * self-contained (it names no other type of that file), and `api.types.ts` re-exports it so every importer keeps its path.
 *
 * A space's entity-relationship model, inferred from the schema AND from what is stored.
 *
 * The server derives both halves because they disagree, and the disagreement is the point: a type can be
 * declared and used, declared and empty, or hold records with no declaration at all. The third case is the
 * one a schema-only view would silently omit, and it is the one nobody knows about.
 */
export interface ErProperty {
  name: string;
  type?: 'string' | 'number' | 'boolean' | 'date';
  required: boolean;
  enumValues?: (string | number | boolean)[];
  /** The ancestor or equivalent the property comes from; absent on a property the type declares itself. */
  inheritedFrom?: string;
}

/**
 * What one declared edge label reads as: its inverse name and the flags it declares, `fixed` for a fixed RDF label. A flag that is false is
 * absent. The type relations are the meta's `typeHierarchy`, not this model's.
 */
export interface ErLabelReading {
  inverseName?: string;
  symmetric?: true;
  transitive?: true;
  functional?: true;
  inverseFunctional?: true;
  fixed?: true;
}

export interface ErEntityType {
  type: string;
  /** Records actually stored. `0` on a declared type is a real answer, not a gap. */
  count: number;
  /** Whether the space's schema declares it. `false` means records outside the agreed vocabulary. */
  declared: boolean;
  namingPattern?: string;
  properties: ErProperty[];
  /** Records of the other kinds pointing AT this type through their `linkEntities`. */
  linkedFrom: { facts: number; chrono: number; files: number };
}

export interface ErRelationship {
  from: string;
  to: string;
  label: string;
  count: number;
}

export interface ErModel {
  spaceId: string;
  entityTypes: ErEntityType[];
  relationships: ErRelationship[];
  /** Edges with an end no record of its own kind holds. Normally 0; non-zero with strictLinkage on is worth a look. */
  danglingEdges: number;
  /** `danglingEdges` split by the kind of the end that is gone (entity, fact, chrono, file, or a stored kind no collection holds). */
  danglingByKind?: Record<string, number>;
  /** Non-null when a read hit its cap — the model is partial and says so rather than looking complete. */
  truncated: null | { scan: 'entities' | 'edges' | 'links'; limit: number };
  /** Measured BEFORE any cap, so a caller can see what share of the space the model covers. */
  totals: { entities: number; edges: number };
  /** Per declared edge label, what it reads as; absent for a space that declares no edge type. */
  labelReadings?: Record<string, ErLabelReading>;
}
