/**
 * What an edge label reads as (an inverse name, a symmetric or transitive label) is computed once per schema version, whoever asks (Q-765,
 * D-75 cost rule; bundle-274 pre-ship findings B1 and R6, C3).
 *
 * ## What it prevents
 *
 * The owner's cost rule: the closure is computed once per schema version and cached. `validateEdge` rebuilt the readings on every call whose
 * label is not a key of the schema (every row stored under an inverse name, every edge of a bulk or a stored-data report), with another
 * reserved set than the memo's: work per edge that grows with the schema, and two answers for one label. One memoised entry point
 * (`schema-closure-memo.ts`) is asked by `validateEdge`, the stored-edge report and the schema summary alike.
 *
 * ## What holds
 *
 * - Judging one hundred edges whose label is an inverse name, under one meta, computes the readings once (the memo's build counter moves by
 *   one, not by a hundred), and a second schema computes its own.
 * - The stored-edge report and the summary read through the same memo: a second pass over the same meta computes nothing.
 * - `labelReading` (singular), which no caller asked, is gone from the schema package's internal entry (C3): one question, one function.
 *
 * Seen red at 00eb5afa4: the build counter does not move at all (the validator computes the readings itself, outside the memo), and
 * `labelReading` is still exported.
 *
 * Run: node --test testing/standalone/a-label-reading-is-computed-once-per-schema-version.test.js   (after the schema and server builds)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';

let memo, validation, internal, summary;
before(async () => {
  memo = await import('../../server/dist/spaces/schema-closure-memo.js');
  validation = await import('../../server/dist/spaces/schema-validation.js');
  internal = await import('../../schema/dist/internal.js');
  summary = validation;
});

const metaOf = (extra = {}) => ({ typeSchemas: { entity: { Person: {}, Pet: {} }, edge: { owns: { inverseOf: 'ownedBy', ...extra } } } });
const inverseRow = (i) => ({ _id: `e${i}`, label: 'ownedBy', from: `pet-${i}`, to: `person-${i}` });

describe('the label readings are computed once per schema version, by every asker', () => {
  it('validateEdge over a hundred rows under an inverse name builds the readings once', () => {
    assert.equal(typeof memo._closureBuildCount, 'function', 'the memo exposes no build counter');
    const meta = metaOf();
    const before = memo._closureBuildCount();
    for (let i = 0; i < 100; i++) validation.validateEdge(meta, inverseRow(i), {});
    assert.equal(memo._closureBuildCount() - before, 1, 'validateEdge computed the readings outside the memo, once per call');
    const other = metaOf({ transitive: true });
    for (let i = 0; i < 10; i++) validation.validateEdge(other, inverseRow(i), {});
    assert.equal(memo._closureBuildCount() - before, 2, 'a second schema did not get its own entry, once');
  });

  it('the schema summary reads through the memo: asked twice of one meta, it computes once', () => {
    const meta = metaOf({ symmetric: undefined });
    const before = memo._closureBuildCount();
    summary.buildSchemaSummary(meta);
    summary.buildSchemaSummary(meta);
    assert.ok(memo._closureBuildCount() - before <= 1, 'the summary computed the readings on every call');
    assert.equal(memo._closureBuildCount() - before, 1, 'the summary did not read through the memo at all');
  });

  it('labelReading (singular) has no caller and is not exported (C3)', () => {
    assert.equal(internal.labelReading, undefined, 'labelReading is still exported from the schema package\'s internal entry');
    assert.equal(typeof internal.labelReadings, 'function');
  });
});
