/**
 * The cloud holds every kind of record (bundle-443, Q-1090): `GET /api/brain/spaces/:spaceId/graph-cloud?kinds=all` answers the entities, the
 * facts, the chrono entries and the files of a space, each with its kind, and every link between a fact and an entity as a line of its own.
 *
 * ## What each block holds the route to
 *
 * - **Records by kind, by the wire's own spelling.** `kinds` is `['entity', 'fact', 'chrono', 'file']`; `memberKindRecords` is four counts per
 *   member; the records of a member come kind by kind in that order. Each record is named by `recordDisplayName` (a fact by its text, a chrono
 *   entry by its title, a file by its path), a long text trimmed to 160 CODE POINTS (a UTF-16 cut would split an emoji), and a record that is
 *   not an entity has the empty type.
 * - **Files follow the files area's right.** A token with knowledge read and no files read is answered no file rows at all, and the path of a
 *   file never reaches it; a token with files read is answered the file.
 * - **A link is a line.** A link between a fact and an entity is in `links` (flat record pairs) with its class label in `linkLabel` (an index
 *   into `labels`), the frozen label `fact.entityIds`, and is not an edge.
 *
 * What only a row written straight into the store can set up (a chunk row, a flagged file, an id shared by a fact and an entity) and the
 * lowered ceilings are `testing/standalone/the-graph-cloud-revision-is-exact-db.test.js`: the stack's server is another process and its
 * ceilings cannot be lowered from here.
 *
 * Run: node --test testing/integration/graph-cloud-kinds.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'url';
import { INSTANCES, post, delWithBody, readCollection } from '../sync/helpers.js';
import * as probe from '../_shared/graph-cloud-probe.mjs';
import { waitFor } from '../_shared/wait-for.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIGS = path.join(__dirname, '..', 'sync', 'configs');
const RUN = Date.now();

const SPACE = `graph-cloud-kinds-${RUN}`;
const FOUR = (r) => ({ knowledge: r, files: r, schema: r, dataQuality: r });
/** The stored path of the one file, and how long its metadata record may take to land behind the upload. */
const FILE_PATH = `kinds/${RUN}/note.md`;
const META_LANDS_MS = 30_000;
/** A fact of 400 code points that are each four bytes and two UTF-16 units: a byte or unit cut at 160 gives another text than a code point cut. */
const LONG_FACT = `e${'\u{1F600}'.repeat(399)}`;
/** What `GRAPH_CLOUD_NAME_CHARS` leaves of it. */
const NAME_CHARS = 160;

let token;
const created = [];
const ids = {};
const cloud = (opts) => probe.cloud(token, SPACE, { query: 'kinds=all', ...opts });

