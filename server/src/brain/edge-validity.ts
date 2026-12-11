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
 *   in a predicate, so a walk, recall's expansion and `filter` (Q-878) cannot each spell the comparison their own way. {@link holdsAt} is the
 *   same rule in memory, for a reader cutting rows it already holds.
 * - **What a read asks** (Q-878): a walk ({@link walkValidity}) reads as of NOW when it names no moment (owner decision D-85) and every period
 *   under `validity: 'any'`; `filter` ({@link literalValidity}) is the literal read, so no moment means every edge, and a moment on another
 *   collection is refused naming it. Both read `asOf` and `validBetween` here, so the doors refuse alike and in the same words.
 *
 * Retention (`ttlDays`, `_expireAt`) is not a period: it is how long the RECORD is kept, and an edge whose period has ended is still a true record
 * about the past.
 *
 * It imports only leaves (the instant reader and the refusal class), because the shape table and the sync schema leaf read it.
 */
import { isoInstant, endsPastLastYear } from '../util/iso-instant.js';
import { RequestRefusal } from '../util/errors.js';

/** The two fields of an edge's period, in the order a refusal names them. */
export const EDGE_PERIOD_FIELDS = ['validFrom', 'validUntil'] as const;
export type EdgePeriodField = (typeof EDGE_PERIOD_FIELDS)[number];

/** How each field reads a date-only text: a start is its first instant, an end the first instant after it. */
const READING: Readonly<Record<EdgePeriodField, 'start' | 'after'>> = { validFrom: 'start', validUntil: 'after' };

/** The forms a bound may be written in, as every refusal and both tool schemas state them. */
export const PERIOD_FORMS_TEXT = 'an ISO 8601 instant: a year (2021), a month (2021-03), a day (2021-03-15) or a date-time with its offset '
  + '(2021-03-15T09:30:00+01:00), years 0000 to 9999';

/**
 * The refusal for an end written as a date in the last year (`"9999"`): it names the whole of that year, so it ends in year 10000, which has no
 * stored form. `what` is the argument as the caller wrote it (`` `validUntil` ``, `` `validBetween` end ``).
 */
function lastYearEndError(what: string, value: unknown): string {
  return `${what} (${String(value)}) names the whole of its period, so it ends after 9999, and no instant after 9999 can be stored: `
    + 'leave the end out for a period with no end, or end it at an instant (9999-12-31T23:59:59.999Z)';
}

/** The refusal for one bound that names no instant, or `null` when it is one of the forms. */
export function periodBoundError(field: EdgePeriodField, value: unknown): string | null {
  if (isoInstant(value, READING[field]) !== null) return null;
  if (READING[field] === 'after' && endsPastLastYear(value)) return lastYearEndError(`\`${field}\``, value);
  return `\`${field}\` must be ${PERIOD_FORMS_TEXT}`;
}

/** The texts a caller wrote for the two bounds, where a refusal can quote them (a bound the stored edge holds has none). */
export interface SentPeriod { validFrom?: unknown; validUntil?: unknown }

/** A date-only text (a year, a month, a day): the form whose reading as an end is not the instant it names. */
const DATE_ONLY = /^\d{4}(-\d{2}){0,2}$/;

/**
 * One bound as a refusal names it: the instant alone when the caller wrote none other (or it is the stored edge's), else the text they sent,
 * quoted, and what it was read as. An end written as a date is read as the first instant after it, so `validFrom: "2025", validUntil: "2024"`
 * would otherwise be refused as two equal instants to a caller who wrote two different years.
 */
function boundNamed(instant: string, sent: unknown, how = ''): string {
  return typeof sent === 'string' && sent !== instant ? `${JSON.stringify(sent)} (read as ${instant}${how})` : `(${instant})`;
}

/**
 * The refusal for a period of two stored-form bounds that holds for no instant, naming both, or `null`. An absent bound is open. `sent` is what the
 * caller wrote for each bound, quoted beside the instant it was read as, and says how a date-only end is read when the caller wrote one.
 */
