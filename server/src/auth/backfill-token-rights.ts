/**
 * Derive a rights matrix for every token that lacks one, wherever `config.json` is read: at a start and at a reload.
 *
 * ## Why it is here and not in `config/loader.ts`
 *
 * It was there, and it pushed that file past its god-file freeze. The ratchet's instruction is to put new behaviour
 * beside a large file rather than inside it, and this is not configuration-loading behaviour: it is a token
 * migration that runs on what was loaded. The loader keeps one call at each of its two reads.
 *
 * ## Why a reload does it as well
 *
 * A file from before the matrix can be put back while the server runs. Nothing reads the older scope fields but this
 * step, so without it every token of that file reached nothing until the next start.
 *
 * ## Where the result goes
 *
 * Into the object in memory; the step itself writes no file. The next save of the settings writes the matrix with
 * everything else (owner ruling, 2026-08-13: *"translate old tokens into matrix rights and overwrite on update. only
 * matrix from now on."*).
 *
 * A migration at the read is the right shape here at all only because tokens are LOCAL state: `config.json` does not
 * sync. Synced data must be migrated lazily and self-healingly instead.
 */
import type { Config } from '../config/types.js';
import { migrateToken } from './rights-migration.js';
import { repairRights } from '../config/rights-shape.js';
import { log } from '../util/log.js';

/**
 * Give every token a `rights` object derived from its legacy fields, if it lacks one.
 *
 * Returns how many were filled, so a caller can log it and a test can assert the count rather than trusting
 * that the loop ran.
 *
 * A token that has one is left exactly as it is, whatever its older fields say.
 */
export function backfillTokenRights(config: Config): number {
  let filled = 0;
  for (const t of config.tokens ?? []) {
    if (t.rights) continue;
    t.rights = migrateToken(t) as unknown as typeof t.rights;
    filled++;
  }
  return filled;
}

/**
 * Bring every MALFORMED rights object back to the validated shape, and say how many needed it.
 *
 * ## Why this is a second pass and not a stronger `if` in the backfill above
 *
 * `backfillTokenRights` skips on `if (t.rights) continue;` — the PRESENCE of a matrix, with no look at its
 * SHAPE. That is correct for what it does, and it is exactly why a token carrying a malformed matrix was never
 * repaired at any boot, for ever: the migration ran, saw an object, and moved on. The owner's report reads as
 * *"the migration didn't work"* for that reason.
 *
 * Keeping the two apart also keeps the promise the backfill's tests pin: it must NEVER overwrite a matrix
 * somebody set. Widening that function's condition to "present and well-formed" would have made one function
 * responsible for both "derive from legacy" and "do not lose an operator's edit", and the repair below is the
 * half that must not reach for the legacy fields at all.
 *
 * A token whose `rights` is not an object has nothing to preserve, so that one — and only that one — is
 * re-derived from the legacy fields.
 */
export function repairTokenRights(config: Config): number {
  let repaired = 0;
  for (const t of config.tokens ?? []) {
    if (!t.rights) continue;                       // the backfill's job; a second opinion here would fight it
    const fixed = repairRights(t.rights);
    if (!fixed) {
      t.rights = migrateToken(t) as unknown as typeof t.rights;
      repaired++;
      continue;
    }
    if (!fixed.changed) continue;
    t.rights = fixed.rights;
    repaired++;
  }
  return repaired;
}

/** The tokens the last read derived rights for. */
let derivedByTheReadBefore: ReadonlySet<string> = new Set();

/**
 * The step of a start and of a reload: derive and repair, IN MEMORY, and write nothing.
 *
 * ## It has no save path, and that is the fix rather than an omission
 *
 * `loadConfig` says so above its call, and a reload must not write at all (`reloadConfig` says why). The
 * durable-migration gate exempts this function for that, and
 * `a-token-without-a-matrix-reaches-nothing.test.js` describes it the same way.
 *
 * **The code once did the opposite of all three.** It resolved `persist = save ?? defaultSave` and called it
 * whenever it had derived or repaired anything, so every boot ATTEMPTED the write.
 *
 * **It was in-memory only by ACCIDENT.** `defaultSave` reached for `require('../config/loader.js')` to
 * keep the import graph one-way, and `server/package.json` is `"type": "module"`, where `require` does
 * not exist. So the call threw, the `catch` logged a warning that named a retry at the next boot, and the
 * boot carried on — every boot, for ever, on every instance.
 *
 * Repairing it the obvious way — swapping the `require` for a real import — would write the settings file in
 * the middle of a read of it, at a reload over an edit from the host that has not arrived yet.
 *
 * **So the `save?` parameter is gone too.** An injectable save is a save path with the safety catch off:
 * the next caller passes one and the decision above is reversed at a call site, where no reviewer is
 * looking for it.
 */
export function migrateTokenRightsOnBoot(config: Config): number {
  const lacking = (config.tokens ?? []).filter(t => !t.rights).map(t => t.id);
  // Said for a token the read before did not derive for: a process that reads the same unsaved file again and again says it once.
  const further = lacking.some(id => !derivedByTheReadBefore.has(id));
  derivedByTheReadBefore = new Set(lacking);
  const filled = backfillTokenRights(config);
  const repaired = repairTokenRights(config);
  if (filled === 0 && repaired === 0) return 0;
  if (further) log.info(`Derived a rights matrix for ${filled} token(s) from their legacy fields (in memory only)`);
  // Said separately and at warn, because a repair means something wrote a shape the API refuses — the count
  // is the only place that is visible, and folding it into the line above would read as ordinary migration.
  if (repaired) log.warn(`Repaired a malformed rights matrix on ${repaired} token(s) — unknown areas dropped, missing areas set to 'none'`);
  return filled + repaired;
}
