/**
 * The conflict queue's acts (Q-364, Q-86): list, read, resolve, bulk-resolve, and the link violations' list and dismissals. The REST router
 * (`api/conflicts.ts`) and the MCP tools translate them; every parameter, cap, refusal and right is decided here (`review-answer.ts`).
 *
 * These acts take no space in their path: they walk every space the token can reach, so the space list each one walks IS its enforcement
 * point (`auth/reachable-spaces.ts`). Every walk names its area and rung at the call, and none has a default (`Q-304`). A resolution
 * deletes, moves and places files and re-applies a file's metadata, so it also needs `files: write` in the conflict's space, asked in the
 * lookup (`findWhereTokenMayActOn`): a token without it is answered as for a conflict it cannot see.
 */
import path from 'path';
import { z } from 'zod';
import { visibleNetworks } from '../auth/network-rights.js';
import { getConfig } from '../config/loader.js';
import type { ConflictCopy } from '../config/types-conflicts.js';
import { copiesOf } from '../sync/file-agreement.js';
import { handleOlderCopies, closeHandledCopies, type OlderCopyFailure } from './older-conflict-copies.js';
import { spacesWhereTokenMay, holdsRungOnEvery, mayReadArea } from '../auth/reachable-spaces.js';
import { findWhereTokenMay, findWhereTokenMayActOn, spacesWhereTokenMayActOn, findInSpaces } from '../auth/find-where-token-may.js';
import { col, asFilter } from '../db/mongo.js';
import { fileKeyOf, resolveSafePathChecked } from '../files/sandbox.js';
import { deleteStoredIfPresent, lstatIfPresent, moveStored, StoredFileUnreadable } from '../files/stored-bytes.js';
import { placeIfFree } from '../files/files.js';
import { recordOfAKeptCopy, recordKeptWhereItLies } from '../files/store-file.js';
import { recordNamesItsFile, takeChosenVersion, recordTheFileThatStays } from '../files/chosen-version.js';
import { hashStoredFile } from '../files/manifest.js';
import { admitSpaceWrite } from '../spaces/space-write-gate.js';
import { assertDestinationReachable, assertNothingStandsAt, fsRefusalOf } from '../files/destination.js';
import { answerFileActFailure } from '../files/act-failure-answer.js';
import { mkdirPrivate } from '../util/fs-modes.js';
import { isMissingPath } from '../util/path-present.js';
import { isInstanceLocalFile } from '../sync/file-conflict.js';
import { storeFailureAnswer } from '../brain/store-failure.js';
import { writeRefusalAnswer } from '../brain/write-validation.js';
import { spaceActAnswer } from '../spaces/space-act-answer.js';
import { toDocId } from '../util/paths.js';
import type { ConflictDoc, LinkViolationDoc, MetadataConflictDoc, AnyConflictDoc } from '../config/types.js';
import { getFileMeta, updateFileMeta } from '../files/file-meta.js';
import { readStoredById } from '../db/read-by-id.js';
import { NOT_A_FLAGGED_ROW } from '../files/live-file-row.js';
import type { TokenRights } from '../config/rights-shape.js';
import { spaceCollection } from '../db/space-collection.js';
import { MAX_CONFLICT_IDS, MAX_CONFLICT_COPIES_PER_CALL, MAX_PEER_PATH_LENGTH, tooManyError } from '../util/request-bounds.js';
import { parseStrictLimit } from '../util/strict-limit.js';
import { withRoom } from '../quota/space-room.js';
import { RequestRefusal } from '../util/errors.js';
import { peerText, NAME_QUOTED, refusalOfParse } from '../util/log.js';
import { answerForCaught } from '../util/answer-for-caught.js';
import { type ReviewCaller, type ReviewAnswer, MAX_REVIEW_ID_LENGTH, writerOf, HTTP } from './review-answer.js';

export const VALID_ACTIONS = ['keep-local', 'keep-incoming', 'keep-both', 'save-to-space'] as const;
type ResolveAction = typeof VALID_ACTIONS[number];

/** What a resolution did: it did its action and closed the record, or there was no copy to place and it closed the record having touched no file. */
type Resolution = 'resolved' | 'nothing-to-place';

/** Who made the choice, as the event of a file that is kept names them ({@link writerOf}). */
type Writer = ReturnType<typeof writerOf>;

/** The door's not-found sentence: an unknown id and an id the token may not resolve answer alike. */
const NOT_FOUND = 'Conflict not found';

/**
 * Place the incoming copy at a path the CALLER chose (`rename`) or at the conflict's own path in another space (save-to-space), and never
 * replace what stands there: the one sequence of questions `keep-both` with a rename and `save-to-space` share, so neither can leave one out.
 *
 * ## What it prevents
 *
 * Both placed the copy with a rename, which replaces: a rename onto a file, a folder or a file's record destroyed it, and a replicated
 * file's loss travels to every instance; in another space the same, for a token that held only the data-quality area there (Q-466).
 *
 * ## The order, and why
 *
 *  1. the destination through the sandbox's CHECKED resolve (a lexical one follows a link on the way out of the space);
 *  2. a path this instance keeps for itself (`isInstanceLocalFile`) is refused when the CALLER named it: a conversion's output tree, a
 *     retired per-type schema file, a conflict copy's own name. The default destination of a save (the copy's own name) is not the caller's choice;
 *  3. a file standing where a directory is needed (`assertDestinationReachable`: `409 path_blocked`, not the `500` a rename gave);
 *  4. NOTHING TO PLACE (the destination is the copy's own path, or the copy is gone: a retry after a placement whose record delete
 *     failed) closes the record and moves nothing. It comes before the next question, because the placement of an earlier attempt is
 *     standing at the destination and must not be refused against itself;
 *  5. nothing stands at the destination (`assertNothingStandsAt`), except this copy's own half-made link, which the placing finishes;
 *  6. room for the copy in another space (`withRoom`: `507 storage_exceeded`);
 *  7. the placing, which asks again under the locks (`placeIfFree`) and records the file as an upload of the same bytes is recorded, before
 *     the copy's old name goes (`recordOfAKeptCopy`). So a copy that is gone in step 4 was recorded, and a try that stopped or failed
 *     before that is finished by the same choice: the conflict closes only after the placing.
 *
 * `writer` is who made the choice, as the event of the new file names them.
 */
