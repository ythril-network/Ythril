/**
 * Every door a caller changes a usual unit through asks the price of the rewrite it starts (Q-1002, design D4, amendment A3): the knowledge
 * admin rung, the space's admin right and one heavy call, as `space_schema_convert` does, by one helper, `unitStampPrice(caller, plan)`.
 *
 * ## What it prevents
 *
 * A changed usual unit writes the old unit onto every value stored without one: a rewrite of every record of the type, on every peer. A door
 * that wrote or proposed the change without the price would let a schema right buy what the Convert act prices. Today only the PATCH and
 * `schema_update` door priced a save, and only one that carried `convertRecords`; the solo PUT routes and the RDF import did not.
 *
 * ## What is derived
 *
 * The doors from the repository: every server source outside the planner's own module that calls the planner (`planSpaceMetaUpdate`) or the
 * check of a write of named types (`termClashRefusalOfOwnTypeEdit`) calls `unitStampPrice`, or writes through `writeSpaceMeta` (which asks it), at
 * least as often. A start with no caller (a layer
 * pull, a round, the config reload, the funnel) never refuses and is not a door here.
 *
 * Seen red on b8f864e95: `unitStampPrice` does not exist; the PUT routes and the RDF import ask no price.
 *
 * Run: node --test testing/standalone/every-caller-door-asks-the-unit-stamp-price.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { trackedSources, SERVER_SOURCE_ROOT } from './_sources.mjs';

const PLANNER_MODULE = 'server/src/spaces/meta-update.ts';
// Beside the price it asks (`schemaConvertPrice`), so the price adds no module to the act's import cycle.
const PRICE_MODULE = 'server/src/spaces/schema-convert-acts.ts';
const DOOR_CALLS = ['planSpaceMetaUpdate', 'termClashRefusalOfOwnTypeEdit'];

const code = (file) => readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
const count = (src, name) => (src.match(new RegExp(`(?<![\\w.])${name}\\s*\\(`, 'g')) ?? []).length;
const sources = () => trackedSources(SERVER_SOURCE_ROOT, { specs: false, untracked: true });

/** Each door file: its calls of the doors' planner or check, and of the price. */
function doors() {
  return sources().filter(f => f !== PLANNER_MODULE && f !== PRICE_MODULE).map(file => {
    const src = code(file);
    // A door that writes through `writeSpaceMeta` is priced there (it asks `unitStampPrice` itself): the RDF import judges with the planner and writes so.
    return { file, calls: DOOR_CALLS.reduce((n, name) => n + count(src, name), 0), priced: count(src, 'unitStampPrice') + count(src, 'writeSpaceMeta') };
  }).filter(d => d.calls > 0);
}

describe('every caller door asks the unit-stamp price', () => {
  it('the price module exports unitStampPrice, and writeSpaceMeta asks it', () => {
    let src = '';
    try { src = code(PRICE_MODULE); } catch { /* absent: said below */ }
    assert.match(src, /export (async )?function unitStampPrice\s*\(/, `${PRICE_MODULE} exports no unitStampPrice: a door changes a usual unit and rewrites every record unpriced`);
    assert.ok(count(code('server/src/spaces/space-meta-write-act.ts'), 'unitStampPrice') > 0, 'writeSpaceMeta no longer asks unitStampPrice: the doors that write through it are unpriced');
  });

  it('the doors are found: the PATCH writer, the PUT routes and the RDF import', () => {
    const found = doors().map(d => d.file).sort();
    for (const f of ['server/src/api/spaces.ts', 'server/src/spaces/schema-rdf-import-act.ts', 'server/src/spaces/space-meta-write-act.ts']) {
      assert.ok(found.includes(f), `${f} is no longer a door of the planner: re-anchor the gate (found ${found.join(', ')})`);
    }
  });

  it('each door asks the price as often as it plans a schema write', () => {
    const short = doors().filter(d => d.priced < d.calls).map(d => `${d.file}: ${d.calls} schema write(s), ${d.priced} price(s)`);
    assert.deepEqual(short, [], 'a door plans a schema write without asking unitStampPrice: a changed usual unit there rewrites every record unpriced');
  });

  it('each commit of a caller\'s own-type edit is guarded by the price or by the mark refusal, as often as it commits', () => {
    // A door that replaces a type of the space's own definitions (`commitOwnMetaEdit`) outside the planner either may add a unit stamp (it asks the
    // price, `unitStampPrice`) or only removes a type (it asks the mark refusal, `carriesRefusalOfOwnTypeEdit`, which refuses a marked one). The
    // library's group apply replaced types with `$ref`s and asked neither (bundle-392 review of E1, F6); it asks both through `unitCheckOfOwnTypeEdit`.
    const COMMIT = 'commitOwnMetaEdit';
    const unguarded = sources().filter(f => f !== PLANNER_MODULE && f !== 'server/src/spaces/effective-meta.ts').map(file => {
      const src = code(file);
      return { file, commits: count(src, COMMIT), guards: count(src, 'unitStampPrice') + count(src, 'carriesRefusalOfOwnTypeEdit') + count(src, 'unitCheckOfOwnTypeEdit') };
    }).filter(d => d.commits > d.guards).map(d => `${d.file}: ${d.commits} commit(s), ${d.guards} guard(s)`);
    assert.deepEqual(unguarded, [], 'a door commits a type of the space\'s own definitions without the price or the mark refusal: a changed usual unit there rewrites every record unpriced');
  });

  it('a door asks the room refusal before the price: a save refused for its size or the quota spends no heavy call (bundle-392 final review, N8)', () => {
    // The allowance is spent LAST, after every refusal of the call (`schemaConvertPrice`): the room check (`schemaRoomRefusal`) is one of them. A door that asks the
    // price first lets a caller whose schema is too large burn its allowance on a save that stores nothing. Each top-level handler or function is read alone.
    const late = [];
    for (const file of sources().filter(f => f !== PRICE_MODULE)) {
      const src = code(file);
      for (const segment of src.split(/^(?=\S)/m)) {
        const room = segment.search(/(?<![\w.])schemaRoomRefusal\s*\(/);
        const price = segment.search(/(?<![\w.])unitStampPrice\s*\(/);
        if (room >= 0 && price >= 0 && price < room) late.push(`${file}: ${segment.slice(0, 60).split('\n')[0]}`);
      }
    }
    assert.deepEqual(late, [], 'a door asks unitStampPrice before schemaRoomRefusal');
    const planted = 'spacesRouter.put(\'/x\', async () => {\n  await unitStampPrice(a, b);\n  await schemaRoomRefusal(c, d);\n});';
    assert.equal(planted.split(/^(?=\S)/m).some(s => { const r = s.search(/(?<![\w.])schemaRoomRefusal\s*\(/); const p = s.search(/(?<![\w.])unitStampPrice\s*\(/); return r >= 0 && p >= 0 && p < r; }), true, 'the gate misses a price asked before the room');
  });

  it('the gate counts a planted door', () => {
    assert.equal(count('const v = commitOwnMetaEdit(id, base => base);', 'commitOwnMetaEdit'), 1);
    assert.equal(count('const v = planSpaceMetaUpdate({ x });', 'planSpaceMetaUpdate'), 1);
    assert.equal(count('import { planSpaceMetaUpdate } from', 'planSpaceMetaUpdate'), 0);
    assert.equal(count('x.unitStampPrice(a)', 'unitStampPrice'), 0, 'a member call of another object is not the helper');
  });
});
