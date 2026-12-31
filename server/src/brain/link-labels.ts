/**
 * The names a link class is known by: the 4.x array field it was stored through and the label its synthetic edge carries
 * (`chrono.memoryIds` and its five siblings). A leaf, moved out of `link-adjacency.ts`, so a module that only needs the NAMES (the
 * reserved edge names a declared inverse may not take, Q-765) does not import the link reader's database graph with them.
 */
import type { RefKind } from '../config/types-knowledge.js';

/** The record kinds a link hangs off. */
export type LinkFromKind = 'chrono' | 'fact' | 'file';

/** The 4.x array field a kind was named through — `entity` → `entityIds`. See `legacyField`. */
/*
 * THE STORED FIELD NAME IS NOT ALWAYS `${kind}Ids`, AND THE EXCEPTION IS DELIBERATE.
 *
 * This derived the field from the kind, which held while every kind's name matched its field. 5.0 renamed
 * the knowledge type `fact` to `fact` and the derivation silently followed: the code began reading and
 * writing `factIds` while every stored document carries `memoryIds`. Every existing link array would have
 * become invisible — no error, no migration, just empty arrays where the data still sits.
 *
 * It is NOT renamed to match, and that is the decision rather than an oversight. These six array fields
 * are deprecated: they are refused on write in a converted space, they REPLICATE, and they are HASHED by
 * `brain/merkle.ts`. Renaming one means migrating a hashed field on every peer — for a field whose
 * removal is already scheduled. The vocabulary is inconsistent for as long as the fields survive, and
 * that is the cheaper of the two wrongs.
 *
 * Found by `a-converted-space-refuses-an-array-write.test.js`, which derives the six from here. A grep
 * could not have found it: the name is built, not written.
 */
const STORED_FIELD: Partial<Record<RefKind, string>> = { fact: 'memoryIds' };

/**
 * The 4.x array name for a link class — a LEGACY NAME with exactly two jobs left.
 *
 * The fields are gone in 5.0. This survives because:
 *
 *  - **the link conversion still reads them off disk.** A space that never converted holds its pre-upgrade
 *    links in those arrays and nowhere else, so the migration has to know the old name. It is the one
 *    reader of stored data the types no longer declare, which is what a migration is;
 *  - **the class LABEL is built from it, and the label is an IDENTITY.** `linkIdFor` derives a link
 *    record's `_id` as a UUIDv5 over `(from, to, label, fromKind, toKind)`. Renaming `fact.entityIds` to
 *    something that does not name a dead field would re-key every link record on every instance, with
 *    tombstones and replication in between, for a cosmetic gain. **So the label is a frozen token that
 *    happens to look like a field name. Do not tidy it.**
 */
export const legacyField = (toKind: RefKind): string => STORED_FIELD[toKind] ?? `${toKind}Ids`;

/**
 * What an operator does with a space whose links are still in those arrays. The last line of a start that ends says it when nothing else is left to do
 * first (`db/old-link-lists.ts`): in every other state the start on 6.5 can lose links. The refusal of a link read says to start this version before it.
 */
export const CONVERT_LINKS_FIRST = 'Start this data on the latest 6.5 release until its log says that the space is converted (this can take a second start), then start this version again; '
  + 'or run `npm run links:convert` from a source checkout of this version.';

/**
 * What each record kind can name — the product fact the link module is keyed on.
 *
 * Written out rather than derived, because it is not derivable: a fact names entities and nothing else, a
 * chrono entry names entities and facts, a file names all three. The same table drives the write door in
 * `brain/links.ts`, which reads it from there for the same reason.
 */
export const LINK_TARGETS: Record<LinkFromKind, readonly RefKind[]> = {
  chrono: ['entity', 'fact'],
  fact: ['entity'],
  file: ['entity', 'fact', 'chrono'],
};

/** The label of the synthetic edge for a link from `kind` to `toKind`: the one expression a reader and a writer both build it with. */
export const linkLabelOf = (kind: LinkFromKind, toKind: RefKind): string => `${kind}.${legacyField(toKind)}`;
