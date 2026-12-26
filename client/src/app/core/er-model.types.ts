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
  /**
   * The types and relationships that are not listed, with their records; absent when all are. At most `limit` relationships are listed, and at
   * most `limit` types beside the declared ones and the two rows in brackets.
   */
  notListed?: { entityTypes: number; entities: number; relationships: number; edges: number; limit: number };
}

/*
 * The answer of `GET /api/spaces/:id/entity-types/:type/stats` (docs/integration-guide/04d-brain-ops-api.md, "Entity Type Statistics"; the
 * server's `spaces/entity-type-stats.ts`), as the Data model tab's statistics panel reads it (bundle-431, Q-1057).
 *
 * What it prevents: a panel that reads a field the server never sends, or misses one it may leave out. `declared` is absent where the caller
 * may not read the schema, an end's `name` and `at` may be null, and an end is null for a type with no record: each is typed so, so a reader
 * has to handle it.
 */
/** One end of the type: the newest or the last changed record. `at` is null for a record without that date. */
export interface TypeStatsEnd { id: string; name: string | null; at: string | null }
/** One field: its key, how many of the `scanned` records fill it, and (only for a caller who reads the schema) whether it is declared. */
export interface TypeStatsField { name: string; declared?: boolean; filled: number }
/** What bit, when something did: the count's scan cap, the field cap, or the fill read over fewer records than the type holds. */
export interface TypeStatsTruncated { scan?: 'entities'; limit?: number; fields?: number; fill?: { scanned: number; of: number } }
/** One member's answer: a space, or one member of a personal view (never summed). */
export interface TypeStatsMember {
  spaceId: string;
  type: string;
  count: number;
  /** The records the fill was counted over, never more than `count`: read each `filled` as a share of this. */
  scanned: number;
  fields: TypeStatsField[];
  /** The records the key pass read. */
  fieldsSampled: number;
  newest: TypeStatsEnd | null;
  lastChanged: TypeStatsEnd | null;
  truncated: TypeStatsTruncated | null;
}
/** The whole answer: per member, never summed. */
export interface TypeStatsAnswer { spaceId: string; members: TypeStatsMember[] }