async function placeIncomingCopy(
  srcAbs: string, spaceId: string, dstSpaceId: string, dstPath: string, { callerChose, writer }: { callerChose: boolean; writer: Writer },
): Promise<Resolution> {
  // One counted write unit from its check, in the DESTINATION's space (`admitSpaceWrite`): a deletion or wipe of that space registered while
  // the questions below are asked waits for the placing instead of deleting under it.
  return admitSpaceWrite(dstSpaceId, 'files', async () => {
    const dstAbs = await resolveSafePathChecked(dstSpaceId, dstPath);
    if (dstSpaceId === spaceId && dstAbs === srcAbs) return 'nothing-to-place';
    if (callerChose && isInstanceLocalFile(fileKeyOf(dstSpaceId, dstPath).key)) {
      throw new RequestRefusal(`'${toDocId(dstPath)}' is a path this instance keeps for itself (a conversion's output, a conflict copy or a retired per-type schema file), and a resolution does not place a file there.`);
    }
    await assertDestinationReachable(dstSpaceId, dstPath);
    const copy = await lstatIfPresent(srcAbs);
    if (copy === null) return 'nothing-to-place';
    await assertNothingStandsAt(dstSpaceId, dstPath, { placing: srcAbs });
    // `begun`: the conflict record being open IS the evidence that a hard link of the copy at the destination is this placing's own.
    const place = (): Promise<void> => placeIfFree(srcAbs, dstAbs, toDocId(dstPath),
      { begun: true, act: 'resolution', step: recordOfAKeptCopy(dstSpaceId, fileKeyOf(dstSpaceId, dstPath).key, writer) });
    // Within its space the copy is moved; to another space it brings its bytes, which the instance held before.
    await (dstSpaceId === spaceId ? place() : withRoom(dstSpaceId, { files: copy.size }, place, { fromAnotherSpace: true }));
    return 'resolved' as const;
  });
}

/**
 * A refusal of the request's own that carries a `code` a client words (`conflicts.refusal.<code>` on the Conflicts page). Every door answers it `400`
 * with that code beside the sentence, so a client branches on the code and never on the server's English.
 */
abstract class CodedRefusal extends RequestRefusal {
  abstract readonly code: string;
}

/**
 * A resolution a conflict of this kind does not take: a METADATA conflict (Q-426) has no copy of the file, so there is nothing to keep beside the file
 * or to save to a space. Answered `400` with its `code`, on the single route and in a bulk item alike.
 */
export class NotAFileCopy extends CodedRefusal {
  readonly code = 'not_a_file_copy';
  constructor(action: string) {
    super(`'${action}' is not a resolution of a metadata conflict: there is no copy of the file to place. Use keep-local or keep-incoming.`);
  }
}

/**
 * A bulk call whose conflicts hold more copies in all than one call resolves ({@link MAX_CONFLICT_COPIES_PER_CALL}): refused whole, after the
 * lookups and before any file is touched. Answered `400` with its `code`, so the page can tell the operator to select fewer rows in their own words.
 */
export class TooManyCopies extends CodedRefusal {
  readonly code = 'too_many_copies';
  constructor(copies: number) {
    super(`${tooManyError('copies', copies, MAX_CONFLICT_COPIES_PER_CALL)}: the conflicts named hold more copies than one call resolves; name fewer ids`);
  }
}

/**
 * Resolve a METADATA conflict (Q-426): the metadata a peer's copy displaced at an equal version, kept here for this instance's user.
 *
 *  - `keep-local` applies what was displaced again, as an ordinary local edit of the file's metadata (`updateFileMeta`, the writer every edit goes through), so
 *    it takes a new seq here, which other instances receive as any edit. Every field the table shows is put back (`markers` carries the two the edit doors do not take);
 *    one that cannot be put back is a `400` naming it. The conflict closes only once the edit is made.
 *  - `keep-incoming` accepts the row that stands: the conflict closes and no row is touched.
 *
 * The file may be gone by now (deleted, or moved): `keep-local` then has nothing to apply to and says so, and `keep-incoming` still closes the record.
 */
async function resolveMetadataConflict(doc: MetadataConflictDoc, spaceId: string, action: ResolveAction): Promise<Resolution> {
  if (action !== 'keep-local' && action !== 'keep-incoming') throw new NotAFileCopy(action);
  if (action === 'keep-local') {
    const current = await getFileMeta(spaceId, doc.originalPath);
    if (!current) throw new RequestRefusal(`'${doc.originalPath}' has no metadata record any more, so there is nothing to apply the kept metadata to. Use keep-incoming to dismiss it.`);
    const l = doc.losing;
    const deleteFields: string[] = [];
    if (l.description === undefined && current.description !== undefined) deleteFields.push('description');
    // A key the kept properties lack is removed: the kept metadata is applied as it was, not merged into what stands. A key with a dot cannot be named by a
    // path, so it cannot be removed: the action says so, naming it, and closes nothing (a 200 would tell the user the kept metadata stands when it does not).
    const unremovable: string[] = [];
    for (const k of Object.keys(current.properties ?? {})) {
      if (l.properties?.[k] !== undefined) continue;
      if (k.includes('.')) unremovable.push(`properties.${k}`); else deleteFields.push(`properties.${k}`);
    }
    if (unremovable.length > 0) throw new RequestRefusal(`'${doc.originalPath}' holds ${unremovable.map(k => `'${k}'`).join(', ')}, which the kept metadata lacks and which cannot be removed (its name holds a dot), so the kept metadata cannot be applied as it was. Use keep-incoming to dismiss it.`);
    await updateFileMeta(spaceId, doc.originalPath, {
      ...(l.description !== undefined ? { description: l.description } : {}),
      tags: l.tags ?? [],
      ...(l.properties !== undefined ? { properties: l.properties } : {}),
      // Every field the conflict's table shows is applied: the two markers beside the three the edit doors take.
      markers: {
        ...(l.descriptionSource !== undefined ? { descriptionSource: l.descriptionSource } : {}),
        ...(l.suppressEmbeddings !== undefined ? { suppressEmbeddings: l.suppressEmbeddings } : {}),
      },
    }, deleteFields);
  }
  await col<AnyConflictDoc>(spaceCollection(spaceId, 'conflicts')).deleteOne(asFilter<AnyConflictDoc>({ _id: doc._id }));
  return 'resolved';
}

/** How many copies a row stands for: its newest and its older ones. A metadata conflict, and a record written before copies were kept together, is one. */
const copyCountOf = (doc: AnyConflictDoc): number => (doc.kind === 'metadata' ? 1 : copiesOf(doc).length);

