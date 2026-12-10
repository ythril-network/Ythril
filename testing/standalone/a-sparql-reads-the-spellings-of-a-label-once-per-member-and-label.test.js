/**
 * The SPARQL query door's entailing source asks `spellingsOf` once per member and label, never once per statement it reads (bundle-277, Q-1099;
 * amendment 5; fix round Q10).
 *
 * ## What it prevents
 *
 * `server/src/rdf/entailing-quad-source.ts` maps every stored edge row of a label with other spellings to each spelling it entails (`entailedBy`).
 * `spellingsOf` (`server/src/brain/write-plan/edge-declared-form.ts`) builds triplets and keys, so a call per row makes a read of a hundred
 * thousand edges a hundred thousand rewrites of the same answer. The member's reading keeps what a row under a label states (`statedByLabel`) and
 * the rows that state it (`rowsStatingLabel`) per label with the two ends as placeholders, and a row only puts its own ends in.
 *
 * ## What it checks
 *
 * One member with `owns` (inverse name `ownedBy`), and a source that holds many rows of each of the two labels. `spellingsOf` asks the label
 * readings for the inverse name of the declared label, once per call, so the calls of `inverseNameOf` on the member's own readings (the object
 * the memo of the readings gives for the member's edge types and the member's meta as its owner, as the source asks it) count the calls of
 * `spellingsOf`. A read of every row with the predicate unbound, and repeated reads of each label by name, ask it at most once per label of the
 * member plus the one the member's table of entailed labels asks, whatever the number of rows or reads.
 *
 * ## Seen red
 *
 * Expected with the per-label memo undone (`byLabel` in `entailing-quad-source.ts` making its answer on each ask): one call per row, many
 * times the bound. Since 87080f2ef the source reads its member's readings with the member's meta as owner, and this case spies on that object.
 *
 * Run: node --test testing/standalone/a-sparql-reads-the-spellings-of-a-label-once-per-member-and-label.test.js   (after the schema and server builds)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { DataFactory } from 'n3';
import { tempInstanceDir, removeInstanceDir } from './_vote-round-instance.mjs';

const dir = tempInstanceDir('ythril-spellings-memo-');
const BASE = 'https://rdf.example.org/ld/spellings/';
const ROWS_PER_LABEL = 200;
/** The labels of the member that state a relationship: each is asked once, and the table of entailed labels asks the declared one once more. */
const MOST_ASKS = 2 + 1;
const META = Object.freeze({
  suppressEmbeddings: true, validationMode: 'warn',
  rdf: { enabled: true, base: BASE, vocab: `${BASE}vocab/`, baseEpoch: 0 },
  typeSchemas: { edge: { owns: { inverseOf: 'ownedBy' } } },
});
const { namedNode, quad } = DataFactory;

describe('the entailing source asks spellingsOf once per member and label', () => {
  let entailingQuadSource;
  const calls = { inverseNameOf: 0 };
  before(async () => {
    ({ entailingQuadSource } = await import('../../server/dist/rdf/entailing-quad-source.js'));
    const { labelReadingsOfEdgeTypes } = await import('../../server/dist/spaces/schema-closure-memo.js');
    // The member's readings are the memo's answer for its edge-type map owned by its meta: the very object the member's reading is built on, so a count on it counts the asks.
    const readings = labelReadingsOfEdgeTypes(META.typeSchemas.edge, META);
    const original = readings.inverseNameOf;
    readings.inverseNameOf = (stored) => { calls.inverseNameOf++; return original(stored); };
  });
  after(() => { removeInstanceDir(dir); });

  /** The stored rows: `owns` rows and `ownedBy` rows between records of the member. */
  const rows = () => {
    const entity = (id) => namedNode(`${BASE}entity/${id}`);
    const out = [];
    for (let i = 0; i < ROWS_PER_LABEL; i++) {
      out.push(quad(entity(`a${i}`), namedNode(`${BASE}vocab/edge/owns`), entity(`b${i}`), namedNode(BASE)));
      out.push(quad(entity(`c${i}`), namedNode(`${BASE}vocab/edge/ownedBy`), entity(`d${i}`), namedNode(BASE)));
    }
    return out;
  };

  /** An inner source that holds `stored` and answers every match with all of them (the wrapper's own filter keeps what a pattern asks). */
  const innerOf = (stored) => ({
    members: () => [{ space: 'spellings', meta: META, fingerprint: 'fp', files: false }],
    match: () => Readable.from(stored, { objectMode: true }),
    countQuads: async () => stored.length,
    leftOut: () => [], filesWithheld: () => [], recordsRead: () => 0, failure: () => null, defect: () => null,
    readRecords: () => [], lostRace: () => null, readPaths: () => [], indexRowsRead: () => 0, indexesSwapped: async () => [],
  });

  const drain = async (stream) => { let n = 0; for await (const _ of stream) n++; return n; };

  it('reads many rows of two labels with a bounded number of spellingsOf calls, whatever the number of rows', async () => {
    const stored = rows();
    const source = entailingQuadSource(innerOf(stored));
    calls.inverseNameOf = 0;
    const answered = await drain(source.match(undefined, undefined, undefined, undefined));
    assert.ok(answered >= stored.length, `the read answered ${answered} statements of ${stored.length} stored rows`);
    assert.ok(calls.inverseNameOf >= 1, 'no call of spellingsOf was counted: the case no longer sees the asks');
    assert.ok(calls.inverseNameOf <= MOST_ASKS, `spellingsOf was asked ${calls.inverseNameOf} times over ${stored.length} rows of two labels, where one ask per label (${MOST_ASKS} at most) is the rule`);
  });

  it('reads each label by name with the same bound, over repeated reads of the same member', async () => {
    const stored = rows();
    const source = entailingQuadSource(innerOf(stored));
    calls.inverseNameOf = 0;
    for (const label of ['owns', 'ownedBy']) {
      for (let again = 0; again < 5; again++) {
        await drain(source.match(undefined, namedNode(`${BASE}vocab/edge/${label}`), undefined, undefined));
      }
    }
    assert.ok(calls.inverseNameOf <= MOST_ASKS, `spellingsOf was asked ${calls.inverseNameOf} times over ten reads of ${stored.length} rows each, where one ask per label (${MOST_ASKS} at most) is the rule`);
  });
});
