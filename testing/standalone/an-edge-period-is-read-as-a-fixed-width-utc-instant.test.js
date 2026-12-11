/**
 * An edge's period (`validFrom`, `validUntil`) is read from the ISO 8601 forms a caller writes and stored as one fixed-width UTC instant, so text
 * order is time order; a bound that is no instant, and a period that ends before it starts, are refused naming the fields (Q-877, bundle-325 A1).
 *
 * ## The rules this file states, each on the module that keeps it
 *
 * - `util/iso-instant.ts` (`isoInstant`): a year, a month, a day, or a date-time with its offset, years 0000 to 9999, read to
 *   `YYYY-MM-DDTHH:mm:ss.sssZ`. A date-only text read as a START is its first instant; read as an END it is the first instant AFTER it, so a period
 *   is half-open and `validUntil: "2023"` holds through the whole of 2023 (`2024-01-01T00:00:00.000Z`). A date-time is exact either way. A date-time
 *   with no offset names no instant (it is local time somewhere), and is refused like any text that is not one of the forms.
 * - `brain/edge-validity.ts`: the bound's refusal names its field; `validFrom >= validUntil` is refused naming both; `normalisedPeriod` is what every
 *   planner input goes through; `validityPredicate` is the one database predicate (its truth table is asserted here through the test matcher).
 * - `brain/write-shape.ts` (`shapeError`): the shape table every door reads refuses both.
 * - `sync/incoming-schemas.ts` (`IncomingEdgeDoc`): an arriving edge's bounds must be the canonical form, and in order; a peer that sent `"2021"`
 *   is refused, never normalised (normalising on arrival would make the receiver's hash disagree with the sender's).
 * - `brain/merkle.ts` (`docLeaf`): the two fields are hashed, so a changed bound changes the leaf.
 *
 * Run: node --test testing/standalone/an-edge-period-is-read-as-a-fixed-width-utc-instant.test.js
 * (build the server first: npm run build:server)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { matchesFilter } from '../_shared/filter-matcher.mjs';

const { isoInstant } = await import('../../server/dist/util/iso-instant.js');
const { normalisedPeriod, periodOrderError, periodBoundError, validityPredicate, walkValidity, patchPeriod } = await import('../../server/dist/brain/edge-validity.js');
const { foldRemovals } = await import('../../server/dist/brain/write-plan/plan-steps.js');
const { shapeError } = await import('../../server/dist/brain/write-shape.js');
const { INCOMING_SCHEMA_OF } = await import('../../server/dist/sync/incoming-schemas.js');
const { docLeaf } = await import('../../server/dist/brain/merkle.js');
const { RequestRefusal } = await import('../../server/dist/util/errors.js');

/** Each accepted form: the text, its instant read as a start, and read as an end. */
const ACCEPTED = [
  ['2021', '2021-01-01T00:00:00.000Z', '2022-01-01T00:00:00.000Z'],
  ['2021-03', '2021-03-01T00:00:00.000Z', '2021-04-01T00:00:00.000Z'],
  ['2021-12', '2021-12-01T00:00:00.000Z', '2022-01-01T00:00:00.000Z'],
  ['2021-03-15', '2021-03-15T00:00:00.000Z', '2021-03-16T00:00:00.000Z'],
  ['2020-02-29', '2020-02-29T00:00:00.000Z', '2020-03-01T00:00:00.000Z'],
  ['2021-12-31', '2021-12-31T00:00:00.000Z', '2022-01-01T00:00:00.000Z'],
  ['2021-03-15T09:30:00+01:00', '2021-03-15T08:30:00.000Z', '2021-03-15T08:30:00.000Z'],
  ['2021-03-15T09:30+01:00', '2021-03-15T08:30:00.000Z', '2021-03-15T08:30:00.000Z'],
  ['2021-03-15T00:10:00-05:30', '2021-03-15T05:40:00.000Z', '2021-03-15T05:40:00.000Z'],
  ['2021-01-01T00:30:00+01:00', '2020-12-31T23:30:00.000Z', '2020-12-31T23:30:00.000Z'],
  ['2021-03-15T09:30:00.5Z', '2021-03-15T09:30:00.500Z', '2021-03-15T09:30:00.500Z'],
  ['2021-03-15T09:30:00.123456Z', '2021-03-15T09:30:00.123Z', '2021-03-15T09:30:00.123Z'],
  ['2021-03-15T09:30:00.000Z', '2021-03-15T09:30:00.000Z', '2021-03-15T09:30:00.000Z'],
  ['0000', '0000-01-01T00:00:00.000Z', '0001-01-01T00:00:00.000Z'],
  ['0999-06', '0999-06-01T00:00:00.000Z', '0999-07-01T00:00:00.000Z'],
  ['9999-12-30', '9999-12-30T00:00:00.000Z', '9999-12-31T00:00:00.000Z'],
];

