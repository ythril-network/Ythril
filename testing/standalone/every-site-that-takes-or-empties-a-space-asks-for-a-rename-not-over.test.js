/**
 * Every place that configures, empties, drops, moves or exchanges a space by its id asks whether a rename that is not over names it (Q-1122).
 *
 * ## What it prevents
 *
 * A rename x to y that did not end leaves documents of x standing under y. A door that takes y for an ordinary space then deletes them (a wipe, a
 * purge, a delete), hands them to y's peers (an exchange) or gives them to a new space (a create). The question was added door by door, and each
 * review found one door more. So the doors are found here, not remembered.
 *
 * ## The rules
 *
 * 1. The sites are DERIVED over `server/src`: every function that calls one of the primitives which take or empty a whole space, and every body of
 *    a space act. Each has a row in `SITES`: the call that asks, or the reason why it need not. A new site without a row fails, and so does a row
 *    whose site is gone or whose call is.
 * 2. The question has ONE answer over every shape in which a rename can stand: its marker, a marker behind another one, and its act when an edit of
 *    `config.json` dropped the marker while data moves. A rename that waits its turn owns its new id and has moved nothing, so it closes no space;
 *    one that committed names nobody any more. An admin ends a rename that does not run by removing its marker, so a delete and a rename ask the
 *    marker alone; one that runs holds the lane they wait for.
 *
 * Seen red: the wipe, the exchange and the purge did not see a running rename whose marker an edit had dropped; then a queued one closed a space.
 *
 * Run: `node --test testing/standalone/every-site-that-takes-or-empties-a-space-asks-for-a-rename-not-over.test.js` (after `npm run build` in server/)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { serverSources } from './_space-act-sources.mjs';
import { topLevelFunctionSpans } from './_call-graph.mjs';

/** What takes or empties a whole space: its row in the config, its collections, its transfer with a peer. */
const PRIMITIVE = new RegExp([
  String.raw`(?<!function\s)\b(?:dropSpaceData|moveSpaceData|removeSpaceFromConfig|applySpaceRenameToConfig|openSpaceTransfer)\s*\(`,
  String.raw`\b(?:cfg|config|fresh|c)\.spaces(?:\.(?:push|splice|unshift)\(|\s*=(?!=))`,
].join('|'), 'g');
const BODY = /\bdefineSpaceActBody\(\s*[^,]+,\s*(\w+)\s*\)/g;