export function periodOrderError(validFrom: string | undefined, validUntil: string | undefined, sent?: SentPeriod): string | null {
  if (validFrom === undefined || validUntil === undefined || validFrom < validUntil) return null;
  const endText = sent?.validUntil;
  const endRead = typeof endText === 'string' && DATE_ONLY.test(endText) ? '; a date-only end is read as the first instant after it' : '';
  return `\`validFrom\` ${boundNamed(validFrom, sent?.validFrom)} must be before \`validUntil\` ${boundNamed(validUntil, endText, endRead)}: `
    + 'a period holds from `validFrom` up to, not including, `validUntil`';
}

/**
 * Throws the {@link periodOrderError} as a request refusal: for a writer that merged a stated bound with a stored one. `sent` is the texts the
 * caller wrote, so the refusal quotes them.
 */
export function refusePeriodOutOfOrder(validFrom: string | undefined, validUntil: string | undefined, sent?: SentPeriod): void {
  const said = periodOrderError(validFrom, validUntil, sent);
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
  refusePeriodOutOfOrder(out['validFrom'] as string | undefined, out['validUntil'] as string | undefined, input);
  return out as T;
}

/** A period's two bounds, each in the stored form or absent. */
export interface EdgePeriod { validFrom?: string; validUntil?: string }

/**
 * The bounds `from` states, as written, with no key for one it does not (and none for one that is no text): the ONE reader of an edge's period off a
 * row, an input or a body, so no site spells the two spreads by hand. How a door's options hand the period to the planner input, and what the counts
 * and the guards read off a stored row.
 */
export function periodOf(from: { validFrom?: unknown; validUntil?: unknown } | Readonly<Record<string, unknown>> | undefined): EdgePeriod {
  const start = from?.['validFrom'];
  const end = from?.['validUntil'];
  return { ...(typeof start === 'string' ? { validFrom: start } : {}), ...(typeof end === 'string' ? { validUntil: end } : {}) };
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
  return patchOutcome(stored, stated, $set, $unset).kept;
}

/** What a PATCH leaves of a stored edge's period: the bounds it states and keeps, and the whole period it leaves (the one computation of both). */
function patchOutcome(
  stored: EdgePeriod, stated: { validFrom?: unknown; validUntil?: unknown }, $set: Record<string, unknown>, $unset: Record<string, unknown>,
): { kept: EdgePeriod; left: EdgePeriod } {
  const said = normalisedPeriod({ validFrom: stated.validFrom, validUntil: stated.validUntil }) as EdgePeriod;
  const left: EdgePeriod = {};
  const kept: EdgePeriod = {};
  for (const field of EDGE_PERIOD_FIELDS) {
    if (field in $unset) { delete $set[field]; continue; }
    const value = said[field] ?? stored[field];
    if (value !== undefined) left[field] = value;
    if (said[field] !== undefined) { $set[field] = said[field]; kept[field] = said[field]; }
  }
  refusePeriodOutOfOrder(left.validFrom, left.validUntil, stated);
  return { kept, left };
}

/** What a PATCH leaves of a stored edge's period ({@link patchedPeriod}). */
export interface PeriodLeft {
  /** The bounds the patch stated and kept, in the stored form: what the answer carries over the stored edge (`patchPeriod`'s answer). */
  kept: EdgePeriod;
  /** The period the edge is left with: each bound stated, else stored, a removed one absent. */
  left: EdgePeriod;
  /** The start changed or went (Q-879): it is part of the identity, so the edge moves onto another id, as on a new label. */
  startChanged: boolean;
  /** The period was opened or closed at its end (Q-879): the cardinality guards sit on an open-ended edge only, so they are restamped. */
  endOpenedOrClosed: boolean;
}

/**
 * {@link patchPeriod}, and what its answer means for the edge's identity and guards (Q-879): the one reading of "the period a patch leaves" for
 * the patch writer (`updateEdgeById`), so the id it moves onto and the guards it restamps are read from one place, never spelled there.
 */