/** Texts that name no instant, each with why. */
const REFUSED = [
  ['yesterday', 'not a date'],
  ['21', 'a two-digit year'],
  ['20210', 'a five-digit year'],
  ['2021-13', 'no month 13'],
  ['2021-00', 'no month 0'],
  ['2021-02-29', '2021 is no leap year'],
  ['2021-04-31', 'April has 30 days'],
  ['2021-03-15T09:30:00', 'a date-time with no offset is local time somewhere'],
  ['2021-03-15T24:00:00Z', 'no hour 24'],
  ['2021-03-15T09:60:00Z', 'no minute 60'],
  ['2021-03-15T09:30:60Z', 'no second 60'],
  ['2021-03-15T09:30:00+25:00', 'no offset past 23:59'],
  ['2021-03-15 09:30:00Z', 'a space where the T goes'],
  [' 2021', 'surrounding space'],
  ['', 'empty'],
  [2021, 'a number, not text'],
  [null, 'null'],
];

describe('isoInstant reads the ISO 8601 forms to one fixed-width UTC instant (Q-877)', () => {
  for (const [text, start, after] of ACCEPTED) {
    it(`${JSON.stringify(text)} is ${start} as a start and ${after} as an end`, () => {
      assert.equal(isoInstant(text, 'start'), start);
      assert.equal(isoInstant(text, 'after'), after);
    });
  }

  for (const [text, why] of REFUSED) {
    it(`${JSON.stringify(text)} names no instant (${why})`, () => {
      assert.equal(isoInstant(text, 'start'), null);
      assert.equal(isoInstant(text, 'after'), null);
    });
  }

  it('an end past year 9999 names no instant the stored form can hold', () => {
    assert.equal(isoInstant('9999', 'start'), '9999-01-01T00:00:00.000Z');
    assert.equal(isoInstant('9999', 'after'), null, '"9999" read as an end is the first instant of year 10000');
    assert.equal(isoInstant('0000-01-01T00:30:00+01:00', 'start'), null, 'an offset that moves the instant before year 0000');
  });

  it('every stored instant reads back as itself, so normalising twice changes nothing', () => {
    for (const [, start, after] of ACCEPTED) {
      for (const v of [start, after]) {
        assert.equal(isoInstant(v, 'start'), v);
        assert.equal(isoInstant(v, 'after'), v);
      }
    }
  });
});

