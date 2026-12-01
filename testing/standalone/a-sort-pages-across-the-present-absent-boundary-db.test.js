/**
 * An ascending sort that puts the records without the key last pages without a gap or a repeat across the boundary between the two
 * segments of its read (Q-997), against the real store.
 *
 * ## What it prevents
 *
 * The read is two segments: the records holding the key in the requested order, then the records without it, with what is left of the skip
 * and the limit (`planSecondSegment`, `brain/query.ts`). The arithmetic that decides where a page that straddles the boundary resumes was
 * tested only by a page that fit inside one segment. A page that ends exactly at the boundary, one that begins on its first row past it and
 * one that straddles it each lost or repeated a row when the left-over skip was off by one.
 *
 * ## What this pins
 *
 * For `properties.weight` (a quantity, over entities) and `endsAt` (over chrono), ascending: with limit 1, 2 and 3 and every skip from 0 to
 * the row count, the page is the same slice of the full order, so the pages of a walk concatenate to it, each row once.
 *
 * Fixture spaces validate in `warn`: a strict space refuses companion keys until the write doors take them (bundle-389).
 *
 * Run: a Mongo the harness accepts (atlas-local), npm run build:server, then
 *      node --test testing/standalone/a-sort-pages-across-the-present-absent-boundary-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openToolDoor } from './_tool-door.mjs';
import { listenOnLoopback } from '../_shared/local-server.mjs';

const skip = await mongoSkipReason();
const DIMS = 32;
process.env['EMBEDDING_DIMENSIONS'] = String(DIMS);
for (const k of ['SKIP_GLOBAL_RATE_LIMIT', 'SKIP_AUTH_RATE_LIMIT']) process.env[k] = 'true';

const S = 'q997page';
const kg = { type: 'number', carries: { kind: 'quantity', unit: 'kg' } };
const META = { validationMode: 'warn', typeSchemas: { entity: { Parcel: { propertySchemas: { weight: kg } } } } };

let door, embedder;

/** A constant vector: the writes below need an embedder to answer, and nothing here ranks. */
async function startEmbedder() {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      const input = JSON.parse(body || '{}').input;
      const texts = Array.isArray(input) ? input : [input];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: texts.map((_, index) => ({ index, embedding: Array.from({ length: DIMS }, (__, i) => (i === 0 ? 1 : 0)) })) }));
    });
  });
  const { url, close } = await listenOnLoopback(server);
  process.env['EMBEDDING_URL'] = url;
  return { close };
}

async function page(args) {
  const r = await door.call('filter', { space: S, ...args });
  assert.ok(!r.result.isError, `${JSON.stringify(args)} was refused: ${r.text.slice(0, 200)}`);
  return r.structured.results.map(x => x.name ?? x.title);
}

/** Every page of every size and skip against the one full read, in the one order. */
async function pagesAgree(base, expected) {
  const full = await page({ ...base, limit: expected.length + 5 });
  assert.deepEqual(full, expected, 'the full read is not the order the sort promises');
  for (const limit of [1, 2, 3]) {
    for (let from = 0; from <= expected.length; from++) {
      assert.deepEqual(await page({ ...base, limit, skip: from }), expected.slice(from, from + limit), `limit ${limit} skip ${from}`);
    }
    const walked = [];
    for (let from = 0; from < expected.length; from += limit) walked.push(...await page({ ...base, limit, skip: from }));
    assert.deepEqual(walked, expected, `a walk by ${limit} lost or repeated a row`);
  }
}

describe('an ascending missing-last sort pages across the boundary', { skip }, () => {
  before(async () => {
    embedder = await startEmbedder();
    door = await openToolDoor({ suite: 'q997page', spaces: [{ id: S, label: S, folders: [], meta: META }] });
    const sweep = await import('../../server/dist/brain/converted-sweep.js');
    const save = async (tool, args) => { const r = await door.call(tool, { space: S, ...args }); assert.ok(!r.result.isError, r.text.slice(0, 200)); };
    await save('save_entity', { name: 'w-b', type: 'Parcel', properties: { weight: 200, 'weight@unit': 'g' } });
    await save('save_entity', { name: 'w-a', type: 'Parcel', properties: { weight: 0.1 } });
    await save('save_entity', { name: 'w-c', type: 'Parcel', properties: { weight: 0.3 } });
    await save('save_entity', { name: 'w-none1', type: 'Parcel', properties: { colour: 'red' } });
    await save('save_entity', { name: 'w-none2', type: 'Parcel', properties: { colour: 'blue' } });
    for (const [title, endsAt] of [['e-3', '2026-03-01T00:00:00Z'], ['e-1', '2026-01-01T00:00:00Z'], ['e-2', '2026-02-01T00:00:00Z'], ['e-open1'], ['e-open2']]) {
      await save('save_chrono', { title, type: 'event', startsAt: '2025-12-01T00:00:00Z', ...(endsAt ? { endsAt } : {}) });
    }
    assert.equal((await sweep.restampConvertedIfStale(S)).finished, true);
  });

  after(async () => {
    await door?.close();
    await embedder?.close();
  });

  it('properties.weight, ascending: records without a weight last, in id order among themselves', async () => {
    const present = await page({ collection: 'entities', sort: 'properties.weight', dir: 'asc', limit: 10 });
    assert.deepEqual(present.slice(0, 3), ['w-a', 'w-b', 'w-c'], 'the three weights are in the usual unit, 0.1 kg, 200 g, 0.3 kg');
    assert.deepEqual([...present.slice(3)].sort(), ['w-none1', 'w-none2']);
    await pagesAgree({ collection: 'entities', sort: 'properties.weight', dir: 'asc' }, present);
  });

  it('endsAt, ascending: the entries without it last', async () => {
    const present = await page({ collection: 'chrono', sort: 'endsAt', dir: 'asc', limit: 10 });
    assert.deepEqual(present.slice(0, 3), ['e-1', 'e-2', 'e-3']);
    assert.deepEqual([...present.slice(3)].sort(), ['e-open1', 'e-open2']);
    await pagesAgree({ collection: 'chrono', sort: 'endsAt', dir: 'asc' }, present);
  });
});
