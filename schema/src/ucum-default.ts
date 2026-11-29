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
let loaded: UcumTable | undefined;

/** The UCUM table this package ships, read and checked on first call, then kept. Throws `UcumTableRefused` for a changed file. */
export function defaultUcumTable(): UcumTable {
  if (loaded) return loaded;
  const bytes = readFileSync(SHIPPED);
  const hash = createHash('sha256').update(bytes).digest('hex');
  if (hash !== UCUM_TABLE_SOURCE.sha256) {
    throw new UcumTableRefused(`The UCUM table at ${SHIPPED.pathname} is not the official file (sha256 ${hash}, expected ${UCUM_TABLE_SOURCE.sha256}), so it is not loaded.`);
  }
  loaded = readUcumTable(bytes.toString('utf8'));
  return loaded;
}

setDefaultUcumTableLoader(defaultUcumTable);