/** Per site, the call that asks (`asks`), or why it does not (`why`). */
const SITES = {
  'spaces/lifecycle.ts#createClaimedSpace': { asks: /\brenameNames\(/ },
  'spaces/lifecycle.ts#removeSpaceUnqueued': { asks: /\bremoveOwnCopy\(/ },
  'spaces/lifecycle.ts#removeOwnCopy': { asks: /\bsettlePendingSpaceOpBefore\(/ },
  'spaces/lifecycle.ts#wipeSpaceUnqueued': { asks: /\brefuseWipeWhileRenameStands\(/ },
  'spaces/lifecycle.ts#resumePendingSpaceOp': { asks: /\brenameBeginsToMove\([\s\S]*\brenameMayNotCommit\(/ },
  'spaces/rename.ts#renameSpaceUnqueued': { asks: /\brenameOnce\(/ },
  'spaces/rename.ts#renameSpaceInner': { asks: /\bsettlePendingSpaceOpBefore\(/ },
  'spaces/rename.ts#commitRename': { asks: /\brenameMayNotCommit\(/ },
  'spaces/view-acts.ts#purgeRetiredSpaceId': { asks: /\brenameNames\(/ },
  'sync/space-exchange-set.ts#enterSpaceTransfer': { asks: /\bspaceHold\(/ },
  'spaces/lifecycle.ts#removeSpaceFromConfig': { why: 'the removal of a row itself: each of its callers is a site of its own' },
  'spaces/lifecycle.ts#commitSpaceDeletion': { why: 'the end of a delete whose body asked before it dropped anything' },
  'spaces/lifecycle.ts#ensureGeneralSpace': { why: 'the built-in space is refused as either id of a rename' },
  'app.ts#createApp': { why: 'a reload puts back or takes out a row an edit changed, and touches no data; a standing rename judges the rows itself' },
  'config/migrate-proxies-to-views.ts#convertProxies': { why: 'takes out the row of a grouping, which has no data, and reserves its id' },
  'config/space-rows-by-id.ts#takeRepeatedSpaceRows': { why: 'takes out a second row of an id that stays configured' },
  'spaces/spaces.ts#reorderSpaces': { why: 'the same rows in another order' },
  'spaces/import-act.ts#importBody': { why: 'adds records to a space open to its own users, and removes none' },
  'spaces/rdf-import-act.ts#rdfImportBody': { why: 'adds records to a space open to its own users, and removes none' },
  'db/migrate-act.ts#migrateInstance': { why: 'copies the whole database, documents of an unfinished rename and marker included' },
  'db/restore-act.ts#restoreSpace': { asks: /\brefuseRestoreWhileRenameStands\(/ },
};

/** `file#function` -> body, for every derived site; a primitive outside a top-level function is a site with no name. */
function derivedSites() {
  const out = new Map();
  for (const [file, src] of serverSources()) {
    const short = file.replace('server/src/', '');
    const spans = topLevelFunctionSpans(src);
    let inside = 0;
    for (const [name, { body }] of spans) {
      const n = [...body.matchAll(PRIMITIVE)].length;
      inside += n;
      if (n > 0) out.set(`${short}#${name}`, body);
    }
    if ([...src.matchAll(PRIMITIVE)].length > inside) out.set(`${short}#(outside a function)`, '');
    for (const [, name] of src.matchAll(BODY)) out.set(`${short}#${name}`, spans.get(name)?.body ?? '');
  }
  return out;
}

describe('every site that takes or empties a space asks for a rename that is not over', () => {
  const sites = derivedSites();

  it('each derived site has a row, and each row a site', () => {
    assert.deepEqual([...sites.keys()].sort(), Object.keys(SITES).sort(), 'a new site: give it the call that asks (renameNames, refuseWipeWhileRenameStands, spaceHold), or say why it need not');
  });

  it('each site that must ask does', () => {
    const silent = Object.entries(SITES).filter(([site, { asks }]) => asks && !asks.test(sites.get(site) ?? '')).map(([site]) => site);
    assert.deepEqual(silent, [], `these no longer ask whether a rename that is not over names the space: ${silent.join(', ')}`);
  });

  it('the rename\'s body asks inside the function it hands on to', () => {
    const [, src] = [...serverSources()].find(([file]) => file.endsWith('server/src/spaces/rename.ts'));
    assert.match(topLevelFunctionSpans(src).get('renameOnce')?.body ?? '', /\brenameRefusal\(/, 'renameOnce starts a rename without asking why it may not');
  });

  it('the questions answer by one rule over every shape a rename can stand in', async () => {
    const { renameNames, refuseWipeWhileRenameStands, refuseRestoreWhileRenameStands } = await import('../../server/dist/spaces/space-op-marker.js');
    const { spaceHold } = await import('../../server/dist/sync/space-exchange-set.js');
    const startedAt = new Date().toISOString();
    const marker = { type: 'rename', spaceId: 'ro-x', newId: 'ro-y', startedAt };
    const act = (localId, state) => ({ id: 'ro-act', kind: 'rename', localId, newId: 'ro-y', rounds: [], postSteps: {}, registeredAt: startedAt, state, attempts: 1 });
    // [the config, does the rename own the new id (no create, no purge), can its data stand there (no wipe, no exchange)]
    const SHAPES = {
      'the marker of a rename under way': [{ pendingSpaceOp: marker }, true, true],
      'a held marker': [{ pendingSpaceOp: { ...marker, newIdTaken: true } }, true, true],
      'a held marker behind another act\'s': [{ pendingSpaceOp: { type: 'delete', spaceId: 'ro-other', startedAt, behind: { ...marker, newIdTaken: true } } }, true, true],
      'the act that moves data, its marker dropped by an edit': [{ pendingSpaceActs: [{ ...act('ro-x', 'running'), marked: true }] }, true, true],
      // Nothing moved yet: another rename can have given the id to a space in good order meanwhile, and that one must not close.
      'an act that waits its turn': [{ pendingSpaceActs: [act('ro-x', 'registered')] }, true, false],
      'an act that waits for transfers to end': [{ pendingSpaceActs: [act('ro-x', 'draining')] }, true, false],
      // A failed attempt leaves its marker; one without was ended by the admin, as the refusal of a held rename tells them to.
      'an owed act whose marker an admin removed': [{ pendingSpaceActs: [act('ro-x', 'owed')] }, true, false],
      'an owed act that had marked its rename, the marker removed': [{ pendingSpaceActs: [{ ...act('ro-x', 'owed'), marked: true }] }, true, false],
      'the act of a rename that committed': [{ pendingSpaceActs: [act('ro-y', 'running')] }, false, false],
      'no rename': [{}, false, false],
    };
    for (const [shape, [fields, owned, stands]] of Object.entries(SHAPES)) {
      const cfg = { spaces: ['ro-x', 'ro-y', 'ro-z'].map(id => ({ id, label: id, folders: [] })), networks: [], tokens: [], ...fields };
      const wipeRefused = (id) => { try { refuseWipeWhileRenameStands(cfg, id); return false; } catch (err) { assert.equal(err.name, 'SpaceHeldByRenameError'); return true; } };
      // The hold of the committed act is the act's own (its space is closed until the act ends), so the exchange is asked of the others only.
      const answers = (id) => ({ named: renameNames(cfg, id), wipeRefused: wipeRefused(id), ...(shape.includes('committed') ? {} : { exchangeHeld: spaceHold(cfg, id, 'ro-peer') !== null }) });
      const expected = (named, closed) => ({ named, wipeRefused: closed, ...(shape.includes('committed') ? {} : { exchangeHeld: closed }) });
      assert.deepEqual(answers('ro-y'), expected(owned, stands), `${shape}: the new id, where documents of the old one can stand`);
      assert.deepEqual(answers('ro-z'), expected(false, false), `${shape}: a space the rename does not name`);
      // The old id: closed while part of its data can stand elsewhere, which a marker says, or an act that wrote one once. A rename that waits took nothing.
      const tookData = (cfg.pendingSpaceActs ?? []).some(a => a.marked) || cfg.pendingSpaceOp !== undefined;
      assert.equal(wipeRefused('ro-x'), tookData, `${shape}: a wipe of the old id`);
      const restoreRefused = (() => { try { refuseRestoreWhileRenameStands(cfg); return false; } catch (err) { assert.equal(err.name, 'SpaceHeldByRenameError'); return true; } })();
      assert.equal(restoreRefused, owned, `${shape}: a restore of the whole instance`);
    }
  });
});
