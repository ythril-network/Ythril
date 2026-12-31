/**
 * How long may the name of a stored file be?
 *
 * The store writes a file under a temporary name first and then renames it into place (`files/stored-bytes.ts`). The temporary name is the
 * file's own with a mark behind it, and it has to fit on the disk as well. So a name this server makes up itself, such as the name of a
 * conflict copy (`sync/file-conflict.ts`), stays below what the disk takes by the length of that mark.
 */
import crypto from 'node:crypto';

/** The most bytes one name has on a Linux disk (`NAME_MAX`). Windows and macOS count characters, of which a name never has more than bytes. */
const MAX_NAME_BYTES = 255;

/** The name a file called `name` is written under before it is renamed into place: another one each time. */
export function tmpNameOf(name: string): string {
  return `${name}.${crypto.randomBytes(6).toString('hex')}.tmp`;
}

/** The most bytes a name has that the store can write. */
export const MAX_STORED_NAME_BYTES = MAX_NAME_BYTES - tmpNameOf('').length;
