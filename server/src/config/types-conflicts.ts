/**
 * What a space's `conflicts` collection holds: a file copy a peer delivered beside the local file (`ConflictDoc`), and a file's
 * metadata that lost an equal-seq tie (`MetadataConflictDoc`, Q-426). One collection, one listing, one resolution and one set of
 * rights for both kinds.
 *
 * Moved out of `config/types.ts` (Q-426, bundle-45) along the seam of the question it answers, as the scanner types were (Q-390),
 * and re-exported there, so every importer keeps importing them from `types.ts`.
 */
import type { AuthorRef } from './types-knowledge.js';

/** One copy a peer sent of a file, older than the record's newest: its path, when it arrived, and its bytes' size and hash when known. */
export interface ConflictCopy {
  path: string;
  detectedAt: string;     // ISO8601
  /** Absent on a copy recorded before copies carried their facts (hashed on each `get` up to a bound, never written back). */
  size?: number;
  sha256?: string;
}

/**
 * A peer's copies of ONE file (bundle-423, Q-83): one record per (space, original path, peer), under `fileConflictIdFor`
 * (`sync/metadata-conflict.ts`). The top-level copy fields are the NEWEST copy; `olderCopies` holds the ones it replaced, newest first,
 * bounded at `MAX_OLDER_COPIES`. The number of copies is `1 + olderCopies.length`, derived on read, never stored.
 */
export interface ConflictDoc {
  _id: string;
  spaceId: string;
  /** Absent on every row written before metadata conflicts existed: a conflict is a COPY of a file unless it says `'metadata'` (`MetadataConflictDoc`). */
  kind?: 'copy';
  originalPath: string;   // relative path of the local file (version kept)
  conflictPath: string;   // relative path of the newest conflict copy (incoming version renamed)
  peerInstanceId: string;
  peerInstanceLabel: string;
  detectedAt: string;     // ISO8601, of the newest copy
  /** The newest copy's plaintext size and sha256, as the door that stored it knew them. Absent on a record written before (Q-85). */
  size?: number;
  sha256?: string;
  /** The copies the newest replaced, newest first. Absent on a record written before (read as none). */
  olderCopies?: ConflictCopy[];
  /** The configured network the newest copy came through (Q-84). Local state: never replicated, so neither the wire schema nor the hash sees it. */
  networkId?: string;
  /**
   * Copies a resolution already tried to delete and could not (a partial answer): the next resolution only deletes them, whatever its
   * action, so a retry never places a copy the user already chose to drop.
   */
  deleteOnlyPaths?: string[];
}

/**
 * The authored metadata of a file row that LOST an equal-seq tie (Q-426): what `sync/metadata-conflict.ts` keeps of the stored row the arriving copy
 * displaced. Exactly the authored half the space hash sees (`FILE_HASH_PROJECTION`), minus what names the row.
 */
export interface LosingFileMetadata {
  description?: string;
  descriptionSource?: string;
  tags?: string[];
  properties?: Record<string, string | number | boolean>;
  suppressEmbeddings?: boolean;
  author?: AuthorRef;
  createdAt?: string;
  updatedAt?: string;
}

/**
 * A file's metadata that lost an equal-seq tie to the copy a peer delivered (Q-426), kept on THIS instance for its user to decide. Local, never replicated,
 * and in the same collection as the file-copy conflicts: a different record kind of one capability, so the listing, the resolution and the rights are one.
 * The id derives from the file, the seq and the hash of what lost, so a re-delivery writes no second one.
 */
export interface MetadataConflictDoc {
  _id: string;
  spaceId: string;
  kind: 'metadata';
  /** The file's row id (its path): what the stored row is under. There is no copy of the file, so no `conflictPath`. */
  originalPath: string;
  losing: LosingFileMetadata;
  /** The version both copies shared. */
  seq: number;
  peerInstanceId: string;
  peerInstanceLabel: string;
  detectedAt: string;     // ISO8601
  /** The configured network that FIRST delivered this loss (Q-84): a re-delivery writes nothing. Local state, never replicated. */
  networkId?: string;
}

/** Any record of a space's `conflicts` collection. */
export type AnyConflictDoc = ConflictDoc | MetadataConflictDoc;