describe('an edge period is normalised and refused by edge-validity.ts (Q-877)', () => {
  it('validUntil "2023" holds through 2023: it is stored as the first instant of 2024', () => {
    assert.deepEqual(normalisedPeriod({ validFrom: '2020', validUntil: '2023', label: 'works_at' }),
      { validFrom: '2020-01-01T00:00:00.000Z', validUntil: '2024-01-01T00:00:00.000Z', label: 'works_at' });
  });

  it('a period with one bound, or none, is open on the other side and keeps no key for it', () => {
    assert.deepEqual(normalisedPeriod({ validFrom: '2021-03' }), { validFrom: '2021-03-01T00:00:00.000Z' });
    assert.deepEqual(normalisedPeriod({ validUntil: '2021-03-15T09:30:00+01:00' }), { validUntil: '2021-03-15T08:30:00.000Z' });
    assert.deepEqual(normalisedPeriod({ label: 'x' }), { label: 'x' });
  });

  it('a bound that is no instant is refused naming its field, as a request refusal', () => {
    for (const field of ['validFrom', 'validUntil']) {
      assert.throws(() => normalisedPeriod({ [field]: 'yesterday' }),
        (err) => err instanceof RequestRefusal && err.message.includes(`\`${field}\``) && /ISO 8601/.test(err.message));
      const said = periodBoundError(field, '2021-02-29');
      assert.ok(said?.includes(`\`${field}\``), `periodBoundError does not name ${field}: ${said}`);
      assert.equal(periodBoundError(field, '2021'), null);
    }
  });

  it('validFrom at or after validUntil is refused naming both, after both are normalised', () => {
    // '2023-06-02' to '2023-06-01': the end read as an end is 2023-06-02, the start, so the period is empty (a date-only end is the day AFTER it).
    for (const [from, until] of [['2024', '2023'], ['2023-06-02', '2023-06-01'], ['2023-06-01T00:00:00Z', '2023-06-01T02:00:00+02:00']]) {
      assert.throws(() => normalisedPeriod({ validFrom: from, validUntil: until }),
        (err) => err instanceof RequestRefusal && err.message.includes('`validFrom`') && err.message.includes('`validUntil`'),
        `${from} .. ${until} was not refused naming both`);
    }
    // "2023" to "2023" is the whole of 2023: [2023-01-01, 2024-01-01); "2023-06" to "2023-06-01" is the first of June.
    assert.deepEqual(normalisedPeriod({ validFrom: '2023-06', validUntil: '2023-06-01' }),
      { validFrom: '2023-06-01T00:00:00.000Z', validUntil: '2023-06-02T00:00:00.000Z' });
    assert.deepEqual(normalisedPeriod({ validFrom: '2023', validUntil: '2023' }),
      { validFrom: '2023-01-01T00:00:00.000Z', validUntil: '2024-01-01T00:00:00.000Z' });
    assert.equal(periodOrderError('2023-01-01T00:00:00.000Z', undefined), null);
    assert.match(periodOrderError('2023-01-01T00:00:00.000Z', '2023-01-01T00:00:00.000Z'), /`validFrom`.*`validUntil`/s);
  });
});

describe('an end in the last year is refused in words that are true (Q-877)', () => {
  // A date-only end names the whole of its year, month or day and is stored as the first instant AFTER it: for 9999 that is year 10000, which the
  // stored form cannot hold. The refusal used to say years 0000 to 9999 are accepted, to a caller who had sent one of them.
  const LAST_YEAR_ENDS = ['9999', '9999-12', '9999-12-31'];

  for (const text of LAST_YEAR_ENDS) {
    it(`validUntil ${JSON.stringify(text)} is refused naming the field and the reason, not as a year out of range`, () => {
      const said = periodBoundError('validUntil', text);
      assert.ok(said !== null, `${text} as an end was accepted`);
      assert.ok(said.includes('`validUntil`') && said.includes(text), said);
      assert.doesNotMatch(said, /0000 to 9999/, `the refusal tells a caller who sent ${text} that years to 9999 are accepted: ${said}`);
      assert.match(said, /after 9999|past 9999|after the year 9999/, `the refusal does not say why: ${said}`);
      assert.throws(() => normalisedPeriod({ validUntil: text }), (err) => err instanceof RequestRefusal && err.message === said);
      assert.match(shapeError('edge', { validUntil: text }), /after 9999|past 9999|after the year 9999/);
    });

    it(`validFrom ${JSON.stringify(text)} is accepted, and an end in that year as a date-time is too`, () => {
      assert.equal(periodBoundError('validFrom', text), null);
    });
  }

  it('a window ending in the last year is refused with the same reason, and an instant in it is not', () => {
    const said = walkValidity({ validBetween: ['2024', '9999'] });
    assert.ok('error' in said && !/0000 to 9999/.test(said.error), JSON.stringify(said));
    assert.match(said.error, /after 9999|past 9999|after the year 9999/);
    assert.equal(periodBoundError('validUntil', '9999-12-31T23:59:59.999Z'), null);
    assert.deepEqual(walkValidity({ validBetween: ['2024', '9999-12-31T23:59:59.999Z'] }),
      { at: { between: ['2024-01-01T00:00:00.000Z', '9999-12-31T23:59:59.999Z'] } });
  });

  it('a bound that is no instant at all still says which years are accepted', () => {
    assert.match(periodBoundError('validUntil', 'soon'), /years 0000 to 9999/);
    assert.match(periodBoundError('validFrom', '10000'), /years 0000 to 9999/);
  });
});