/**
 * The rows the queue lists: every row but a copy row with no newest copy. `closeHandledCopies` takes the handled copies out in one write and
 * deletes the row in a second, so a crash between them leaves a row that names nothing to show; a resolution still closes it (`executeResolve`).
 */
const LISTED_ROW = asFilter<AnyConflictDoc>({ $nor: [{ kind: { $ne: 'metadata' }, conflictPath: null }] });

/**
 * The network a conflict names, as the caller may see it (Q-84): the id and label of a configured network the token may see
 * (`visibleNetworks`: `networks: read` on every space it carries, or the instance admin, read from the token's rights), else both `null`.
 * A network the token cannot see stays hidden, and one that is no longer configured has no label to give.
 */
function conflictNetworkView(rights: TokenRights | undefined): (networkId: string | undefined) => { networkId: string | null; networkLabel: string | null } {
  const visible = new Map(visibleNetworks({ rights }, getConfig().networks).map(n => [n.id, n.label]));
  return (networkId) => (networkId !== undefined && visible.has(networkId)
    ? { networkId, networkLabel: visible.get(networkId)! } : { networkId: null, networkLabel: null });
}

/** What a reader is told of one file of a conflict: whether it is there, and its plaintext size, sha256 and last change when known. */
interface FileFact { exists: boolean; size: number | null; sha256: string | null; modifiedAt: string | null }

/** The disk's answer for `relPath` in `spaceId`: its stat, or null when it is gone or its path leaves the space (which is no file of the space). */
async function lookAt(spaceId: string, relPath: string): Promise<{ abs: string; mtime: Date; stored: number } | null> {
  try {
    const abs = await resolveSafePathChecked(spaceId, relPath);
    const stat = await lstatIfPresent(abs);
    return stat && stat.isFile() ? { abs, mtime: stat.mtime, stored: stat.size } : null;
  } catch (err) {
    if (err instanceof RequestRefusal) return null;
    throw err;
  }
}

/**
 * The largest legacy copy (a record written before copies carried their facts) a `get` hashes, in stored bytes. A read hashes it on every
 * call (a read never writes the record), so a larger one is answered with no size and no sha256 rather than read through each time.
 */
export const MAX_LEGACY_HASH_BYTES = 64 * 1024 * 1024;

/**
 * The two files of a copy conflict as `get` answers them (Q-85): `original` from its files row (its size and sha256) and a look at the
 * disk (`exists`, `modifiedAt`); `incoming` from what the writer recorded of the newest copy, and a look at the disk. A record written
 * before copies carried their facts is hashed here, on every read, up to {@link MAX_LEGACY_HASH_BYTES}: a read writes nothing, so the
 * facts are never written back onto the record.
 */
async function copyFileFacts(spaceId: string, doc: ConflictDoc): Promise<{ original: FileFact; incoming: FileFact }> {
  const row = (await readStoredById<{ sizeBytes?: number; sha256?: string }>(spaceCollection(spaceId, 'files'), [doc.originalPath], { sizeBytes: 1, sha256: 1 }, { filter: NOT_A_FLAGGED_ROW })).get(doc.originalPath);
  const [onDisk, copy] = await Promise.all([lookAt(spaceId, doc.originalPath), lookAt(spaceId, doc.conflictPath)]);
  let incomingFacts = doc.size !== undefined && doc.sha256 !== undefined ? { size: doc.size, sha256: doc.sha256 } : undefined;
  if (!incomingFacts && copy && copy.stored <= MAX_LEGACY_HASH_BYTES) incomingFacts = await hashStoredFile(copy.abs).catch(() => undefined);
  return {
    original: {
      exists: onDisk !== null, size: onDisk && typeof row?.sizeBytes === 'number' ? row.sizeBytes : null,
      sha256: onDisk && typeof row?.sha256 === 'string' ? row.sha256 : null, modifiedAt: onDisk ? onDisk.mtime.toISOString() : null,
    },
    incoming: { exists: copy !== null, size: incomingFacts?.size ?? null, sha256: incomingFacts?.sha256 ?? null, modifiedAt: copy ? copy.mtime.toISOString() : null },
  };
}

/**
 * What conflicts are listed and read as: each kind's own fields, and the `kind` both carry. A METADATA conflict also carries `current`, the authored metadata
 * of the row that stands now (read once for the page, from the file rows by id), because what it asks of a reader is a choice between two versions and a reader
 * cannot choose between one. A file that is gone has no `current`; nor does a token that may not read the space's files (M5): `current` is a file's
 * metadata, another area's content, and the queue is read at `dataQuality`. The same holds for `losing`, the metadata the file lost: it is the
 * file's description, tags and properties.
 */
async function conflictViews(
  rights: TokenRights | undefined, spaceId: string, docs: readonly AnyConflictDoc[], { detail }: { detail: boolean },
): Promise<Array<Record<string, unknown>>> {
  const showCurrent = mayReadArea(rights, spaceId, 'files');
  const ids = showCurrent ? docs.filter((c): c is MetadataConflictDoc => c.kind === 'metadata').map(c => c.originalPath) : [];
  const rows = ids.length === 0 ? new Map<string, Record<string, unknown>>()
    : await readStoredById<Record<string, unknown>>(spaceCollection(spaceId, 'files'), ids, { description: 1, descriptionSource: 1, tags: 1, properties: 1, suppressEmbeddings: 1 }, { filter: NOT_A_FLAGGED_ROW });
  const networkOf = conflictNetworkView(rights);
  return Promise.all(docs.map(async (c) => {
    const common = {
      id: c._id, spaceId: c.spaceId, originalPath: c.originalPath, peerInstanceId: c.peerInstanceId, peerInstanceLabel: c.peerInstanceLabel, detectedAt: c.detectedAt,
      ...networkOf(c.networkId),
    };
    if (c.kind !== 'metadata') {
      const row = { ...common, kind: 'copy', conflictPath: c.conflictPath, copies: copyCountOf(c) };
      // A copy's older copies are named on `get` only, so the list stays one small row per conflict (P3); their sizes and hashes, and the
      // two files' facts, are file content, answered only where the token may read the space's files (S1).
      if (!detail) return row;
      const olderCopies = (c.olderCopies ?? []).map(o => (showCurrent ? o : { path: o.path, detectedAt: o.detectedAt }));
      return { ...row, olderCopies, ...(showCurrent ? await copyFileFacts(spaceId, c) : {}) };
    }
    const { _id: _omit, ...current } = rows.get(c.originalPath) ?? {};
    return { ...common, kind: 'metadata', ...(showCurrent ? { losing: c.losing } : {}), seq: c.seq, ...(rows.has(c.originalPath) ? { current } : {}) };
  }));
}

