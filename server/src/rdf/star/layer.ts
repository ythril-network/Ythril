/**
 * Which layer of the star snapshot a stored statement is in (Q-961 S13a): the one rule, spelled once.
 *
 * ## The question it answers
 *
 * "Given a quad row's counts, is the statement in K, in F, or in neither?" `nK` counts the knowledge and link records that state it, `nF` the
 * file records. K holds every row some knowledge or link record states (`nK > 0`); F the rows only file records state; a row no record
 * states is in neither. The snapshot load asks it for every stored row, and S13's write overlay asks it for every row an apply announces
 * (`triple-index/applied.ts`), so the two can never weigh the counts differently.
 *
 * ## What it prevents
 *
 * A second spelling that put F before K, or counted `>= 0`, would hand a file statement to a reader without the files right, who reads K
 * alone. `a-statements-layer-is-decided-in-one-module.test.js` fails any comparison of the counts outside this module.
 */

/** The layers: none is falsy, so a reader may skip it with a truth test. */
export const LAYER = Object.freeze({ NONE: 0, K: 1, F: 2 } as const);
export type StatementLayer = typeof LAYER[keyof typeof LAYER];

/** The layer of a statement whose row counts `nK` knowledge and link records and `nF` file records. */
export function statementLayer(nK: number, nF: number): StatementLayer {
  return nK > 0 ? LAYER.K : nF > 0 ? LAYER.F : LAYER.NONE;
}
