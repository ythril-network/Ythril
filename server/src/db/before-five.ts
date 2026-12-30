/**
 * The two forms a version before 5.0 stored that this version does not read, and the refusal of a backup or an export that holds one.
 *
 * ## What it prevents
 *
 * Before 5.0 a space's facts lay under the name `memories`, and a link was an id in a list on the fact, the chrono entry or the file. The
 * restore knows no collection `<space>_memories`, so it would empty the space and load no facts. The lists would be stored, no reader looks at
 * them and no start makes links of them: the next start would end over the space (`old-link-lists.ts`). Each door
 * would answer that all went well.
 *
 * ## The rule
 *
 * A door that would lose what is stored this way refuses before it replaces any data, and says which version reads it. It converts nothing:
 * the version that wrote the data and the 6.5 start do that.
 *
 * - **Facts under the old name** are refused where there is no collection under today's name. A database that holds both serves today's,
 *   an empty one too (`rename-memories-to-facts.ts` says so at every start), so its backup restores what it served.
 * - **Old lists** are refused for every space, whether its links are converted or not: no later start converts what arrives in them. A row
 *   that is no live file is not asked, because no conversion ever read its lists.
 */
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
  `the ${kind} holds ${holds} in the form from before 5.0, which this version does not read. Load it on an instance of the version that `
  + `wrote it (a 4.x instance, as a rule), upgrade that instance to 6.5, start it once and make a new ${kind} there`;

/** The first old list of `record`, one of `family`, that holds a link; null when none does (an empty list holds nothing to lose). */
function oldLinkList(family: string, record: unknown): string | null {
  if (!Object.hasOwn(ARRAYS_BY_SUFFIX, family) || record === null || typeof record !== 'object') return null;
  if (family === 'files' && Object.keys(LIVE_FILE_ROW).some(key => Object.hasOwn(record, key))) return null;
  return ARRAYS_BY_SUFFIX[family]?.find(list => {
    const ids = (record as Record<string, unknown>)[list];
    return Array.isArray(ids) && ids.length > 0;
  }) ?? null;
}

/** THROWS {@link BackupBeforeFive} when the backup's manifest lists the facts of a space that `asked` names under the old name only. */
export function refuseOldFacts(collections: readonly BackupCollection[], asked: (spaceId: string) => boolean): void {
  for (const { name, count } of collections) {
    if (count === 0 || !name.endsWith(OLD_SUFFIX)) continue;
    const spaceId = name.slice(0, -OLD_SUFFIX.length);
    if (!asked(spaceId) || collections.some(c => c.name === spaceId + NEW_SUFFIX)) continue;
    throw new BackupBeforeFive(sentence('backup', `facts ('${name}')`));
  }
}

/** The question a restore asks of every record of a space that `asked` names: THROWS {@link BackupBeforeFive} for a link in an old list. */
export function refuseOldLinks(asked: (spaceId: string) => boolean): (collection: string, record: Record<string, unknown>) => void {
  return (collection, record) => {
    const at = parseSpaceCollection(collection);
    const list = at && oldLinkList(at.suffix, record);
    if (list && asked(at.spaceId)) throw new BackupBeforeFive(sentence('backup', `links ('${list}' in '${collection}')`));
  };
}

/** The question an import asks of every document of a body: THROWS {@link ExportBeforeFive} for one the space would lose. */
export function refuseOldExport(key: string, doc: unknown): void {
  if (key === OLD_SUFFIX.slice(1)) throw new ExportBeforeFive(sentence('export', `facts ('${key}')`));
  const list = oldLinkList(key, doc);
  if (list) throw new ExportBeforeFive(sentence('export', `links ('${list}' in '${key}')`));
}
