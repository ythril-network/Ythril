/**
 * An edge's period: the half-open span `[validFrom, validUntil)` the relationship holds for (Q-877, owner decision D-79; design D-80 b2).
 *
 * ## The questions it answers, and what each prevents
 *
 * - **What a caller's bound is stored as** ({@link normalisedPeriod}): the fixed-width UTC instant `util/iso-instant.ts` reads, a date-only
 *   `validFrom` as the start of its period and a date-only `validUntil` as the start of the NEXT one (`"2023"` holds through 2023). Every planner
 *   input and the patch writer go through it, so no door stores `"2021"` and no reader compares it with an instant. The sent precision is not kept.
 * - **Whether a period is in order** ({@link periodOrderError}): `validFrom >= validUntil` holds for no instant, and is refused naming both
 *   fields, wherever one of the two is the stored edge's (a converge, a patch).
 * - **Which edges hold at a moment or in a window** ({@link validityPredicate}): the one database predicate naming the two fields. An absent bound
 *   is open; the start is inside the period and the end is not. `edge-validity-is-compared-in-one-module` fails any other source naming either field
 *   in a predicate, so a walk, recall's expansion and `filter` (Q-878) cannot each spell the comparison their own way.
 *
 * Retention (`ttlDays`, `_expireAt`) is not a period: it is how long the RECORD is kept, and an edge whose period has ended is still a true record
 * about the past.
 *
 * It imports only leaves (the instant reader and the refusal class), because the shape table and the sync schema leaf read it.
 */
import { isoInstant } from '../util/iso-instant.js';
import { RequestRefusal } from '../util/errors.js';

/** The two fields of an edge's period, in the order a refusal names them. */
export const EDGE_PERIOD_FIELDS = ['validFrom', 'validUntil'] as const;
export type EdgePeriodField = (typeof EDGE_PERIOD_FIELDS)[number];

/** How each field reads a date-only text: a start is its first instant, an end the first instant after it. */
const READING: Readonly<Record<EdgePeriodField, 'start' | 'after'>> = { validFrom: 'start', validUntil: 'after' };

/** The forms a bound may be written in, as every refusal and both tool schemas state them. */
export const PERIOD_FORMS_TEXT = 'an ISO 8601 instant: a year (2021), a month (2021-03), a day (2021-03-15) or a date-time with its offset '
  + '(2021-03-15T09:30:00+01:00), years 0000 to 9999';

/** The refusal for one bound that names no instant, or `null` when it is one of the forms. */
export function periodBoundError(field: EdgePeriodField, value: unknown): string | null {
  return isoInstant(value, READING[field]) === null ? `\`${field}\` must be ${PERIOD_FORMS_TEXT}` : null;
}

/** The refusal for a period of two stored-form bounds that holds for no instant, naming both, or `null`. An absent bound is open. */
export function periodOrderError(validFrom: string | undefined, validUntil: string | undefined): string | null {
  if (validFrom === undefined || validUntil === undefined || validFrom < validUntil) return null;
  return `\`validFrom\` (${validFrom}) must be before \`validUntil\` (${validUntil}): a period holds from \`validFrom\` up to, `
    + 'not including, `validUntil`';
}

/** Throws the {@link periodOrderError} as a request refusal: for a writer that merged a stated bound with a stored one. */
export function refusePeriodOutOfOrder(validFrom: string | undefined, validUntil: string | undefined): void {
  const said = periodOrderError(validFrom, validUntil);
  if (said) throw new RequestRefusal(said);
}

/**
 * A copy of `input` with each bound it STATES in the stored form, the order refused; a bound it does not state stays absent (no key).
 * Throws a {@link RequestRefusal} naming the field for a bound that is no instant, and naming both for a period that holds for no instant.
 * Idempotent: a stored-form bound reads back as itself.
 */
export function normalisedPeriod<T extends { validFrom?: unknown; validUntil?: unknown }>(input: T): T {
  if (input.validFrom === undefined && input.validUntil === undefined) return input;
  const out: Record<string, unknown> = { ...input };
  for (const field of EDGE_PERIOD_FIELDS) {
    if (input[field] === undefined) { delete out[field]; continue; }
    const at = isoInstant(input[field], READING[field]);
    if (at === null) throw new RequestRefusal(periodBoundError(field, input[field])!);
    out[field] = at;
  }
  refusePeriodOutOfOrder(out['validFrom'] as string | undefined, out['validUntil'] as string | undefined);
  return out as T;
}

/** A period's two bounds, each in the stored form or absent. */
export interface EdgePeriod { validFrom?: string; validUntil?: string }