/**
 * The copy keep-incoming places: the newest when it is there, else the newest older copy that is (with its `path`, so it is handled with
 * the newest), else the newest, which then has nothing to place. Only looks: the placing asks again under its own check.
 *
 * A newest copy that is gone and whose bytes the file's record names is in the file's place already: an earlier try put it there and could
 * not close the conflict. An older copy must not replace it then.
 */
async function incomingSource(spaceId: string, doc: ConflictDoc, newestAbs: string, older: readonly ConflictCopy[]): Promise<{ abs: string; path?: string }> {
  if (await lstatIfPresent(newestAbs) !== null) return { abs: newestAbs };
  if (doc.sha256 !== undefined && (await getFileMeta(spaceId, doc.originalPath))?.sha256 === doc.sha256) return { abs: newestAbs };
  for (const copy of older) {
    const abs = await resolveSafePathChecked(spaceId, copy.path);
    if (await lstatIfPresent(abs) !== null) return { abs, path: copy.path };
  }
  return { abs: newestAbs };
}

/**
 * The hashes of a conflict's copies: what the writer recorded, or, for a copy recorded before copies carried their facts, what lies there. One whose
 * content is damaged has none: no choice can have put it in the file's place, and it holds up no choice that only deletes it. One that could not be
 * read otherwise is a failure, before anything is deleted, while the file's record may name it: while it names something else than what stands there.
 */
async function hashesOf(spaceId: string, doc: ConflictDoc): Promise<ReadonlySet<string>> {
  const hashes = new Set<string>();
  const noneWhereItCannotBeNamed = async (err: unknown): Promise<undefined> => {
    if (err instanceof StoredFileUnreadable || isMissingPath(err) || await recordNamesItsFile(spaceId, doc.originalPath)) return undefined;
    throw err;
  };
  for (const copy of copiesOf(doc)) {
    const at = copy.sha256 === undefined ? await lookAt(spaceId, copy.path) : null;
    const known = copy.sha256 ?? (at ? await hashStoredFile(at.abs).then(({ sha256 }) => sha256, noneWhereItCannotBeNamed) : undefined);
    if (known !== undefined) hashes.add(known);
  }
  return hashes;
}

/** What a resolution did: its outcome, and the older copies it could not handle (left open in the row). */
interface ResolveOutcome { outcome: Resolution; olderFailed: OlderCopyFailure[] }

/**
 * Perform the file operations for a given resolve action on every copy the row holds, then close what was handled (`closeHandledCopies`).
 *
 * The action runs on the NEWEST copy, as it always did, and a failure there is the resolution's (nothing else is touched). Each older copy
 * is then handled on its own (`handleOlderCopies`): deleted for keep-local and keep-incoming, kept at its own path for keep-both, moved under
 * its own name for save-to-space. A rename applies to the newest copy only. keep-incoming whose newest copy is gone takes the newest older
 * copy that is there, on a first attempt only: a copy a failed deletion left (`deleteOnlyPaths`) is only ever deleted.
 *
 * Every path of the conflict (the copies' and the original's) and every destination goes through the sandbox's CHECKED resolve before it
 * is touched, whichever action runs: a conflict record's paths come from a peer, and a link on the way out of the space must not be
 * followed by a delete or a move. `keep-incoming` is the one action that REPLACES (the local file, which is its purpose); every other
 * placement refuses an occupied destination.
 *
 * Every file that a resolution leaves in the space has a record that names its bytes, written before the conflict closes: a copy that is
 * kept is recorded as an upload by `writer` (`recordOfAKeptCopy`), wherever it is kept; the version that takes the file's place, as an
 * arrival from the member the conflict names (`takeChosenVersion`); and the file that stays, when an earlier keep-incoming stopped between
 * the record and the placing (`recordTheFileThatStays`).
 */
