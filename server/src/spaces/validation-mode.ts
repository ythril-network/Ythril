/**
 * What a space's `validationMode` means, said once (Q-995): whether it judges keys and rules (`judgesKeys`) and whether it refuses what it
 * judges (`validationRefuses`). The verdict built from them is `applyValidation` (`schema-validation.ts`).
 *
 * ## What it prevents
 *
 * A site that compared the mode itself kept its own idea of what a mode means: the rules engine ran in `warn` and `strict` by its own test,
 * and a door that did the same would store in `off` what every other door refuses once a companion row refuses in every mode (Q-993).
 * `the-validation-mode-is-read-in-one-place.test.js` refuses a comparison of the mode anywhere else in `server/src`.
 *
 * A leaf: the validator and the rules engine both read it, and neither imports the other through it.
 */
import type { SpaceMeta } from '../config/types.js';

/**
 * The mode a space says, and `off` for a space that never said: the one place an unsaid mode is given a value. A site that handed the mode on
 * (an import's options, the extraction's check) or counted spaces by it wrote the default as a literal beside its own read, and two literals can
 * disagree about what a space that never said means. It takes the record and nothing else: a reader that took the default as an argument left
 * the choice to each site again, which is what this prevents (`the-validation-mode-is-read-in-one-place.test.js` refuses a mode reader given a
 * second argument). A site that must DECIDE asks `judgesKeys` or `validationRefuses`; this is for passing the mode on whole, to a reader that
 * decides through them. A meaning with another default is a reader of its own name, like {@link sparqlUpdateModeOf}.
 */
export const validationModeOf = (meta: Pick<SpaceMeta, 'validationMode'> | undefined): NonNullable<SpaceMeta['validationMode']> =>
  meta?.validationMode ?? 'off';

/**
 * The mode a SPARQL Update plans its writes under: a space that never said is `warn`, where every other door reads it as `off`
 * ({@link validationModeOf}). The Update act planned an unsaid mode as `warn` from the start, so the statements an Update changes are judged and
 * reported (never refused) in a space that said nothing; it is kept as it was so that no door's behaviour changes with the review of the one
 * default (Q-995, review round 2, R2-3). Whether the two meanings should agree is a decision of its own, not this reader's.
 */
export const sparqlUpdateModeOf = (meta: Pick<SpaceMeta, 'validationMode'> | undefined): NonNullable<SpaceMeta['validationMode']> =>
  meta?.validationMode ?? 'warn';

/**
 * Whether this space judges a record at all: `warn` and `strict` do, `off` (and a space that never said) evaluates nothing the
 * undeclared-key rule or a rule asks (R6-1). The value rules run in every mode and the MODE decides what is surfaced (`applyValidation`); a
 * rule that is new has no history to keep, so it is held to the stricter reading.
 */
export const judgesKeys = (meta: SpaceMeta | undefined): boolean => meta?.validationMode === 'warn' || meta?.validationMode === 'strict';

/**
 * Whether this space REFUSES a write that breaks its schema — `validationMode: 'strict'`, and nothing else.
 *
 * What `strict` means was spelled where it was needed, and the functional guard (`Q-439`) needs it at two more sites: the planner's stamp on
 * an edge insert and the relabel's. A site that spelled it for itself drifts from `applyValidation` — a space flipped to `warn` that still
 * refuses a second manager, or a strict one that stamps nothing. `applyValidation`, the planner and the relabel all ask this.
 */
export function validationRefuses(meta: SpaceMeta | undefined): boolean {
  return meta?.validationMode === 'strict';
}