/** The bounds `from` states, as written, with no key for one it does not: how a door's options hand the period to the planner input. */
export function periodOf(from: { validFrom?: string; validUntil?: string } | undefined): EdgePeriod {
  return {
    ...(from?.validFrom !== undefined ? { validFrom: from.validFrom } : {}),
    ...(from?.validUntil !== undefined ? { validUntil: from.validUntil } : {}),
  };
}

/**
 * The period a PATCH of a stored edge (`updateEdgeById`) leaves, written into the patch's `$set`: each bound the patch states, normalised, over the
 * stored one; a bound the patch removes (in `$unset`, put there by `deleteFields`) is absent and never set. The period left is refused naming both
 * when it holds for no instant, so a `validUntil` before the stored `validFrom` writes nothing. Returns the bounds the patch stated and kept, in the
 * stored form: what the answer carries over the stored edge. Throws a {@link RequestRefusal} as {@link normalisedPeriod} does.
 *
 * Here rather than in the patch writer so the stated-over-stored rule, the removal and the order check cannot be taken apart there.
 */
export function patchPeriod(
  stored: EdgePeriod, stated: { validFrom?: unknown; validUntil?: unknown }, $set: Record<string, unknown>, $unset: Record<string, unknown>,
): EdgePeriod {
  const said = normalisedPeriod({ validFrom: stated.validFrom, validUntil: stated.validUntil }) as EdgePeriod;
  const left: EdgePeriod = {};
  const kept: EdgePeriod = {};
  for (const field of EDGE_PERIOD_FIELDS) {
    if (field in $unset) { delete $set[field]; continue; }
    const value = said[field] ?? stored[field];
    if (value !== undefined) left[field] = value;
    if (said[field] !== undefined) { $set[field] = said[field]; kept[field] = said[field]; }
  }
  refusePeriodOutOfOrder(left.validFrom, left.validUntil);
  return kept;
}

/**
 * The refusal a body's period earns on its own (each stated bound an instant, the two in order), or `null`: what the shape table asks of every
 * door's body, before anything is read. A bound the stored edge holds is judged by the writer ({@link refusePeriodOutOfOrder}).
 */
export function periodBodyError(body: Readonly<Record<string, unknown>>): string | null {
  for (const field of EDGE_PERIOD_FIELDS) {
    if (body[field] === undefined) continue;
    const said = periodBoundError(field, body[field]);
    if (said) return said;
  }
  if (body['validFrom'] === undefined || body['validUntil'] === undefined) return null;
  return periodOrderError(isoInstant(body['validFrom'], 'start')!, isoInstant(body['validUntil'], 'after')!);
}

/** When a reader asks: at one instant, or over a window `[from, until)`. Both in the stored form. */
export type ValidityAt = { asOf: string } | { between: readonly [string, string] };

/**
 * The database predicate selecting the edges whose period holds `at`: as of an instant, `(validFrom absent or <= t) and (validUntil absent or > t)`;
 * over a window `[a, b)`, every period that overlaps it, `(validFrom absent or < b) and (validUntil absent or > a)`. The one place a predicate
 * names the two fields (see the module docblock).
 */
export function validityPredicate(at: ValidityAt): Record<string, unknown> {
  const [startsBy, endsAfter] = 'asOf' in at
    ? [{ validFrom: { $lte: at.asOf } }, { validUntil: { $gt: at.asOf } }]
    : [{ validFrom: { $lt: at.between[1] } }, { validUntil: { $gt: at.between[0] } }];
  return {
    $and: [
      { $or: [{ validFrom: { $exists: false } }, startsBy] },
      { $or: [{ validUntil: { $exists: false } }, endsAfter] },
    ],
  };
}

/** The two fields as a tool publishes them: one description per field, so `save_edge`, `update_edge`, inline edges and `save_bulk` say the same. */
export const EDGE_PERIOD_SCHEMAS = Object.freeze({
  validFrom: {
    type: 'string',
    description: 'When this relationship starts to hold, inclusive. ' + PERIOD_FORMS_TEXT.charAt(0).toUpperCase() + PERIOD_FORMS_TEXT.slice(1)
      + '. Stored as one UTC instant (`2021-03` is `2021-03-01T00:00:00.000Z`); the precision you sent is not kept. Absent: it has held '
      + 'for as long as anyone knows. Not the record\'s retention (`ttlDays`): a relationship that ended is still a true record of the past.',
  },
  validUntil: {
    type: 'string',
    description: 'When this relationship stops holding, EXCLUSIVE: the period is `[validFrom, validUntil)`. Same forms as `validFrom`; a date '
      + 'without a time names the whole of that period, so `"2023"` holds through 2023 and is stored as `2024-01-01T00:00:00.000Z`. Absent: it '
      + 'still holds. Must be after `validFrom`, or the write is refused naming both.',
  },
});