async function executeResolve(
  doc: AnyConflictDoc,
  spaceId: string,
  action: ResolveAction,
  writer: Writer,
  rename?: string,
  targetSpaceId?: string,
): Promise<ResolveOutcome> {
  if (doc.kind === 'metadata') return { outcome: await resolveMetadataConflict(doc, spaceId, action), olderFailed: [] };
  // A row with no newest copy (a crash left it: see LISTED_ROW) has no file to act on: it closes, where it is still that.
  if (doc.conflictPath == null) {
    await col<ConflictDoc>(spaceCollection(spaceId, 'conflicts')).deleteOne(asFilter<ConflictDoc>({ _id: doc._id, conflictPath: null }));
    return { outcome: 'resolved', olderFailed: [] };
  }
  const [newest, ...older] = copiesOf(doc);
  const deleteOnly = new Set(doc.deleteOnlyPaths ?? []);
  const firstAttempt = deleteOnly.size === 0;
  const deleteCopy = async (copy: ConflictCopy): Promise<void> => { await deleteStoredIfPresent(await resolveSafePathChecked(spaceId, copy.path)); };
  const keepWhereItLies = async (copy: ConflictCopy): Promise<void> => {
    await recordKeptWhereItLies(spaceId, fileKeyOf(spaceId, copy.path).key, await resolveSafePathChecked(spaceId, copy.path), writer);
  };
  const srcAbs = await resolveSafePathChecked(spaceId, newest!.path);
  if (action !== 'keep-incoming') {
    await recordTheFileThatStays(spaceId, doc.originalPath, await hashesOf(spaceId, doc));
  }
  const handled = [newest!.path];
  let outcome: Resolution = 'resolved';
  if (deleteOnly.has(newest!.path)) {
    await deleteStoredIfPresent(srcAbs);
  } else {
    switch (action) {
      case 'keep-local': {
        // Delete the conflict copy, keep the original. Already gone is fine.
        await deleteStoredIfPresent(srcAbs);
        break;
      }
      case 'keep-incoming': {
        // The newest copy is gone: the newest older one that is there is the incoming version (finding 2), and it is handled with it.
        const source = firstAttempt ? await incomingSource(spaceId, doc, srcAbs, older) : { abs: srcAbs };
        if (source.path !== undefined) handled.push(source.path);
        // Replace the original with the copy: the one placement that REPLACES, which is its purpose. A write of the tree like the
        // placings, so it is one counted unit from its own check (`admitSpaceWrite`).
        outcome = await admitSpaceWrite(spaceId, 'files', async () => {
          const dstAbs = await resolveSafePathChecked(spaceId, doc.originalPath);
          if (dstAbs === source.abs || await lstatIfPresent(source.abs) === null) return 'nothing-to-place' as const;
          await mkdirPrivate(path.dirname(dstAbs)).catch((err: unknown) => { throw fsRefusalOf(err, [doc.originalPath], 'move'); });
          await takeChosenVersion(spaceId, doc.originalPath, {
            copyAbs: source.abs, from: { instanceId: doc.peerInstanceId, instanceLabel: doc.peerInstanceLabel },
            // A move, under both paths' locks: the stored bytes (ciphertext or not) are valid wherever they land (F-43).
            place: (stillValid) => moveStored(source.abs, dstAbs, { stillValid }).catch((err: unknown) => { throw fsRefusalOf(err, [doc.originalPath], 'move'); }),
          });
          return 'resolved' as const;
        });
        break;
      }
      case 'keep-both': {
        // Keep both files. If rename is provided, rename the conflict copy. Without rename, the copy stays where it lies.
        if (rename) outcome = await placeIncomingCopy(srcAbs, spaceId, spaceId, rename, { callerChose: true, writer });
        else await keepWhereItLies(newest!);
        break;
      }
      case 'save-to-space': {
        // The move IS the save: the copy leaves this space for the target, then the conflict record is closed.
        outcome = await placeIncomingCopy(srcAbs, spaceId, targetSpaceId!, rename || newest!.path, { callerChose: !!rename, writer });
        break;
      }
    }
  }
  const rest = await handleOlderCopies(older.filter(c => !handled.includes(c.path)), deleteOnly, action === 'keep-local' || action === 'keep-incoming', {
    deleteCopy,
    keepCopy: async (copy) => {
      if (action !== 'save-to-space') return keepWhereItLies(copy);
      await placeIncomingCopy(await resolveSafePathChecked(spaceId, copy.path), spaceId, targetSpaceId!, copy.path, { callerChose: false, writer });
    },
  });
  await closeHandledCopies(spaceId, doc, [...handled, ...rest.handled], rest.failed.filter(f => f.deleting).map(f => f.path), rest.failed.length > 0);
  return { outcome, olderFailed: rest.failed };
}

/** An older copy's failure as an answer names it: its path, and our sentence for what went wrong (never `err.message`, which names a data path). */
const olderFailedOf = (id: string, failures: readonly OlderCopyFailure[]): Array<Omit<FailedResolution, 'id'> & { path: string }> =>
  failures.map(f => { const { id: _omit, ...entry } = failedResolution(id, f.err, RESOLVE_WHERE); return { ...entry, path: f.path }; });

/**
 * The body a resolution answers `200` with: `resolved` is present only when there was nothing to place; `partial` with `olderFailed` when an
 * older copy could not be handled, which stays open in the row.
 */
const resolvedBody = (id: string, { outcome, olderFailed }: ResolveOutcome): Record<string, unknown> => {
  if (olderFailed.length > 0) return { status: 'partial', olderFailed: olderFailedOf(id, olderFailed) };
  return outcome === 'nothing-to-place' ? { status: 'resolved', resolved: 'nothing-to-place' } : { status: 'resolved' };
};

const ACTION_SENTENCE = `action must be one of: ${VALID_ACTIONS.join(', ')}`;
/** A string a caller chooses a destination by: `null` and absent are no value, an empty rename is no rename (as it always was). */
const chosen = (name: string, max: number) => z.string({ error: `${name} must be a string` }).max(max, { error: `${name} may be at most ${max} characters` }).nullish();

/**
 * The resolution's choice, shared by the single and the bulk act: the action, the two strings a caller chooses a destination by, and the
 * target a save needs. `rename` and `targetSpaceId` are read as strings downstream (`path.resolve`, a space lookup): an array or an object
 * reached them unchecked, and a rename of `['a.txt']` was the file `a.txt` by its `toString`.
 */
const RESOLUTION = {
  action: z.enum(VALID_ACTIONS, { error: ACTION_SENTENCE }),
  rename: chosen('rename', MAX_PEER_PATH_LENGTH),
  targetSpaceId: chosen('targetSpaceId', MAX_REVIEW_ID_LENGTH),
};
const saveNeedsTarget = (v: { action: ResolveAction; targetSpaceId?: string | null }, ctx: z.RefinementCtx) => {
  if (v.action === 'save-to-space' && !v.targetSpaceId) ctx.addIssue({ code: 'custom', message: 'targetSpaceId is required for save-to-space action', path: ['targetSpaceId'] });
};

/** The resolution's body as the single resolve takes it, without the id its path carries: what `resolveBodyError` reads. */
const ResolutionBody = z.object(RESOLUTION).superRefine(saveNeedsTarget);

/** Where a bulk item's failure is logged from: the route both doors' bulk act answers for. */
const BULK_WHERE = 'POST /api/conflicts/bulk-resolve';
/** Where a single resolution's older-copy failure is logged from. */
const RESOLVE_WHERE = 'POST /api/conflicts/:id/resolve';

/** `POST /api/conflicts/:id/resolve`'s parameters: what both doors validate by, and what the bounds gate reads. */
export const ResolveConflictParams = z.object({
  id: z.string().min(1).max(MAX_REVIEW_ID_LENGTH),
  ...RESOLUTION,
}).superRefine(saveNeedsTarget);

/**
 * `POST /api/conflicts/bulk-resolve`'s parameters (`Q-108`). `ids` is a COUNT of lookups, so it is bounded — at `MAX_CONFLICT_IDS`, the
 * most the conflict listing shows, which is what a caller selects from.
 */
export const BulkResolveConflictsParams = z.object({
  ids: z.array(z.string({ error: 'ids must contain non-empty strings' }).min(1, { error: 'ids must contain non-empty strings' })
    .max(MAX_REVIEW_ID_LENGTH, { error: `each id may be at most ${MAX_REVIEW_ID_LENGTH} characters` }), { error: 'ids must be a non-empty array' })
    .min(1, { error: 'ids must be a non-empty array' })
    .max(MAX_CONFLICT_IDS, { error: (iss) => tooManyError('ids', Array.isArray(iss.input) ? iss.input.length : MAX_CONFLICT_IDS + 1, MAX_CONFLICT_IDS) }),
  ...RESOLUTION,
}).superRefine(saveNeedsTarget);