before(async () => {
  token = fs.readFileSync(path.join(CONFIGS, 'a', 'token.txt'), 'utf8').trim();
  await probe.makeSpace(token, created, SPACE);
  const first = await probe.bulk(token, SPACE, {
    entities: [
      { $ref: 'en1', name: `kinds entity one ${RUN}`, type: 'Phase', suppressEmbeddings: true },
      { $ref: 'en2', name: `kinds entity two ${RUN}`, type: 'Gate', suppressEmbeddings: true },
    ],
  });
  ids.en1 = first.refs.en1.id; ids.en2 = first.refs.en2.id;
  const second = await probe.bulk(token, SPACE, {
    facts: [
      { $ref: 'fShort', fact: `kinds fact ${RUN}`, suppressEmbeddings: true },
      { $ref: 'fLong', fact: LONG_FACT, suppressEmbeddings: true },
      { $ref: 'fLinked', fact: `kinds linked fact ${RUN}`, linkEntities: [ids.en2], suppressEmbeddings: true },
    ],
    chrono: [{ $ref: 'c1', title: `kinds chrono ${RUN}`, type: 'event', startsAt: new Date().toISOString(), suppressEmbeddings: true }],
  });
  for (const k of ['fShort', 'fLong', 'fLinked', 'c1']) ids[k] = second.refs[k].id;
  const up = await fetch(`${INSTANCES.a}/api/files/${SPACE}?path=${encodeURIComponent(FILE_PATH)}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: `kinds file body ${RUN}`, encoding: 'utf8' }),
  });
  assert.ok([200, 201, 202].includes(up.status), `upload: ${up.status}`);
  // The upload is accepted and its metadata record is written behind it: the file is a record of the space once that row is there.
  await waitFor(async () => {
    const rows = await readCollection(INSTANCES.a, token, SPACE, 'files', { limit: 10 });
    const row = rows.results?.find((f) => f.path === FILE_PATH);
    if (row) ids.file = row._id;
    return Boolean(row);
  }, META_LANDS_MS, 200, undefined, { what: 'the uploaded file\'s metadata record' });
});

after(async () => {
  for (const id of created.reverse()) {
    await delWithBody(INSTANCES.a, token, `/api/spaces/${id}`, { confirm: true }).catch(() => {});
  }
});

describe('kinds=all: a record of each kind, with its kind and its name', () => {
  it('a fact, a chrono entry and a file each come back as a record of their kind through memberKindRecords', async () => {
    const r = await cloud();
    assert.equal(r.status, 200, r.text.slice(0, 500));
    assert.deepEqual(r.body.kinds, probe.CLOUD_KINDS, 'the kinds table, in REF_KINDS order');
    assert.deepEqual(r.body.members, [SPACE]);
    assert.deepEqual(r.body.memberKindRecords, [2, 3, 1, 1], 'two entities, three facts, one chrono entry, one file: four counts for the one member');
    assert.deepEqual(r.body.memberRecords, [7], 'memberRecords stays the sum of the member\'s four');
    const kindOf = probe.recordKinds(r.body);
    const byKind = (kind) => r.body.ids.filter((_, i) => kindOf[i] === kind).sort();
    assert.deepEqual(byKind('entity'), [ids.en1, ids.en2].sort());
    assert.deepEqual(byKind('fact'), [ids.fShort, ids.fLong, ids.fLinked].sort());
    assert.deepEqual(byKind('chrono'), [ids.c1]);
    assert.deepEqual(byKind('file'), [ids.file]);
  });

  it('names a fact by its text, a chrono entry by its title and a file by its path, and a record that is not an entity has the empty type', async () => {
    const r = await cloud();
    assert.equal(r.status, 200, r.text.slice(0, 500));
    probe.recordKinds(r.body);
    const nameOf = (id) => r.body.names[r.body.ids.indexOf(id)];
    const typeOf = (id) => r.body.types[r.body.type[r.body.ids.indexOf(id)]];
    assert.equal(nameOf(ids.fShort), `kinds fact ${RUN}`);
    assert.equal(nameOf(ids.c1), `kinds chrono ${RUN}`);
    assert.equal(nameOf(ids.file), FILE_PATH);
    assert.equal(nameOf(ids.en1), `kinds entity one ${RUN}`);
    for (const id of [ids.fShort, ids.c1, ids.file]) assert.equal(typeOf(id), '', `record ${id}: a non-entity record carries the empty type`);
    assert.equal(typeOf(ids.en1), 'Phase', 'an entity keeps its type');
  });

  it('a fact of 400 characters is named by its first 160 code points, cut by code point and not by byte or UTF-16 unit', async () => {
    const r = await cloud();
    assert.equal(r.status, 200, r.text.slice(0, 500));
    probe.recordKinds(r.body);
    assert.ok(r.body.ids.includes(ids.fLong), 'the long fact is a record of the cloud');
    const name = r.body.names[r.body.ids.indexOf(ids.fLong)];
    assert.equal([...name].length, NAME_CHARS, `the name has ${[...name].length} code points`);
    assert.equal(name, [...LONG_FACT].slice(0, NAME_CHARS).join(''));
  });
});

describe('kinds=all: the files area\'s read right', () => {
  it('a token with knowledge read and no files read gets no file rows and never the path; a token with files read gets the file', async () => {
    const mint = async (name, perSpace) => {
      const r = await post(INSTANCES.a, token, '/api/tokens', { name: `${name}-${RUN}`, rights: { instanceAdmin: false, createSpaces: false, floor: null, perSpace } });
      assert.equal(r.status, 201, `mint ${name}: ${JSON.stringify(r.body)}`);
      return r.body.plaintext;
    };
    const noFiles = await mint('kinds-no-files', { [SPACE]: { ...FOUR('read'), files: 'none' } });
    const withFiles = await mint('kinds-with-files', { [SPACE]: FOUR('read') });

    const narrow = await cloud({ as: noFiles });
    assert.equal(narrow.status, 200, narrow.text.slice(0, 500));
    assert.deepEqual(narrow.body.memberKindRecords, [2, 3, 1, 0], 'the file count is 0 and the knowledge kinds are answered');
    assert.ok(!narrow.body.ids.includes(ids.file), 'the file record did not reach the caller');
    assert.ok(!narrow.text.includes(FILE_PATH), 'the path of the file did not reach the caller');

    const wide = await cloud({ as: withFiles });
    assert.equal(wide.status, 200, wide.text.slice(0, 500));
    assert.deepEqual(wide.body.memberKindRecords, [2, 3, 1, 1]);
    assert.ok(wide.body.ids.includes(ids.file) && wide.text.includes(FILE_PATH));
  });
});

describe('kinds=all: a link is a line', () => {
  it('a link between a fact and an entity is in links with its class label, and is not an edge', async () => {
    const r = await cloud();
    assert.equal(r.status, 200, r.text.slice(0, 500));
    const links = probe.linesOf(r.body, r.body.links, r.body.linkLabel);
    assert.deepEqual(links, [{ from: ids.fLinked, to: ids.en2, label: 'fact.entityIds' }], 'one link, the fact to its entity, under the frozen class label');
    const edges = probe.linesOf(r.body, r.body.edges, r.body.edgeLabel);
    assert.deepEqual(edges, [], 'no edge was written: the link is not one');
    assert.equal(r.body.edgesLeftOut, 0);
  });
});