describe('a window that holds no instant is refused with the texts the caller sent and how its end is read (Q-878)', () => {
  // ["2025", "2024"]: the end "2024" is read as the first instant after it, 2025-01-01, the same as the start, so the window holds nothing. The
  // refusal used to print the two equal instants only, to a caller who wrote two different years.
  for (const prefix of ['', 'traverse.']) {
    it(`["2025", "2024"] says what was sent and that a date-only end is read as the first instant after it (prefix ${JSON.stringify(prefix)})`, () => {
      const said = walkValidity({ validBetween: ['2025', '2024'] }, prefix);
      assert.ok('error' in said, JSON.stringify(said));
      assert.ok(said.error.includes('"2025"') && said.error.includes('"2024"'), `the refusal does not quote the texts sent: ${said.error}`);
      assert.match(said.error, /first instant after/, `the refusal does not say how the end is read: ${said.error}`);
      assert.ok(said.error.includes(`\`${prefix}validBetween\``), said.error);
    });
  }

  it('a window of one whole year is not refused, and a window that ends where it starts is', () => {
    assert.deepEqual(walkValidity({ validBetween: ['2024', '2024'] }),
      { at: { between: ['2024-01-01T00:00:00.000Z', '2025-01-01T00:00:00.000Z'] } });
    const said = walkValidity({ validBetween: ['2025-01-01T00:00:00Z', '2024-12-31'] });
    assert.ok('error' in said && said.error.includes('"2025-01-01T00:00:00Z"') && said.error.includes('"2024-12-31"'), JSON.stringify(said));
  });
});

describe('a bound sent and removed in one request follows the rule every field follows (Q-877)', () => {
  // The repository's rule (04f, "Naming the same field in both halves is allowed, and the deletion wins"; testing/integration/delete-fields-write-path):
  // deleteFields is applied after the merge, so `{ tags: ['a'], deleteFields: ['tags'] }` stores no tags and the request is not refused. A period bound
  // is a listed deletable field of an edge, so `{ validFrom: '2021', deleteFields: ['validFrom'] }` stores no validFrom, on the PATCH writer and on the
  // planners alike. A bound sent that is no instant is still refused first: a removal does not excuse a bad value.
  const STORED = { validFrom: '2020-01-01T00:00:00.000Z', validUntil: '2023-01-01T00:00:00.000Z' };

  it('PATCH (patchPeriod): the removed bound is unset, never set, and the other bound is judged without it', () => {
    const $set = { validFrom: '2021-01-01T00:00:00.000Z' };
    const kept = patchPeriod(STORED, { validFrom: '2021' }, $set, { validFrom: '' });
    assert.deepEqual($set, {}, 'the removed bound was left in $set');
    assert.deepEqual(kept, {}, 'the removed bound was carried over the stored edge in the answer');
    // The stored start is removed too, so an end before the stored start no longer inverts anything.
    const $set2 = { validUntil: '2020-01-01T00:00:00.000Z' };
    assert.doesNotThrow(() => patchPeriod(STORED, { validUntil: '2019' }, $set2, { validFrom: '' }));
    assert.deepEqual($set2, { validUntil: '2020-01-01T00:00:00.000Z' }, 'an end of 2019 is the first instant of 2020');
    assert.throws(() => patchPeriod(STORED, { validUntil: '2019' }, { validUntil: '2020-01-01T00:00:00.000Z' }, {}), RequestRefusal,
      'the same end WITHOUT the removal inverts the stored period and is refused');
    assert.throws(() => patchPeriod(STORED, { validFrom: 'soon' }, { validFrom: 'soon' }, { validFrom: '' }),
      (err) => err instanceof RequestRefusal && err.message.includes('`validFrom`'));
  });

  it('a converge (foldRemovals): the stated bound is taken out, the field is unset, and the edge is left without it', () => {
    for (const field of ['validFrom', 'validUntil']) {
      const stated = { [field]: field === 'validFrom' ? '2021-01-01T00:00:00.000Z' : '2022-01-01T00:00:00.000Z' };
      const folded = foldRemovals('edge', STORED, stated, { deleteFields: [field] }, undefined);
      assert.equal(field in folded.data, false, `${field} is still written by the converge`);
      assert.deepEqual(folded.unset[field], '', `${field} is not unset`);
      assert.equal(field in folded.left, false, `${field} is still in what the edge is left with`);
    }
  });
});

