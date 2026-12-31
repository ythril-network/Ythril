/**
 * The codes a file act answers with, read out of the server module that defines them (`server/src/files/act-answers.ts`).
 *
 * The client words each code (`files.refusal.<code>`, `conflicts.refusal.<code>`), and nothing ties its sentences to the codes
 * the server really sends: a code the server gains has no words until a spec reads the list, and a code the server drops leaves a
 * sentence nobody can reach. Two specs ask that question, so it is asked here once.
 *
 * **It throws on an empty answer.** A moved file or a changed spelling in that module would otherwise yield no codes, and every
 * loop written over "each code" would pass over nothing and report clean.
 *
 * **It reads the code, not the prose.** The module's comments are removed first, by the stripper every source gate uses
 * (`testing/standalone/_strip-comments.mjs`, line comments before block comments): a code spelled in a docblock (`code: 'x'` as an
 * example, or a retired one named in a note) is not a code a branch answers with, and a loop over "each code" would demand words for it.
 *
 * Read by PATH from the repository root, as the specs that use it always did: a client spec cannot import server code, and the stripper
 * is loaded by a path the type-checker does not follow for the same reason (`rootDir` is `src`).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ACT_ANSWERS = resolve(__dirname, '../../../../server/src/files/act-answers.ts');
const STRIP_COMMENTS = resolve(__dirname, '../../../../testing/standalone/_strip-comments.mjs');

const { stripComments } = await import(/* @vite-ignore */ pathToFileURL(STRIP_COMMENTS).href) as { stripComments: (src: string) => string };

/** Fewer than the server has ever had: it tells "none found" from "found". */
const FLOOR = 5;

export function serverActCodes(): string[] {
  const codes = [...stripComments(readFileSync(ACT_ANSWERS, 'utf8')).matchAll(/code: '([a-z_]+)'/g)]
    .map(m => m[1]!)
    .filter((v, i, all) => all.indexOf(v) === i);
  if (codes.length < FLOOR) {
    throw new Error(`found ${codes.length} act codes in ${ACT_ANSWERS} — fewer than ${FLOOR}, so the module moved or its spelling changed, `
      + 'and a check over each code would report clean about nothing.');
  }
  return codes;
}

const CONFLICTS_ROUTE = resolve(__dirname, '../../../../server/src/review/conflict-acts.ts');

/**
 * The codes the conflicts route answers with of its own, beside the file acts' (`NotAFileCopy`, Q-426: a METADATA conflict has no copy to keep or move).
 * They are spelled in the conflict acts (`review/conflict-acts.ts`, which the route translates) as `readonly code = '<code>'` on a refusal class, and nowhere in `act-answers.ts`. Throws on none, for the reason
 * `serverActCodes` does.
 */
export function serverConflictCodes(): string[] {
  const codes = [...stripComments(readFileSync(CONFLICTS_ROUTE, 'utf8')).matchAll(/readonly code = '([a-z_]+)'/g)].map(m => m[1]!);
  if (codes.length < 1) {
    throw new Error(`found no refusal code in ${CONFLICTS_ROUTE}, so the class moved or its spelling changed, and a check over each code would report clean about nothing.`);
  }
  return codes;
}

const SERVER_ERRORS = resolve(__dirname, '../../../../server/src/util/errors.ts');

/**
 * The code of a write that another write of the same record overtook (`RecordWriteRaceLost`). A conflict resolution answers it when the
 * file changed at the same moment; it is no file act's, so `act-answers.ts` does not spell it. It throws when the constant is gone.
 */
export function serverWriteRaceCode(): string {
  const code = /export const WRITE_RACE_LOST = '([a-z_]+)'/.exec(stripComments(readFileSync(SERVER_ERRORS, 'utf8')))?.[1];
  if (!code) throw new Error(`no WRITE_RACE_LOST in ${SERVER_ERRORS}, so the constant moved or its spelling changed.`);
  return code;
}

const SPACE_ACT_KINDS = resolve(__dirname, '../../../../server/src/config/types-space-acts.ts');

/**
 * The codes a write to a space is refused with while an act stands over it (`writeRefusalCode` of every kind in `SPACE_ACT_KINDS`).
 * They are not in `act-answers.ts`: a file route gets them from the write gate in front of the act. So a spec asking "does the server
 * still answer the code this sentence words" asks `serverActCodes()` AND this one, or it calls a live sentence one nobody can reach.
 * It throws below the number of kinds the server has had, for the reason `serverActCodes` does. The gate has one code more with no act behind it, for a
 * space that nobody has asked yet for links from before 5.0 (`SPACE_NOT_ASKED_CODE`); it is read beside them and missed as loudly.
 */
export function serverWriteClosedCodes(): string[] {
  const source = stripComments(readFileSync(SPACE_ACT_KINDS, 'utf8'));
  const codes = [...source.matchAll(/writeRefusalCode:\s*'([a-z_]+)'/g)].map(m => m[1]!);
  const notAsked = /\bSPACE_NOT_ASKED_CODE = '([a-z_]+)'/.exec(source)?.[1];
  if (codes.length < FLOOR || notAsked === undefined) {
    throw new Error(`found ${codes.length} write-refusal codes in ${SPACE_ACT_KINDS} and ${notAsked ?? 'none'} for a space not asked yet, so the record moved `
      + `or its spelling changed (at least ${FLOOR} are expected), and a check over each code would report clean about nothing.`);
  }
  return [...codes, notAsked];
}
