/**
 * Is there room for the schema a write would store: is its stored text within the one size bound, and does its growth fit in the storage
 * quota? (bundle-382, Q-981; owner's decision: a space holds as many types as its storage allows.)
 *
 * ## The one bound, and why it is this one
 *
 * A schema's stored text is kept whole as one row of the space's schema snapshots (`schema-snapshot-store.ts`), one MongoDB document of at most
 * {@link MAX_BSON_OBJECT_SIZE} bytes, and a peer fetches that text over HTTP and refuses one past {@link SCHEMA_SNAPSHOT_MAX_BYTES}. The peer's
 * limit is the smaller (10 MiB against 16 MiB, with the row's own fields in the rest of the difference), so it binds first and is the only bound
 * asked here: a schema between the two would be stored and could never sync, and one past both is refused by this test as well. The limit is
 * imported from the snapshot module, never copied, so a change to what peers take moves this bound with it.
 *
 * ## What it prevents
 *
 * - **A count that refuses what the store holds.** The fixed limit of 200 types per knowledge type refused ontologies and benchmark imports a
 *   space had room for. What can break is the schema's SIZE. A schema past the bound would be written to the config and then fail its snapshot
 *   write or its sync detached, with the caller told it was saved; it is refused here instead, with the limit named in bytes, before anything is
 *   written.
 * - **A schema that grows past a storage limit.** The snapshot rows are records of the space, so a write that grows the schema asks for the GROWTH
 *   (the new text less the stored one), as a fact write asks for its own bytes, and is refused with the answer of every write there is no room for
 *   (`quota/quota-answer.ts`). Asking for the whole next schema refused a small addition to a large schema while there was room for it. A space
 *   that is only being created has no limit of its own yet: the instance's are asked.
 * - **A space locked out of its own settings.** A write that does not grow the schema is never refused: it returns before the size test, so a
 *   space whose stored schema is already over the bound (it grew past it before, or the bound was lowered) still takes a settings change and a
 *   shrink, and at the storage limit an owner can still remove types to make room. The copy of the larger schema is kept then too, unasked.
 * - **Copies nobody asked for.** The door that keeps the schema it replaces in a file names the size of that file, so that saving large schemas in turn
 *   does not fill a space past its limit.
 *
 * Every door that writes a type schema asks {@link schemaRoomRefusal} before it writes anything: the settings write (`writeSpaceMeta`: the
 * space PATCH, `schema_update`, the schema-from-RDF write), the schema-from-RDF dry run and the data import's schema option (through
 * `judgeSchemaProposal`), space create (`planSpaceCreate`), `PUT /api/spaces/:id/schema` (before the backup of the schema it replaces), the
 * single-type `PUT` and a library group apply. A networked write is asked when it is proposed only; nothing asks again when its round lands.
 */
import type { SpaceMeta } from '../config/types.js';
import { MAX_BSON_OBJECT_SIZE } from '../db/one-command.js';
import { quotaAnswer, type NO_ROOM_STATUS, type NoRoomBody } from '../quota/quota-answer.js';
import { holdRoom } from '../quota/space-room.js';
import { schemaTextOf } from './schema-stamp.js';
import { SCHEMA_SNAPSHOT_MAX_BYTES } from './schema-snapshot.js';

/** The code of a schema past the size bound. */
export const SCHEMA_TOO_LARGE = 'schema_too_large';
const TOO_LARGE = 413;

export type SchemaRoomRefusal =
  | { status: typeof TOO_LARGE; body: { error: string; code: typeof SCHEMA_TOO_LARGE } }
  | { status: typeof NO_ROOM_STATUS; body: NoRoomBody };

const MiB = 1024 * 1024;
/** The digits the size of a schema is shown with. */
const SHOWN_DIGITS = 2;

// One snapshot row must hold the bound and what it holds beside the text: the bound that binds first is the peer's, never the document's.
if (SCHEMA_SNAPSHOT_MAX_BYTES >= MAX_BSON_OBJECT_SIZE) throw new Error('SCHEMA_SNAPSHOT_MAX_BYTES is no longer below one stored document: a schema inside it would not fit its snapshot row');

/**
 * The refusal of a write that would store `next` as the schema of `spaceId`, which now holds `current`, or null when there is room. Asked before anything is
 * written. `backup`: the bytes of the file in which the door keeps the schema it replaces. `onlyTried`: nothing is going to be written (a dry run), so an
 * alarm on refused writes stays quiet.
 */
export async function schemaRoomRefusal(
  spaceId: string, current: SpaceMeta | undefined, next: SpaceMeta, { backup = 0, onlyTried = false }: { backup?: number; onlyTried?: boolean } = {},
): Promise<SchemaRoomRefusal | null> {
  const nextText = schemaTextOf(next);
  const nextBytes = Buffer.byteLength(nextText, 'utf8');
  const growth = nextBytes - Buffer.byteLength(schemaTextOf(current), 'utf8');
  // First: a smaller schema is never asked for, its backup included, and one of the same size for its backup alone.
  if (growth < 0 || growth + backup === 0) return null;
  // The bound is for what a write adds, whatever the stored size.
  if (growth > 0 && nextBytes > SCHEMA_SNAPSHOT_MAX_BYTES) {
    return { status: TOO_LARGE, body: { code: SCHEMA_TOO_LARGE, error:
      `The schema would take ${nextBytes} bytes (${(nextBytes / MiB).toFixed(SHOWN_DIGITS)} MiB), more than the ${SCHEMA_SNAPSHOT_MAX_BYTES} bytes (${SCHEMA_SNAPSHOT_MAX_BYTES / MiB} MiB) `
      + 'a schema may take: peers refuse to fetch a larger one, so it could never sync. Nothing was written; remove or shorten types to fit.' } };
  }
  try {
    // The caller writes after this answer, or is refused for something else: either way the bytes count until the next measurement.
    (await holdRoom(spaceId, { brain: growth, files: backup }, { onlyTried })).end();
    return null;
  } catch (err) {
    const noRoom = quotaAnswer(err);
    if (!noRoom) throw err;
    return noRoom;
  }
}