/** Why a resolve's body cannot be served, or null: the schema's first sentence. One function for both doors, so neither takes what the other refuses. */
export function resolveBodyError(body: unknown): string | null {
  const parsed = ResolutionBody.safeParse(body ?? {});
  return parsed.success ? null : refusalOfParse(parsed.error).error;
}

/** Why a bulk-resolve body cannot be served, or null. */
export function bulkResolveBodyError(body: unknown): string | null {
  const parsed = BulkResolveConflictsParams.safeParse(body ?? {});
  return parsed.success ? null : refusalOfParse(parsed.error).error;
}

/**
 * Whether the token may save a conflict's copy to `targetSpaceId`: `null` when it may, else the refusal. A save is a WRITE of a file in
 * the target space, so it needs `files:write` THERE on top of the data-quality area that lets it resolve conflicts, and the target must
 * be a concrete space (a proxy holds no files of its own). The SOURCE's `files:write` is asked in the lookup, as for every action.
 *
 * The rights are asked BEFORE the target is looked at, so a token that may not write there is refused identically whatever the target
 * holds and cannot use a resolution to learn what is in a space it may not write in. `spaces` is the set the token may resolve
 * conflicts in at the queue's rung (`spacesWhereTokenMay`).
 */
function saveTargetRefusal(
  rights: TokenRights | undefined, spaces: readonly string[], targetSpaceId: string,
): ReviewAnswer | null {
  if (!spaces.includes(targetSpaceId)) return { status: HTTP.FORBIDDEN, body: { error: 'Token does not have access to target space' } };
  if (!holdsRungOnEvery(rights, [targetSpaceId], 'files', 'write')) {
    return { status: HTTP.FORBIDDEN, body: { error: 'Token does not have write access to files in the target space' } };
  }
  return null;
}

/** One conflict a bulk resolution could not resolve: the id, our sentence, and, for a file act's refusal, its code, status and path. */
interface FailedResolution { id: string; error: string; code?: string; status?: number; path?: string }

/**
 * A bulk resolution's failure for one id, in the file act's one answer (`fileActAnswer`), never `err.message`, which for a file-system
 * failure names the server's absolute data path. A failure that is not one of the file acts' is the store's answer when it is the
 * store's, a `400` for a path outside the space, and otherwise the file-system-fault sentence (its code, no path); the cause is logged.
 */
function failedResolution(id: string, err: unknown, where: string): FailedResolution {
  const act = answerFileActFailure(err, where);
  if (act) {
    return { id, error: act.body.error, code: act.body.code, status: act.status, ...(act.body.path !== undefined ? { path: act.body.path } : {}) };
  }
  if (err instanceof RequestRefusal) return { id, error: err.message, status: HTTP.BAD_REQUEST, ...(err instanceof CodedRefusal ? { code: err.code } : {}) };
  // A record's write that was refused, in the answer the single resolution gives through its door: the space closed for an act, no room for
  // the file, another write of the same file came later. The conflict stays open, and the same choice can be made again.
  const refused = spaceActAnswer(err) ?? writeRefusalAnswer(err, 'update');
  if (refused) {
    const { error, code } = refused.body as { error: string; code?: string };
    return { id, error, ...(code !== undefined ? { code } : {}), status: refused.status };
  }
  const store = storeFailureAnswer(err, where);
  if (store) return { id, error: store.body.error, status: store.status };
  // Whatever is left is a fault, said by what it is (`answerForCaught`): a file-system failure is `file_system_fault`, a socket failure
  // `502`, and a `TypeError` of ours is `internal` and no longer counted as a file-system fault.
  const fault = answerForCaught(err, where, { refusals: false });
  return { id, error: fault.body.error, ...(fault.body.code !== undefined ? { code: fault.body.code } : {}), status: fault.status };
}

// Bounds for the cross-space lists below. Without these the fan-in was up to 500·N docs materialised in memory for an N-space token, and
// the client got a silently-capped array with no way to tell it was incomplete. We cap per space (fetch cap+1 to DETECT overflow) and bound
// the total, and always report `truncated` + `returned` so the caller knows whether it saw everything.
const PER_SPACE_CAP = 500;
// The same number a bulk-resolve may name: a caller selects from what this listing shows.
const MAX_TOTAL = MAX_CONFLICT_IDS;
/** The deepest a link-violation page may start: each space is read to `skip` past it, so the skip is bounded like the page. */
export const MAX_LINK_VIOLATION_SKIP = 10_000;

/** The refusal for a named space the token cannot read the queue of: `403` on all three lists (M4), naming it as the caller sent it. */
export const unreachableSpaceAnswer = (space: string): ReviewAnswer =>
  ({ status: HTTP.FORBIDDEN, body: { error: `Token does not have access to space '${peerText(space, { max: NAME_QUOTED })}'` } });

/** `GET /api/conflicts`'s parameters. `limit` is an integer in `0..MAX_TOTAL`, which a tool states; the act reads the value a door sends (`ListConflictsInput`). */
export const ListConflictsParams = z.object({
  spaceId: z.string().max(MAX_REVIEW_ID_LENGTH).optional(),
  limit: z.number().int().min(0).max(MAX_TOTAL).optional(),
});

/** What the list act is given: `limit` as a door has it (a number, or a query string's text), which the act reads. */
export type ListConflictsInput = Omit<z.input<typeof ListConflictsParams>, 'limit'> & { limit?: unknown };

