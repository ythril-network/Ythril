/**
 * The shipped UCUM table, read once on first use (Q-990): the Node half of the converter, so `ucum.ts` stays browser-safe.
 *
 * `defaultUcumTable` reads `ucum/ucum-essence.xml` beside this package's `dist`, checks its bytes against the pinned sha256 (a file
 * edited or swapped in an image refuses to load, as the UCUM licence forbids an edited copy and a converter must not read one) and
 * reads it with `readUcumTable`, which refuses a table cut short or of another version. Importing this module makes it the table
 * every function of `ucum.ts` takes when it is passed none; the package's main entry imports it, the browser-safe `./units` does not.
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { readUcumTable, setDefaultUcumTableLoader, UcumTableRefused, UCUM_TABLE_SOURCE, type UcumTable } from './ucum.js';

const SHIPPED = new URL('../ucum/ucum-essence.xml', import.meta.url);
/** What the one read of the shipped file came to: the table, or what refused it. Kept, so a file that cannot load is read and hashed once, not on every call. */
let outcome: { readonly table: UcumTable } | { readonly failure: unknown } | undefined;

/**
 * The UCUM table this package ships, read and checked on first call, then kept (a refusal too: the file is not read again until the
 * process restarts). Throws `UcumTableRefused` for a changed or cut file and the file system's own error for a missing one. The table
 * carries the checksum it was read under (`UcumTable.sha256`), which is what a stored converted value names its table by.
 */
export function defaultUcumTable(): UcumTable {
  if (outcome === undefined) {
    try {
      const bytes = readFileSync(SHIPPED);
      const hash = createHash('sha256').update(bytes).digest('hex');
      if (hash !== UCUM_TABLE_SOURCE.sha256) {
        throw new UcumTableRefused(`The UCUM table at ${SHIPPED.pathname} is not the official file (sha256 ${hash}, expected ${UCUM_TABLE_SOURCE.sha256}), so it is not loaded.`);
      }
      outcome = { table: readUcumTable(bytes.toString('utf8'), hash) };
    } catch (failure) {
      outcome = { failure };
    }
  }
  if ('failure' in outcome) throw outcome.failure;
  return outcome.table;
}

setDefaultUcumTableLoader(defaultUcumTable);
