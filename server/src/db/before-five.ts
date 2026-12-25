/**
 * The two forms a version before 5.0 stored that this version does not read, and the refusal of a backup or an export that holds one.
 *
 * ## What it prevents
 *
 * Before 5.0 a space's facts lay under the name `memories`, and a link was an id in a list on the fact, the chrono entry or the file. The
 * start converts both, once, in the database it finds: a restore and an import bring them in behind it. The restore knew no collection
 * `<space>_memories`, so it emptied the space and loaded no facts; the old lists were stored, no reader looks at them, and the next
 * start clears them off a space whose links are converted (`drop-link-arrays.ts`). Each door answered that all went well.
 *
 * ## The rule
 *
 * A door that would lose what is stored this way refuses before it changes anything, and says which version reads it. It converts nothing:
 * the version that wrote the data and the 6.5 start do that.
 *
 * - **Facts under the old name** are refused where nothing lies under today's name. A database that holds both serves today's
 *   (`rename-memories-to-facts.ts` says so at every start), so its backup restores what it served.
 * - **Old lists** are refused for a space whose links are converted. For one that is not, the lists are the links, and its next start
 *   converts them. An import stores no list of a file (`fileMetaForWire`), so it refuses those for every space.
 */
import { getConfig } from '../config/loader.js';
import { LIVE_FILE_ROW } from '../files/live-file-row.js';
import { ExportBodyMalformed } from '../sync/export-stream.js';
import { ARRAYS_BY_SUFFIX } from './drop-link-arrays.js';
import { NEW_SUFFIX, OLD_SUFFIX } from './rename-memories-to-facts.js';
import { BackupNotWhole, type BackupCollection } from './restore.js';
import { parseSpaceCollection } from './space-collection.js';

/** A backup in the form from before 5.0: the door answers `400 backup_before_5_0`, and an act that meets it needs an abandon. */
export class BackupBeforeFive extends BackupNotWhole {
  override name = 'BackupBeforeFive';
}

/** An export in the form from before 5.0: the door answers `400 export_before_5_0`. */
export class ExportBeforeFive extends ExportBodyMalformed {}

const sentence = (kind: 'backup' | 'export', holds: string): string =>
  `the ${kind} holds ${holds} in the form from before 5.0, which this version does not read. `
  + `Load it on the version that wrote it, upgrade that instance to 6.5, start it once and make a new ${kind} there`;

/**
 * The first old list of `record`, one of `family`, that holds a link; null when none does. An empty list holds nothing to lose, and neither
 * does a row that is not a live file: the conversion reads no list of those.
 */
function oldLinkList(family: string, record: unknown): string | null {
  if (!Object.hasOwn(ARRAYS_BY_SUFFIX, family) || record === null || typeof record !== 'object') return null;
  if (family === 'files' && Object.keys(LIVE_FILE_ROW).some(key => Object.hasOwn(record, key))) return null;
  return ARRAYS_BY_SUFFIX[family]?.find(list => {
    const ids = (record as Record<string, unknown>)[list];
    return Array.isArray(ids) && ids.length > 0;
  }) ?? null;
}

const linksAreConverted = (spaceId: string): boolean => getConfig().spaces.find(s => s.id === spaceId)?.completeLinkage === true;

/** THROWS {@link BackupBeforeFive} when the backup's manifest lists the facts of a space that `asked` names under the old name only. */
export function refuseOldFacts(collections: readonly BackupCollection[], asked: (spaceId: string) => boolean): void {
  for (const { name, count } of collections) {
    if (count === 0 || !name.endsWith(OLD_SUFFIX)) continue;
    const spaceId = name.slice(0, -OLD_SUFFIX.length);
    if (!asked(spaceId) || collections.some(c => c.name === spaceId + NEW_SUFFIX)) continue;
    throw new BackupBeforeFive(sentence('backup', `facts ('${name}')`));
  }
}

/** THROWS {@link BackupBeforeFive} when `record` of the backup's `collection` holds a link in an old list and its space would lose it. */
export function refuseOldLinks(collection: string, record: Record<string, unknown>): void {
  const at = parseSpaceCollection(collection);
  const list = at && oldLinkList(at.suffix, record);
  if (list && linksAreConverted(at.spaceId)) throw new BackupBeforeFive(sentence('backup', `links ('${list}' in '${collection}')`));
}

/** The question the import into `spaceId` asks of every document of a body: THROWS {@link ExportBeforeFive} for one the space would lose. */
export function refuseOldExport(spaceId: string): (key: string, doc: unknown) => void {
  const converted = linksAreConverted(spaceId);
  return (key, doc) => {
    if (key === OLD_SUFFIX.slice(1)) throw new ExportBeforeFive(sentence('export', `facts ('${key}')`));
    const list = converted || key === 'files' ? oldLinkList(key, doc) : null;
    if (list) throw new ExportBeforeFive(sentence('export', `links ('${list}' in '${key}')`));
  };
}