/** List the unresolved conflicts of every space the token may read the queue of, or of the one it names. */
export async function listConflictsAct(caller: ReviewCaller, params: ListConflictsInput): Promise<ReviewAnswer> {
  // `limit` sizes the page (0..MAX_TOTAL, MAX_TOTAL by default); 0 answers the total alone, with no rows and no views (Q-106, U3). It arrives
  // as sent, read by the one strict rule (the sentence a caller has always read) and then held to the schema's bound, which a tool declares.
  const limit = parseStrictLimit(params.limit, MAX_TOTAL, MAX_TOTAL, 0);
  if (!limit.ok) return { status: HTTP.BAD_REQUEST, body: { error: limit.error } };
  const parsed = ListConflictsParams.safeParse({ ...params, limit: limit.limit });
  if (!parsed.success) return { status: HTTP.BAD_REQUEST, body: refusalOfParse(parsed.error) };
  // `spaceId` narrows to one space, as 10-mfa-and-conflicts.md has always said.
  const requested = parsed.data.spaceId || undefined;
  const reachable = spacesWhereTokenMay(caller.rights, 'dataQuality', 'read');
  if (requested && !reachable.includes(requested)) return unreachableSpaceAnswer(requested);
  const pageMax = limit.limit;
  const spaces = requested ? [requested] : reachable;
  // The badge's number: every unresolved conflict of the spaces read, counted past the page, the spaces counted together.
  const total = (await Promise.all(spaces.map(s => col<AnyConflictDoc>(spaceCollection(s, 'conflicts')).countDocuments(LISTED_ROW)))).reduce((n, c) => n + c, 0);
  const results: AnyConflictDoc[] = [];
  let truncated = false;
  const perSpace = Math.min(PER_SPACE_CAP, pageMax);
  for (const spaceId of pageMax === 0 ? [] : spaces) {
    const docs = await col<AnyConflictDoc>(spaceCollection(spaceId, 'conflicts'))
      .find(LISTED_ROW)
      .sort({ detectedAt: -1 })
      .limit(perSpace + 1)
      .toArray() as AnyConflictDoc[];
    if (docs.length > perSpace) { truncated = true; docs.length = perSpace; }
    results.push(...docs);
    if (results.length >= MAX_TOTAL) { truncated = true; break; } // bound cross-space fact
  }
  results.sort((a, b) => b.detectedAt.localeCompare(a.detectedAt));
  if (results.length > pageMax) { results.length = pageMax; truncated = true; }
  if (results.length < total) truncated = true;
  // The metadata conflicts' current rows are read once per space, for the page that is returned.
  const bySpace = new Map<string, AnyConflictDoc[]>();
  for (const c of results) (bySpace.get(c.spaceId) ?? bySpace.set(c.spaceId, []).get(c.spaceId)!).push(c);
  const viewOf = new Map<string, Record<string, unknown>>();
  for (const [spaceId, docs] of bySpace) for (const v of await conflictViews(caller.rights, spaceId, docs, { detail: false })) viewOf.set(String(v['id']), v);
  return { status: HTTP.OK, body: { conflicts: results.map(c => viewOf.get(c._id)!), returned: results.length, truncated, total } };
}

/** `GET /api/conflicts/:id`'s parameters. */
export const GetConflictParams = z.object({ id: z.string().min(1).max(MAX_REVIEW_ID_LENGTH) });

/** One conflict, where the token may read the queue. */
export async function getConflictAct(caller: ReviewCaller, params: z.input<typeof GetConflictParams>): Promise<ReviewAnswer> {
  const parsed = GetConflictParams.safeParse(params);
  if (!parsed.success) return { status: HTTP.NOT_FOUND, body: { error: NOT_FOUND } };
  const found = await findWhereTokenMay<AnyConflictDoc>(caller.rights, 'dataQuality', 'read', 'conflicts', parsed.data.id);
  if (!found) return { status: HTTP.NOT_FOUND, body: { error: NOT_FOUND } };
  return { status: HTTP.OK, body: (await conflictViews(caller.rights, found.spaceId, [found.doc], { detail: true }))[0] };
}

/** A refusal of the request's own (a path outside the space, a metadata conflict asked for a copy's action): `400`, with its code. */
const refusalAnswer = (err: RequestRefusal): ReviewAnswer =>
  ({ status: HTTP.BAD_REQUEST, body: { error: err.message, ...(err instanceof CodedRefusal ? { code: err.code } : {}) } });

/**
 * Resolve one conflict. Found only where the token holds `dataQuality: write` AND `files: write` (the lookup asks both): every action is
 * a files write in the conflict's space, or closes one without the choice a files writer makes, so a token without it is answered `404`
 * as for a conflict it cannot see. A save is also a write in the TARGET, asked of that space (`403`: the caller named it).
 */
export async function resolveConflictAct(caller: ReviewCaller, params: z.input<typeof ResolveConflictParams>): Promise<ReviewAnswer> {
  // The action and the strings a destination is chosen by first: a malformed request says what is wrong with it before any 403.
  const parsed = ResolveConflictParams.safeParse(params);
  if (!parsed.success) return { status: HTTP.BAD_REQUEST, body: refusalOfParse(parsed.error) };
  const { id, action } = parsed.data;
  const rename = parsed.data.rename ?? undefined;
  const targetSpaceId = parsed.data.targetSpaceId ?? undefined;
  const found = await findWhereTokenMayActOn<AnyConflictDoc>(caller.rights, 'dataQuality', 'write', 'files', 'write', 'conflicts', id);
  // Not asked of a METADATA conflict, which a save cannot take at all (`not_a_file_copy` below, whichever target is named): the answer
  // depends on the conflict's kind and never on a space the resolution does not touch.
  if (action === 'save-to-space' && found?.doc.kind !== 'metadata') {
    const refusal = saveTargetRefusal(caller.rights, spacesWhereTokenMay(caller.rights, 'dataQuality', 'write'), targetSpaceId!);
    if (refusal) return refusal;
  }
  if (!found) return { status: HTTP.NOT_FOUND, body: { error: NOT_FOUND } };
  try {
    const outcome = await executeResolve(found.doc, found.spaceId, action, writerOf(caller), rename, targetSpaceId);
    caller.onActed?.(found.spaceId);
    return { status: HTTP.OK, body: resolvedBody(id, outcome) };
  } catch (err) {
    // A path outside the space (or through a link out of it) is the request's: 400, as the file doors answer it. Anything else is thrown.
    if (err instanceof RequestRefusal) return refusalAnswer(err);
    throw err;
  }
}

/**
 * Resolve many conflicts with one action. The spaces the token may resolve in (`dataQuality: write` and `files: write`) are computed ONCE
 * and each id is looked up in them: an id outside them is that id's `404` in `failed`, the same entry as an unknown id. A save's target is
 * refused before any id, as one request.
 */
