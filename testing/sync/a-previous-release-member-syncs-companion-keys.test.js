/**
 * A member on the previous release stores and syncs companion keys unchanged both ways, and the converted value never crosses the wire
 * (Q-1003, design section "Q-1003 (E2)"; with E1's previous-release case, Q-1002 design test 7).
 *
 * ## The stack
 *
 * `npm run test:sync:previous` (testing/sync/README.md): A is this build, B is the previous release's published image
 * (`_previous-release-image.mjs` picks it from the tags; `YTHRIL_PREVIOUS_IMAGE` overrides), and two relays stand in front of them
 * (`docker-compose.previous.yml`, `_wire-relay.mjs`). Each member's address for the other is the other's relay, so every push and pull
 * crosses a relay, which keeps every body under `/api/sync/`. On any other stack this file finds its input absent: a skip on a laptop, a
 * failure on CI. The plain sync suite does not select it (`run-suite.mjs`, suite `previous`).
 *
 * ## The steps, in order
 *
 * 1. A mirrored closed network of A and B over one space, Merkle check on. A declares `Product` with `label` (languages) and `weight`
 *    (a quantity in kg); B takes the schema by the round minus `carries`, and names each `carries` it did not read in its log (a passed round's unknown fields
 *    reach no door on the previous release: its schema-layers door names only what a layer pull left out).
 * 2. A writes `{ label, label@de, label@fr, weight: 300, weight@unit: g }`; B holds the same `properties`. B edits `label@fr` by its own
 *    door; A holds it. A edits `weight@unit` to kg; B holds it. Then: equal `properties`, equal `seq`, no fork, equal Merkle roots.
 * 3. E1's case: a second record `{ label, weight: 300 }` with no unit; A changes the usual unit to g, B votes yes, A's run writes
 *    `weight@unit: kg`, B receives it, edits `label`, the edit returns to A; equal records and roots.
 * 4. No body either relay kept carries `_converted`, and at least one carries `weight@unit` (else the capture saw no record at all).
 * 5. U2, measured: B in `strict` mode edits `label@fr` of a record that holds companion keys its schema does not declare. On 6.5.7 the
 *    edit is stored (200) with a warning per undeclared key, and it returns to A.
 *
 * Run: npm run test:sync:previous (books the stack's memory locally; see testing/sync/README.md)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { INSTANCES, patch, post, get, createTestSpace, mirroredNetwork, syncUntil, waitFor } from './helpers.js';
import { tokenOf, entityType, writeEntities, recordOn, metaOn, runEnds, forksIn, rootOn } from './_schema-convert-pair.mjs';
import { previousReleaseImage } from './_previous-release-image.mjs';
import { capturedOn, documentsCarrying, RELAY_CONTAINERS } from './_wire-relay.mjs';
import { absentInputReason } from '../_shared/absent-input.mjs';
import { ownTokens } from '../_shared/own-token.mjs';

const RUN = Date.now();
const A = INSTANCES.a;
const B = INSTANCES.b;
const languages = () => ({ type: 'string', carries: { kind: 'languages' } });
const qty = (unit) => ({ type: 'number', carries: { kind: 'quantity', unit } });
const IN_KG = entityType('Product', { label: languages(), weight: qty('kg') });
const IN_G = entityType('Product', { label: languages(), weight: qty('g') });
const CHAIR = { label: 'chair', 'label@de': 'Stuhl', 'label@fr': 'chaise', weight: 300, 'weight@unit': 'g' };

/** A container's log so far (stdout and stderr together). */
function logOf(container) {
  const r = spawnSync('docker', ['logs', container], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  assert.equal(r.status, 0, `docker logs ${container}: ${r.stderr || r.error?.message}`);
  return `${r.stdout}\n${r.stderr}`;
}

/** Whether this stack is the previous-release variant: both relays answer and B runs another release than A (the picked one, when picked). */
async function previousStackReason() {
  const version = async (base, x) => (await get(base, tokenOf(x), '/api/about')).body?.version;
  let picked;
  try { picked = previousReleaseImage(); } catch (err) { return err.message; }
  if (picked.skip) return picked.skip;
  try {
    for (const c of Object.values(RELAY_CONTAINERS)) capturedOn(c);
    const [va, vb] = [await version(A, 'a'), await version(B, 'b')];
    if (picked.tag ? vb !== picked.tag.slice(1) : vb === va) return `B runs ${vb}, not the previous release ${picked.tag ?? '(override)'}`;
  } catch (err) {
    return `the previous-release stack is not up (${err.message.split('\n')[0]}); start it with npm run test:sync:previous`;
  }
  return false;
}

const absent = await previousStackReason();
const skip = absent ? absentInputReason(absent, 'The job must start testing/docker-compose.previous.yml before it runs this file.') : false;

let tSave, tA, tB, space, net, SPACE, chairId, tableId;
const own = ownTokens();

/** Wait, syncing from `base`, until the record `id` on `base` has `properties` deep-equal to `want`; answers the record. */
async function holds(base, token, who, id, want) {
  let last;
  await syncUntil(base, token, net.networkId, async () => {
    last = await recordOn(base, token, SPACE, id).catch(() => undefined);
    try { assert.deepEqual(last?.properties, want); return true; } catch { return false; }
  }, `${who} to hold ${JSON.stringify(want)}`, { timeoutMs: 90_000, onTimeout: () => `${who} holds ${JSON.stringify(last)}` });
  return last;
}

/** A schema save on A opens a round on the two-member network; B lists it, votes yes, and both members conclude it. */
async function passedOnBoth(meta, what) {
  const r = await patch(A, tSave, `/api/spaces/${SPACE}`, { meta });
  assert.equal(r.status, 202, `${what}: the save opens a round: ${r.status} ${JSON.stringify(r.body)}`);
  const roundId = r.body.rounds[0].roundId;
  await syncUntil(B, tB, net.networkId, async () => ((await get(B, tB, `/api/networks/${net.networkId}/votes`)).body?.rounds ?? []).some(x => x.roundId === roundId),
    `B to list the round ${roundId} (${what})`, { timeoutMs: 60_000 });
  const v = await post(B, tB, `/api/networks/${net.networkId}/votes/${roundId}`, { vote: 'yes' });
  assert.ok(v.status < 300, `B's yes on ${what}: ${v.status} ${JSON.stringify(v.body)}`);
  return r.body;
}

/** Equal records, equal versions, no fork and one Merkle root on both members. */
async function converged(ids) {
  for (const id of ids) {
    const [onA, onB] = [await recordOn(A, tA, SPACE, id), await recordOn(B, tB, SPACE, id)];
    assert.deepEqual(onB.properties, onA.properties, `the members hold ${id} differently`);
    assert.equal(onB.seq, onA.seq, `the members hold ${id} at different versions`);
  }
  for (const [who, base, token] of [['A', A, tA], ['B', B, tB]]) assert.equal(await forksIn(base, token, SPACE), 0, `${who} holds a fork`);
  let rootA, rootB;
  await syncUntil(A, tA, net.networkId, async () => {
    [rootA, rootB] = [await rootOn(A, tA, SPACE), await rootOn(B, tB, SPACE)];
    return rootA !== undefined && rootA === rootB;
  }, 'A and B to report one Merkle root', { timeoutMs: 90_000, onTimeout: () => `A ${rootA}, B ${rootB}` });
}

before(async () => {
  if (skip) return;
  tSave = await own.mint('prevrel');
  tA = tokenOf('a');
  tB = tokenOf('b');
  space = await createTestSpace('prevrel', [[A, tA], [B, tB]]);
  SPACE = space.id;
  net = await mirroredNetwork({
    label: `prevrel-${RUN}`, spaces: [SPACE], a: [A, tA], b: [B, tB], merkle: true,
    urls: [`http://${RELAY_CONTAINERS.a}:3200`, `http://${RELAY_CONTAINERS.b}:3200`],
  });
});

after(async () => {
  await net?.remove();
  await space?.remove();
});

describe('a previous-release member syncs companion keys', { skip }, () => {
  it('B takes the schema by the round, without `carries`, and names it as unread', async () => {
    const { rounds: [{ roundId }] } = await passedOnBoth(IN_KG, 'the marked schema');
    let props;
    await syncUntil(B, tB, net.networkId, async () => {
      props = (await metaOn(B, tB, SPACE)).typeSchemas?.entity?.Product?.propertySchemas;
      return props?.weight !== undefined;
    }, 'B to run the schema the round carried', { timeoutMs: 90_000, onTimeout: () => JSON.stringify(props) });
    assert.deepEqual(props, { label: { type: 'string' }, weight: { type: 'number' } }, 'B runs another schema than the one minus `carries`');
    // Where the previous release names it: a passed round's unknown fields go to its log only (v6.5.7 governance.ts:314-316); its
    // schema-layers door names what a layer PULL left out (space-meta-pull.ts:79), which a closed network's round never passes through.
    const named = ['label', 'weight'].map(p => `typeSchemas.entity.Product.propertySchemas.${p}.carries`);
    let line;
    await waitFor(() => {
      line = logOf('ythril-b').split('\n').find(l => l.includes(roundId) && l.includes('does not know'));
      return line !== undefined;
    }, 30_000, 1_000, () => `B logged no unknown field for the round ${roundId}`, { what: 'B to name the fields it did not read' });
    for (const f of named) assert.ok(line.includes(f), `B does not name ${f} as unread: ${line}`);
  });

  it('a record with companion keys reaches B unchanged; B\'s edit and A\'s edit each return', async () => {
    [chairId] = await writeEntities(A, tA, SPACE, [{ name: `Chair ${RUN}`, type: 'Product', properties: CHAIR }]);
    await holds(B, tB, 'B', chairId, CHAIR);
    const onB = await patch(B, tB, `/api/brain/spaces/${SPACE}/entities/${chairId}`, { properties: { 'label@fr': 'chaise haute' } });
    assert.equal(onB.status, 200, `B's edit of label@fr: ${onB.status} ${JSON.stringify(onB.body)}`);
    await holds(A, tA, 'A', chairId, { ...CHAIR, 'label@fr': 'chaise haute' });
    const onA = await patch(A, tA, `/api/brain/spaces/${SPACE}/entities/${chairId}`, { properties: { 'weight@unit': 'kg' } });
    assert.equal(onA.status, 200, `A's edit of weight@unit: ${onA.status} ${JSON.stringify(onA.body)}`);
    await holds(B, tB, 'B', chairId, { ...CHAIR, 'label@fr': 'chaise haute', 'weight@unit': 'kg' });
    await converged([chairId]);
  });

  it('E1 test 7: A changes the usual unit, B receives `weight@unit: kg`, B\'s edit of label returns, one root', async () => {
    [tableId] = await writeEntities(A, tA, SPACE, [{ name: `Table ${RUN}`, type: 'Product', properties: { label: 'table', weight: 300 } }]);
    await holds(B, tB, 'B', tableId, { label: 'table', weight: 300 });
    const saved = await passedOnBoth(IN_G, 'the unit change');
    assert.deepEqual(saved.convert?.unitStamps?.map(u => [u.type, u.property, u.from, u.to, u.records]), [['Product', 'weight', 'kg', 'g', 1]],
      `the save does not count the one unit-less record: ${JSON.stringify(saved.convert)}`);
    const aRun = await runEnds({ base: A, token: tA, networkId: net.networkId, space: SPACE, who: 'A' });
    assert.equal(aRun.counts.rewritten, 1, `A's run: ${JSON.stringify(aRun.counts)}`);
    await holds(B, tB, 'B', tableId, { label: 'table', weight: 300, 'weight@unit': 'kg' });
    const onB = await patch(B, tB, `/api/brain/spaces/${SPACE}/entities/${tableId}`, { properties: { label: 'big table' } });
    assert.equal(onB.status, 200, `B's edit of label: ${onB.status} ${JSON.stringify(onB.body)}`);
    await holds(A, tA, 'A', tableId, { label: 'big table', weight: 300, 'weight@unit': 'kg' });
    await converged([chairId, tableId]);
  });

  it('U2: B in strict mode edits label@fr of a record holding companion keys it does not declare', async (t) => {
    await passedOnBoth({ ...IN_G, validationMode: 'strict' }, 'strict mode');
    await syncUntil(B, tB, net.networkId, async () => (await metaOn(B, tB, SPACE)).validationMode === 'strict', 'B to run in strict mode', { timeoutMs: 90_000 });
    const u2 = await patch(B, tB, `/api/brain/spaces/${SPACE}/entities/${chairId}`, { properties: { 'label@fr': 'chaise longue' } });
    t.diagnostic(`U2: ${u2.status} ${JSON.stringify(u2.body?.warnings ?? u2.body)}`);
    // Measured on 6.5.7 (2026-12-02): the edit is stored (200) and each undeclared companion key is answered as a warning, not refused.
    assert.equal(u2.status, 200, `B in strict mode refuses its own edit: ${JSON.stringify(u2.body)}`);
    assert.equal(u2.body.properties['label@fr'], 'chaise longue');
    assert.ok((u2.body.warnings ?? []).some(w => w.field === 'properties.label@fr'), `B no longer warns of the undeclared key: ${JSON.stringify(u2.body.warnings)}`);
    await holds(A, tA, 'A', chairId, { ...CHAIR, 'label@fr': 'chaise longue', 'weight@unit': 'kg' });
  });

  it('no pushed or pulled document carries `_converted`, and the capture saw the records', () => {
    for (const [who, container] of Object.entries(RELAY_CONTAINERS)) {
      const captured = capturedOn(container);
      assert.equal(captured.overflow, false, `the relay in front of ${who} stopped keeping bodies: its evidence is partial`);
      const converted = documentsCarrying(captured.entries, '_converted');
      assert.deepEqual(converted.slice(0, 3), [], `${converted.length} document(s) through the relay in front of ${who} carry _converted`);
    }
    const all = Object.values(RELAY_CONTAINERS).flatMap(c => capturedOn(c).entries);
    assert.ok(documentsCarrying(all, 'weight@unit').length > 0, 'no captured body carries weight@unit: the relays saw no record, so their silence proves nothing');
  });
});
