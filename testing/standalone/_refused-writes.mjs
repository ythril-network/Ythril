/**
 * A path the process may read and not write: every writer that names it fails with EACCES, until restored.
 *
 * The question it answers: "what does the server do when this file cannot be written?" `chmod` cannot stage it: the Docker test runner is root,
 * and root writes a read-only file. The twin for a path that cannot be LOOKED at is `_unreadable-paths.mjs`, whose error this throws.
 *
 * What a hand-written copy drops: a save writes a temporary file and renames it over the target, so the rename's DESTINATION is asked too, and
 * `syncBuiltinESMExports` runs, so a module that imported a writer by name sees the refusing one.
 */
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { eacces } from './_unreadable-paths.mjs';

const WRITERS = ['writeFileSync', 'renameSync', 'openSync', 'copyFileSync', 'appendFileSync'];

/**
 * @param {(path: string) => boolean} refuse  the paths that may not be written
 * @returns {() => void} puts the real writers back; call it in a `finally`
 */
export function refuseWrites(refuse) {
  const real = Object.fromEntries(WRITERS.map(n => [n, fs[n]]));
  const realAsync = fs.promises.writeFile;
  for (const n of WRITERS) {
    fs[n] = function refusing(...args) {
      const target = n === 'renameSync' || n === 'copyFileSync' ? args[1] : args[0];
      if (typeof target === 'string' && refuse(target)) throw eacces(target, 'open');
      return real[n].apply(this, args);
    };
  }
  fs.promises.writeFile = async function refusing(p, ...rest) {
    if (typeof p === 'string' && refuse(p)) throw eacces(p, 'open');
    return realAsync.call(this, p, ...rest);
  };
  syncBuiltinESMExports();
  return () => { for (const n of WRITERS) fs[n] = real[n]; fs.promises.writeFile = realAsync; syncBuiltinESMExports(); };
}