export async function bulkResolveConflictsAct(caller: ReviewCaller, params: z.input<typeof BulkResolveConflictsParams>): Promise<ReviewAnswer> {
  const parsed = BulkResolveConflictsParams.safeParse(params);
  if (!parsed.success) return { status: HTTP.BAD_REQUEST, body: refusalOfParse(parsed.error) };
  const { ids, action } = parsed.data;
  const rename = parsed.data.rename ?? undefined;
  const targetSpaceId = parsed.data.targetSpaceId ?? undefined;
  if (action === 'save-to-space') {
    const refusal = saveTargetRefusal(caller.rights, spacesWhereTokenMay(caller.rights, 'dataQuality', 'write'), targetSpaceId!);
    if (refusal) return refusal;
  }
  const spaces = spacesWhereTokenMayActOn(caller.rights, 'dataQuality', 'write', 'files', 'write');
  let resolved = 0;
  const failed: FailedResolution[] = [];
  // Every id is looked up before any file is touched, so the bound on copies (a row stands for each copy one peer sent of one file) refuses
  // the whole request rather than a part of it (R1).
  const found: Array<{ id: string; at?: { doc: AnyConflictDoc; spaceId: string }; err?: unknown }> = [];
  for (const id of ids) {
    try {
      const at = await findInSpaces<AnyConflictDoc>(spaces, 'conflicts', id);
      found.push(at ? { id, at } : { id });
    } catch (err: unknown) { found.push({ id, err }); }
  }
  const copies = found.reduce((n, f) => n + (f.at ? copyCountOf(f.at.doc) : 0), 0);
  if (copies > MAX_CONFLICT_COPIES_PER_CALL) {
    return refusalAnswer(new TooManyCopies(copies));
  }
  for (const { id, at, err: lookupFailed } of found) {
    if (lookupFailed !== undefined) { failed.push(failedResolution(id, lookupFailed, BULK_WHERE)); continue; }
    if (!at) { failed.push({ id, error: NOT_FOUND, status: HTTP.NOT_FOUND }); continue; }
    try {
      const { olderFailed } = await executeResolve(at.doc, at.spaceId, action, writerOf(caller), rename, targetSpaceId);
      caller.onActed?.(at.spaceId);
      // A copy left open is this id's failure, by its path: the id is not resolved while its row still holds a copy (T3).
      if (olderFailed.length > 0) { for (const f of olderFailed) failed.push({ ...failedResolution(id, f.err, BULK_WHERE), path: f.path }); continue; }
      resolved++;
    } catch (err: unknown) {
      failed.push(failedResolution(id, err, BULK_WHERE));
    }
  }
  return { status: HTTP.OK, body: { resolved, failed } };
}

// ── Link violations: sync-ingested documents that violate strict linkage. A row of this queue references a record by id and is the
// queue's own: listing and dismissing it changes no other area, so these walk at `dataQuality` alone.

/** `GET /api/conflicts/link-violations`'s parameters: `skip` pages past what a previous answer returned (M7). */
export const ListLinkViolationsParams = z.object({
  skip: z.number({ error: 'skip must be a whole number' }).int({ error: 'skip must be a whole number' }).min(0, { error: 'skip must be 0 or more' })
    .max(MAX_LINK_VIOLATION_SKIP, { error: `skip may be at most ${MAX_LINK_VIOLATION_SKIP}` }).optional(),
});

/** Every link violation of the spaces the token may read the queue of, newest first, a page of at most `MAX_TOTAL` from `skip`. */
export async function listLinkViolationsAct(caller: ReviewCaller, params: z.input<typeof ListLinkViolationsParams>): Promise<ReviewAnswer> {
  const parsed = ListLinkViolationsParams.safeParse(params);
  if (!parsed.success) return { status: HTTP.BAD_REQUEST, body: refusalOfParse(parsed.error) };
  const skip = parsed.data.skip ?? 0;
  const spaces = spacesWhereTokenMay(caller.rights, 'dataQuality', 'read');
  // The page is the rows `skip` to `skip + MAX_TOTAL` of ALL the spaces' rows, newest first. Each space is read to the end of the page
  // (`skip + MAX_TOTAL` rows, the ones of it that could be in the page), and the spaces are merged in the one order before the slice: a
  // read cut shorter, or stopped when the first spaces filled it, drops the rows of the later spaces and repeats others across pages.
  const reach = skip + MAX_TOTAL;
  const merged: LinkViolationDoc[] = [];
  for (const spaceId of spaces) {
    merged.push(...await col<LinkViolationDoc>(spaceCollection(spaceId, 'linkViolations'))
      .find({})
      .sort({ detectedAt: -1, _id: 1 })
      .limit(reach + 1)
      .toArray() as LinkViolationDoc[]);
  }
  // The store's own tie-break (`_id`, in code-unit order) so the merge and each space's read cut agree on which equal-time row comes first.
  merged.sort((a, b) => b.detectedAt.localeCompare(a.detectedAt) || (a._id < b._id ? -1 : a._id > b._id ? 1 : 0));
  const page = merged.slice(skip, reach);
  return { status: HTTP.OK, body: { violations: page, returned: page.length, truncated: merged.length > reach } };
}

/** `DELETE /api/conflicts/link-violations/:id`'s parameters. */
export const DeleteLinkViolationParams = z.object({ id: z.string().min(1).max(MAX_REVIEW_ID_LENGTH) });

/** Dismiss one link violation, in the first space where the token may write the queue that holds it: `204`, or `404`. */
export async function deleteLinkViolationAct(caller: ReviewCaller, params: z.input<typeof DeleteLinkViolationParams>): Promise<ReviewAnswer> {
  const parsed = DeleteLinkViolationParams.safeParse(params);
  if (!parsed.success) return { status: HTTP.NOT_FOUND, body: { error: 'Link violation not found' } };
  for (const spaceId of spacesWhereTokenMay(caller.rights, 'dataQuality', 'write')) {
    const result = await col<LinkViolationDoc>(spaceCollection(spaceId, 'linkViolations'))
      .deleteOne(asFilter<LinkViolationDoc>({ _id: parsed.data.id }));
    if (result.deletedCount > 0) {
      caller.onActed?.(spaceId);
      return { status: HTTP.NO_CONTENT };
    }
  }
  return { status: HTTP.NOT_FOUND, body: { error: 'Link violation not found' } };
}

/** Dismiss every link violation of the spaces the token may write the queue of. */
export async function clearLinkViolationsAct(caller: ReviewCaller): Promise<ReviewAnswer> {
  let dismissed = 0;
  for (const spaceId of spacesWhereTokenMay(caller.rights, 'dataQuality', 'write')) {
    const { deletedCount } = await col<LinkViolationDoc>(spaceCollection(spaceId, 'linkViolations')).deleteMany({});
    if (deletedCount > 0) caller.onActed?.(spaceId);
    dismissed += deletedCount;
  }
  return { status: HTTP.OK, body: { dismissed } };
}