export function patchedPeriod(
  stored: EdgePeriod, stated: { validFrom?: unknown; validUntil?: unknown }, $set: Record<string, unknown>, $unset: Record<string, unknown>,
): PeriodLeft {
  const { kept, left } = patchOutcome(stored, stated, $set, $unset);
  return {
    kept, left, startChanged: left.validFrom !== stored.validFrom,
    endOpenedOrClosed: isOpenEnded(left) !== isOpenEnded(stored),
  };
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
  return periodOrderError(isoInstant(body['validFrom'], 'start')!, isoInstant(body['validUntil'], 'after')!, body);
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

/**
 * Whether one edge's period holds `at`: {@link validityPredicate} in memory, for a reader that cuts rows it already holds (the batched recall
 * rows' share, `walk-reads.ts` `edgeTouchesFrontier`). The same comparisons on the same stored-form text, so the two cannot answer apart; the
 * moment test of Q-878 holds each to the other on one set of rows.
 */
export function holdsAt(edge: EdgePeriod, at: ValidityAt): boolean {
  if ('asOf' in at) {
    return (edge.validFrom === undefined || edge.validFrom <= at.asOf) && (edge.validUntil === undefined || edge.validUntil > at.asOf);
  }
  const [from, until] = at.between;
  return (edge.validFrom === undefined || edge.validFrom < until) && (edge.validUntil === undefined || edge.validUntil > from);
}

/**
 * Whether two periods share an instant (Q-879): `[a.validFrom, a.validUntil)` and `[b.validFrom, b.validUntil)`, an absent bound open. A period that
 * ends the instant another starts does not overlap it (half-open). The question a functional label asks of two edges at one subject: "at most one
 * at a time" counts only the other edges whose period overlaps (`functional-subject.ts`). In memory, by the comparisons {@link holdsAt} makes.
 */
export function periodsOverlap(a: EdgePeriod, b: EdgePeriod): boolean {
  return (a.validFrom === undefined || b.validUntil === undefined || a.validFrom < b.validUntil)
    && (b.validFrom === undefined || a.validUntil === undefined || b.validFrom < a.validUntil);
}

/** Whether a period has no end: the edge holds from its start on. A functional label's race guard sits only on such an edge (Q-879). */
export const isOpenEnded = (p: { validUntil?: unknown } | Readonly<Record<string, unknown>>): boolean => p['validUntil'] === undefined || p['validUntil'] === null;

/**
 * The start of a period as an edge's identity holds it (Q-879, `edgeIdFor`): the stored form of a start a caller wrote in any accepted form, the
 * value itself when it is no instant (the write is refused for it by the planner, which normalises first), `undefined` when none is stated.
 * For the reads made BEFORE the planner normalises (a batch's want), so the triplet read and the triplet asked key alike. Never throws.
 */
export function identityStart(validFrom: unknown): string | undefined {
  if (validFrom === undefined || validFrom === null) return undefined;
  return isoInstant(validFrom, READING.validFrom) ?? String(validFrom);
}

/** The end of a period as {@link identityStart} reads a start: no part of the identity, read for the functional count's overlap. Never throws. */
export function identityEnd(validUntil: unknown): string | undefined {
  if (validUntil === undefined || validUntil === null) return undefined;
  return isoInstant(validUntil, READING.validUntil) ?? String(validUntil);
}

/** A window is its two bounds, `[from, until]`: the length `validBetween` must have, on the schema and in the reader alike. */
const WINDOW_BOUNDS = 2;

/** What a read asked of the period: a moment or a window, or `null` for every period. */
export type ValidityAsk = { at: ValidityAt | null } | { error: string };

/**
 * The moment or window `args` names (`asOf`, `validBetween`), each refused naming its field (`prefix` before it, e.g. `traverse.`), or
 * `undefined` when it names neither. A window `[a, b]` reads `a` as a start and `b` as an end, as an edge's own bounds read: `["2024", "2025"]`
 * is the whole of 2024 and 2025.
 */
function namedMoment(args: Readonly<Record<string, unknown>>, prefix: string): ValidityAsk | undefined {
  const asOf = args['asOf'];
  const between = args['validBetween'];
  if (asOf !== undefined && between !== undefined) {
    return { error: `\`${prefix}asOf\` and \`${prefix}validBetween\` ask two different questions (one moment, or a window); send one of them` };
  }
  if (asOf !== undefined) {
    const t = isoInstant(asOf, 'start');
    return t === null ? { error: `\`${prefix}asOf\` must be ${PERIOD_FORMS_TEXT}` } : { at: { asOf: t } };
  }
  if (between === undefined) return undefined;
  const shape = `\`${prefix}validBetween\` must be a window of two instants [from, until], each ${PERIOD_FORMS_TEXT}`;
  if (!Array.isArray(between) || between.length !== WINDOW_BOUNDS) return { error: shape };
  const from = isoInstant(between[0], 'start');
  const until = isoInstant(between[1], 'after');
  if (from !== null && until === null && endsPastLastYear(between[1])) return { error: lastYearEndError(`\`${prefix}validBetween\` end`, between[1]) };
  if (from === null || until === null) return { error: shape };
  if (from >= until) {
    // Quote what the caller sent: an end written as a date is read as the first instant after it, so `["2025", "2024"]` would otherwise be
    // refused as two equal instants for a caller who wrote two different years. Each text is a valid instant here, so it is short and plain.
    return {
      error: `\`${prefix}validBetween\` holds no instant: its start ${JSON.stringify(between[0])} (read as ${from}) must be before its end `
        + `${JSON.stringify(between[1])} (read as ${until}; a date-only end is read as the first instant after it); the window is [from, until)`,
    };
  }
  return { at: { between: [from, until] } };
}

/** The moment a walk reads at when its caller names none: now (owner decision D-85), so an ended relationship is not answered as current. */
export function walkDefaultMoment(): ValidityAt {
  return { asOf: new Date().toISOString() };
}

/**
 * The moment or window a read resolved to, as the argument that asks it again (`asOf`, or `validBetween` in the stored form), or no key when it
 * read no moment (every period, or no walk). A walk that names no moment reads as of now, so the answer says which instant that was: without it
 * a second page of the same walk (`skip`) is a new call at a later now, and a node can be skipped or repeated with nothing to say so. Send the
 * answer's `asOf` back and the same edges hold.
 */
export function momentRead(at: ValidityAt | null | undefined): { asOf: string } | { validBetween: [string, string] } | Record<string, never> {
  if (at === null || at === undefined) return {};
  return 'asOf' in at ? { asOf: at.asOf } : { validBetween: [at.between[0], at.between[1]] };
}

/**
 * The period a WALK reads (`graph_traverse`, recall's `traverse`): the moment or window it names, every period under `validity: 'any'`, and
 * otherwise now ({@link walkDefaultMoment}, D-85), read once here so every member space and every hop of one call reads one instant.
 * `validity: 'any'` beside a moment is refused naming both.
 */
export function walkValidity(args: Readonly<Record<string, unknown>>, prefix = ''): ValidityAsk {
  const validity = args['validity'];
  if (validity !== undefined && validity !== 'any') return { error: `\`${prefix}validity\` must be 'any' (every period), or left out` };
  const named = namedMoment(args, prefix);
  if (validity === 'any') {
    if (named === undefined) return { at: null };
    return { error: `\`${prefix}validity: 'any'\` reads every period, so it takes no \`${prefix}asOf\` or \`${prefix}validBetween\`; send one or the other` };
  }
  return named ?? { at: walkDefaultMoment() };
}

/**
 * The period `filter` reads on `collection`: only what it names (it is the literal read, so no moment means every edge, D-85), and only on
 * `edges`; a moment on any other collection is refused naming the field and the collection, never ignored, since only an edge has a period.
 */
export function literalValidity(args: Readonly<Record<string, unknown>>, collection: string): ValidityAsk {
  const sent = ['asOf', 'validBetween'].filter(k => args[k] !== undefined);
  if (sent.length > 0 && collection !== 'edges') {
    return { error: `\`${sent.join('` and `')}\` applies to edges only, not '${collection}'. Only an edge holds for a period (validFrom, validUntil).` };
  }
  return namedMoment(args, '') ?? { at: null };
}

const ASK_FORMS = 'A year (2021), a month (2021-03), a day (2021-03-15) or a date-time with its offset';

/** The two moment arguments as `filter` publishes them. */
export const LITERAL_VALIDITY_SCHEMAS = Object.freeze({
  asOf: {
    type: 'string',
    description: `EDGES ONLY. Only the edges whose period (validFrom, validUntil) holds at this instant: started by it and not yet ended. ${ASK_FORMS}; `
      + 'a date names its first instant. An edge with no period always holds. Omit it and every edge is answered, whatever its period: '
      + 'this is the literal read. Refused on any other collection, and beside `validBetween`.',
  },
  validBetween: {
    type: 'array', minItems: WINDOW_BOUNDS, maxItems: WINDOW_BOUNDS, items: { type: 'string' },
    description: 'EDGES ONLY. Only the edges whose period overlaps the window [from, until): two instants, each in the forms `asOf` takes; '
      + 'the end reads as an edge\'s own end does, so `["2024", "2025"]` is the whole of 2024 and 2025. Refused on any other collection, '
      + 'when the window holds no instant (the end read as the first instant after it), and beside `asOf`.',
  },
});

/** The three walk arguments as `graph_traverse` and recall's `traverse` publish them: the moment arguments, read as of now when both are left out. */
export const WALK_VALIDITY_SCHEMAS = Object.freeze({
  asOf: {
    type: 'string',
    description: `Walk only the edges whose period (validFrom, validUntil) holds at this instant. ${ASK_FORMS}; a date names its first `
      + 'instant. An edge with no period always holds. LEFT OUT, THE WALK READS AS OF NOW: a relationship that has ended (or not begun) is not '
      + 'followed, so a past employer is not answered as a current one. Send `validity: "any"` to follow every period.',
  },
  validBetween: {
    type: 'array', minItems: WINDOW_BOUNDS, maxItems: WINDOW_BOUNDS, items: { type: 'string' },
    description: 'Walk only the edges whose period overlaps the window [from, until): two instants in the forms `asOf` takes; the end reads as '
      + 'an edge\'s own end does, so `["2024", "2025"]` is the whole of 2024 and 2025. Refused beside `asOf`, or when the window holds no instant (the end read as the first instant after it).',
  },
  validity: {
    type: 'string', enum: ['any'],
    description: '`any`: follow every edge whatever its period, ended and future ones included. Refused beside `asOf` or `validBetween`.',
  },
});

/** The two fields as a tool publishes them: one description per field, so `save_edge`, `update_edge`, inline edges and `save_bulk` say the same. */
export const EDGE_PERIOD_SCHEMAS = Object.freeze({
  validFrom: {
    type: 'string',
    description: 'When this relationship starts to hold, inclusive. ' + PERIOD_FORMS_TEXT.charAt(0).toUpperCase() + PERIOD_FORMS_TEXT.slice(1)
      + '. Stored as one UTC instant (`2021-03` is `2021-03-01T00:00:00.000Z`); the precision you sent is not kept. Absent: it has held '
      + 'for as long as anyone knows. Part of the edge\'s identity when set: another start is another edge, and `update_edge` changing it gives the edge a new id. '
      + 'Not the record\'s retention (`ttlDays`): a relationship that ended is still a true record of the past.',
  },
  validUntil: {
    type: 'string',
    description: 'When this relationship stops holding, EXCLUSIVE: the period is `[validFrom, validUntil)`. Same forms as `validFrom`; a date '
      + 'without a time names the whole of that period, so `"2023"` holds through 2023 and is stored as `2024-01-01T00:00:00.000Z`. Absent: it '
      + 'still holds. Must be after `validFrom`, or the write is refused naming both.',
  },
});