describe('the shape table every door reads refuses a bad bound and an inverted period (Q-877)', () => {
  it('refuses an unparseable bound naming it, and an inverted period naming both', () => {
    assert.match(shapeError('edge', { validFrom: 'nope' }), /`validFrom`/);
    assert.match(shapeError('edge', { validUntil: 42 }), /`validUntil`/);
    const inverted = shapeError('edge', { validFrom: '2024', validUntil: '2023' });
    assert.ok(inverted?.includes('`validFrom`') && inverted.includes('`validUntil`'), `inverted period answered ${inverted}`);
    assert.equal(shapeError('edge', { validFrom: '2021', validUntil: '2021-03-15T09:30:00+01:00' }), null);
  });
});

describe('a validity predicate selects the edges that hold at a moment or in a window (Q-877, for Q-878)', () => {
  const ada = { label: 'works_at', validFrom: '2020-01-01T00:00:00.000Z', validUntil: '2023-01-01T00:00:00.000Z' };
  const openStart = { label: 'knows', validUntil: '2023-01-01T00:00:00.000Z' };
  const openEnd = { label: 'lives_in', validFrom: '2022-01-01T00:00:00.000Z' };
  const always = { label: 'is_a' };
  const at = (t) => validityPredicate({ asOf: t });
  const held = (pred) => [ada, openStart, openEnd, always].filter(d => matchesFilter(d, pred)).map(d => d.label);

  it('as of a moment: from its start, inclusive, up to its end, exclusive; an absent bound is open', () => {
    assert.deepEqual(held(at('2021-06-01T00:00:00.000Z')), ['works_at', 'knows', 'is_a']);
    assert.deepEqual(held(at('2020-01-01T00:00:00.000Z')), ['works_at', 'knows', 'is_a'], 'the start is inside the period');
    assert.deepEqual(held(at('2023-01-01T00:00:00.000Z')), ['lives_in', 'is_a'], 'the end is outside the period');
    assert.deepEqual(held(at('2019-01-01T00:00:00.000Z')), ['knows', 'is_a']);
  });

  it('in a window [a, b): every period that overlaps it', () => {
    assert.deepEqual(held(validityPredicate({ between: ['2023-01-01T00:00:00.000Z', '2024-01-01T00:00:00.000Z'] })), ['lives_in', 'is_a']);
    assert.deepEqual(held(validityPredicate({ between: ['2022-06-01T00:00:00.000Z', '2022-07-01T00:00:00.000Z'] })), ['works_at', 'knows', 'lives_in', 'is_a']);
    assert.deepEqual(held(validityPredicate({ between: ['2018-01-01T00:00:00.000Z', '2020-01-01T00:00:00.000Z'] })), ['knows', 'is_a'],
      'a window ending where a period starts does not overlap it');
  });
});

describe('an arriving edge carries its period in the canonical form, and the period is hashed (Q-877)', () => {
  const schema = INCOMING_SCHEMA_OF.edges.schema;
  const AUTHOR = { instanceId: 'peer', instanceLabel: 'Peer' };
  const edge = (extra = {}) => ({ _id: 'e1', spaceId: 's', from: 'a', to: 'b', label: 'works_at', tags: [], author: AUTHOR,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', seq: 3, ...extra });

  it('a canonical period is kept on arrival, both fields', () => {
    const parsed = schema.safeParse(edge({ validFrom: '2020-01-01T00:00:00.000Z', validUntil: '2024-01-01T00:00:00.000Z' }));
    assert.ok(parsed.success, JSON.stringify(parsed.error?.issues));
    assert.equal(parsed.data.validFrom, '2020-01-01T00:00:00.000Z');
    assert.equal(parsed.data.validUntil, '2024-01-01T00:00:00.000Z');
  });

  it('a non-canonical bound is refused with an issue at its field, never normalised', () => {
    for (const field of ['validFrom', 'validUntil']) {
      for (const bad of ['2021', '2021-03-15T09:30:00+01:00', '2021-03-15T09:30:00Z', 2021]) {
        const parsed = schema.safeParse(edge({ [field]: bad }));
        assert.equal(parsed.success, false, `${field}: ${JSON.stringify(bad)} was accepted`);
        assert.ok(parsed.error.issues.some(i => i.path[0] === field), `${field}: the refusal names ${JSON.stringify(parsed.error.issues.map(i => i.path))}`);
      }
    }
  });

  it('a bound in the fixed-width form that is no calendar instant is refused with an issue at its field', () => {
    // The width pattern alone let a peer store 2021-02-30, which the writers' own reader refuses and a comparison would sort into March.
    for (const field of ['validFrom', 'validUntil']) {
      for (const bad of ['2021-02-30T00:00:00.000Z', '2021-04-31T00:00:00.000Z', '2021-13-01T00:00:00.000Z', '2021-00-10T00:00:00.000Z',
        '2021-03-15T24:00:00.000Z', '2021-03-15T09:60:00.000Z', '2021-03-15T09:30:60.000Z', '2021-02-29T00:00:00.000Z']) {
        const parsed = schema.safeParse(edge({ [field]: bad }));
        assert.equal(parsed.success, false, `${field}: ${bad} was accepted`);
        assert.ok(parsed.error.issues.some(i => i.path[0] === field), `${field}: ${bad} is refused at ${JSON.stringify(parsed.error.issues.map(i => i.path))}`);
      }
      for (const good of ['2020-02-29T00:00:00.000Z', '2021-12-31T23:59:59.999Z', '0000-01-01T00:00:00.000Z', '9999-12-31T23:59:59.999Z']) {
        const parsed = schema.safeParse(edge({ [field]: good }));
        assert.ok(parsed.success, `${field}: ${good} was refused: ${JSON.stringify(parsed.error?.issues)}`);
      }
    }
  });

  it('an inverted canonical period is refused on arrival naming both fields', () => {
    const parsed = schema.safeParse(edge({ validFrom: '2024-01-01T00:00:00.000Z', validUntil: '2023-01-01T00:00:00.000Z' }));
    assert.equal(parsed.success, false);
    const said = parsed.error.issues.map(i => i.message).join(' ');
    assert.ok(said.includes('validFrom') && said.includes('validUntil'), said);
  });

  it('either bound changes the edge\'s Merkle leaf', () => {
    const plain = docLeaf('edges', edge());
    const from = docLeaf('edges', edge({ validFrom: '2020-01-01T00:00:00.000Z' }));
    const until = docLeaf('edges', edge({ validUntil: '2020-01-01T00:00:00.000Z' }));
    const otherFrom = docLeaf('edges', edge({ validFrom: '2020-01-01T00:00:00.001Z' }));
    assert.equal(new Set([plain, from, until, otherFrom]).size, 4, 'a bound is not part of what the leaf hashes');
  });
});
