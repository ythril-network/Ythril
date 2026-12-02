/**
 * MCP enforces the rights matrix, using the ROUTE's own requirement rather than a second opinion about it.
 *
 * ## The defect
 *
 * Until 3.0 the MCP dispatcher gated on two BOOLEANS — `readOnly`, and the tool's `admin` flag — while REST
 * enforced a per-space, per-area RUNG through `effectiveRung`/`satisfies`. One policy, two implementations,
 * and the weaker one was reachable.
 *
 * That is not a reading of the code. It was measured against a running instance: a token whose matrix said
 * `perSpace.general.knowledge = 'write'` was refused `DELETE /api/brain/spaces/general/facts/:id` with a
 * **403**, and the identical delete through the `delete_fact` tool answered **"Memory deleted"**.
 *
 * ## Why the table is derived and not written
 *
 * A second hand-written copy of one rule is the defect this repo produces most — a proxy lens computed and
 * discarded on three routes, an empty allowlist read as unrestricted on three more. So `TOOL_RIGHTS` is
 * DERIVED from `ROUTE_RIGHTS` via the capability map, and this file re-derives it independently and fails if
 * the two disagree. A rung changed on a route moves its tool in the same commit, or this goes red.
 *
 * Run: node --test testing/standalone/mcp-tool-rights.test.js
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { dispatchSource } from './_tool-dispatch.mjs';
import { blockAfter } from './_structural-window.mjs';
import { CAPABILITIES } from './_capability-map.mjs';
import { moduleIndex, reachableFrom, routeHandlerRoots, toolHandlerRoot } from './_call-graph.mjs';
import { mountedRoutes } from './_routes.mjs';
import { SERVER_CODE_ROOTS } from './_sources.mjs';

let TOOL_RIGHTS, ROUTE_RIGHTS, ALL_TOOLS, effectiveRung, satisfies, toolRightsRefusal;

/**
 * The capability map: one MCP tool and the REST route that does the same thing.
 *
 * IMPORTED. This used to read `scripts/surface-matrix.mjs` as text, slice out `const MAP = [...]` and
 * `eval` it — which worked until the map moved into a module and left this gate asserting nothing it could
 * find. Reading another file's source to recover a value it could have exported is a copy with extra steps,
 * and the copy broke the moment the original improved.
 */
const capabilityMap = () => CAPABILITIES;

/**
 * Tools whose route scopes by ITERATING spaces, priced by the one function both doors call: `filter` defined `in` that file.
 *
 * Asserted BY THE CALL (bundle-20 M9): the tool's registered handler and the route's handler each reach `in:filter` in the call graph
 * (`_call-graph.mjs`, resolved through each module's own imports). It was a regex over each FILE, which a comment, an import or a sibling
 * handler naming the function satisfied while the handler itself called something else.
 */
const NETWORK_ACTS = 'server/src/networks/network-acts.ts';
const CONFLICT_ACTS = 'server/src/review/conflict-acts.ts';
const DUPLICATE_ACTS = 'server/src/review/duplicate-acts.ts';
const CONTRADICTION_ACTS = 'server/src/review/contradiction-acts.ts';
const ITERATES_IN_HANDLER = {
  network_peers: { filter: 'visibleNetworks', in: 'server/src/auth/network-rights.ts' },
  // F-36: priced by the ACT both doors call, which applies the network rights itself — one rule, one implementation.
  network_get: { filter: 'readNetworkAct', in: NETWORK_ACTS },
  network_create: { filter: 'createNetworkAct', in: NETWORK_ACTS },
  network_update: { filter: 'updateNetworkAct', in: NETWORK_ACTS },
  network_leave: { filter: 'leaveNetworkAct', in: NETWORK_ACTS },
  network_add_space: { filter: 'addNetworkSpaceAct', in: NETWORK_ACTS },
  network_pending_space: { filter: 'resolvePendingSpaceAct', in: NETWORK_ACTS },
  network_invite: { filter: 'inviteKeyAct', in: NETWORK_ACTS },
  network_join_remote: { filter: 'joinRemoteAct', in: 'server/src/networks/join-remote-act.ts' },
  network_join_by_key: { filter: 'joinByInviteKeyAct', in: 'server/src/networks/join-remote-act.ts' },
  // Review's queues (bundle-20): each tool and its route run the one act, which walks the spaces the token may act on at both rungs.
  list_conflicts: { filter: 'listConflictsAct', in: CONFLICT_ACTS },
  get_conflict: { filter: 'getConflictAct', in: CONFLICT_ACTS },
  resolve_conflict: { filter: 'resolveConflictAct', in: CONFLICT_ACTS },
  bulk_resolve_conflicts: { filter: 'bulkResolveConflictsAct', in: CONFLICT_ACTS },
  list_link_violations: { filter: 'listLinkViolationsAct', in: CONFLICT_ACTS },
  delete_link_violation: { filter: 'deleteLinkViolationAct', in: CONFLICT_ACTS },
  clear_link_violations: { filter: 'clearLinkViolationsAct', in: CONFLICT_ACTS },
  list_duplicates: { filter: 'listDuplicatesAct', in: DUPLICATE_ACTS },
  merge_duplicate: { filter: 'mergeDuplicateAct', in: DUPLICATE_ACTS },
  dismiss_duplicate: { filter: 'dismissDuplicateAct', in: DUPLICATE_ACTS },
  reopen_duplicate: { filter: 'reopenDuplicateAct', in: DUPLICATE_ACTS },
  list_contradictions: { filter: 'listContradictionsAct', in: CONTRADICTION_ACTS },
  scan_contradictions: { filter: 'scanContradictionsAct', in: CONTRADICTION_ACTS },
  resolve_contradiction: { filter: 'resolveContradictionAct', in: CONTRADICTION_ACTS },
  dismiss_contradiction: { filter: 'dismissContradictionAct', in: CONTRADICTION_ACTS },
  reopen_contradiction: { filter: 'reopenContradictionAct', in: CONTRADICTION_ACTS },
};

/** The call graph of the server, built once, with every mounted route's handler registered as a root. */
let graph;
function callGraph() {
  if (graph) return graph;
  const index = moduleIndex(SERVER_CODE_ROOTS);
  const routes = new Map(mountedRoutes().map(r => [`${r.method} ${r.path}`, routeHandlerRoots(index, r)]));
  graph = { index, routes };
  return graph;
}

/**
 * Whether the handler rooted at `roots` reaches `key` (a `path:name`) by calls. `closures: true` because a route's handler is an inline
 * arrow inside its registration, which the walk of what a body does once would strip.
 */
const reaches = (roots, key) => reachableFrom(callGraph().index, roots, { closures: true }).has(key);

before(async () => {
  ({ TOOL_RIGHTS, ROUTE_RIGHTS } = await import('../../server/dist/auth/space-rights.js'));
  ({ ALL_TOOLS } = await import('../../server/dist/mcp/tools/index.js'));
  ({ effectiveRung } = await import('../../server/dist/auth/mint-cap.js'));
  ({ satisfies } = await import('../../server/dist/auth/required-rung.js'));
  ({ toolRightsRefusal } = await import('../../server/dist/mcp/tool-rights-guard.js'));
});

describe('TOOL_RIGHTS agrees with ROUTE_RIGHTS, row for row', () => {
  it('every area-scoped tool needs exactly what its route needs', () => {
    const byRoute = new Map(ROUTE_RIGHTS.map(r => [`${r.method} ${r.route}`, r]));
    const byTool = new Map(TOOL_RIGHTS.map(r => [r.tool, r]));
    const disagreements = [];

    for (const [, tool, route] of capabilityMap()) {
      if (!route) continue;                       // instance-level: no space, no area
      const expected = byRoute.get(route);
      if (!expected) continue;                    // not area-scoped (spaces/tokens/networks CRUD)
      const actual = byTool.get(tool);
      if (!actual) {
        /*
         * A tool with no row is governed by its `admin` flag, and for a CROSS-AREA tool that is the only
         * way it can be governed: `TOOL_RIGHTS` is one row per tool, so `delete_space_data` — which empties
         * knowledge collections AND the file-meta collection — has no single area to name.
         *
         * THE ASYMMETRY THIS LEAVES IS REAL AND IS NOT A ROW HERE. `admin: true` means INSTANCE admin,
         * while the routes need `<area>: admin` for ONE space — so a space administrator can empty their
         * own space over REST and cannot over MCP. `space-rights.ts` records these two doors as agreeing;
         * they agree on the WORD admin and not on its scope. Filed rather than fixed, because narrowing a
         * flag to a rung is a change to who can wipe a space.
         */
        const handler = ALL_TOOLS.find(t => t.name === tool);
        /*
         * THE THIRD WAY, for a route that scopes by ITERATING spaces (`F-34`, `network_peers`). The MCP guard
         * refuses a `TOOL_RIGHTS` tool that names no space — correctly, *cannot be checked is not passes* — so a
         * tool that lists across spaces cannot carry a row. It is priced instead by the SAME function its route
         * filters with, and this asserts both call it: one rule, one implementation, on both doors.
         */
        const iterating = ITERATES_IN_HANDLER[tool];
        if (expected.scope === 'iterates' && iterating) {
          const key = `${iterating.in}:${iterating.filter}`;
          assert.ok(callGraph().index.bodies.has(key), `${key} is not a function the call graph knows: re-anchor ITERATES_IN_HANDLER`);
          assert.ok(reaches([toolHandlerRoot(callGraph().index, tool)], key),
            `${tool}'s handler does not call ${iterating.filter}, the function its route ${route} is priced by`);
          const routeRoots = callGraph().routes.get(route);
          assert.ok(routeRoots, `${route} is not a mounted route`);
          assert.ok(reaches(routeRoots, key), `${route} does not call ${iterating.filter}, or the two doors can disagree`);
          continue;
        }
        assert.ok(handler?.admin || handler?.spaceAdmin,
          `${tool}: absent from TOOL_RIGHTS, and governed by neither flag — its route ${route} is `
          + 'area-scoped, so nothing prices it on the MCP door at all');
        continue;
      }
      if (actual.area !== expected.area || actual.needs !== expected.needs) {
        disagreements.push(
          `${tool}: holds ${actual.area}:${actual.needs}, route ${route} needs ${expected.area}:${expected.needs}`);
      }
    }
    assert.deepEqual(disagreements, [],
      'one capability priced differently depending on which door the caller picked');
  });

  it('names only tools that exist', () => {
    // A row for a renamed or deleted tool enforces nothing and reads like coverage.
    const live = new Set(ALL_TOOLS.map(t => t.name));
    const ghosts = TOOL_RIGHTS.filter(r => !live.has(r.tool)).map(r => r.tool);
    assert.deepEqual(ghosts, []);
  });

  it('covers every tool that takes a space', () => {
    // `spaceRequired` is the tool's own statement that it operates inside one space, so it is the honest
    // definition of "must be area-scoped" — independent of the map this file derives its rungs from, so
    // the two cannot be wrong together.
    const covered = new Set(TOOL_RIGHTS.map(r => r.tool));
    const uncovered = ALL_TOOLS
      // `spaceAdmin` governs too, and by the STRICTER question of the two: `admin` asks whether the
      // token administers the instance, `spaceAdmin` whether it administers the space in the call.
      .filter(t => t.spaceRequired && !covered.has(t.name) && !t.admin && !t.spaceAdmin)
      .map(t => t.name);
    assert.deepEqual(uncovered, [],
      'a space-scoped tool with no rights row is ungoverned on MCP');
  });
});

describe('the guard REFUSES and ALLOWS — behaviourally, not by reading the source', () => {
  // The first version of this block was a source grep, and it SURVIVED a mutation that made the refusal
  // unreachable (`if (false && !satisfies(...))`) — the strings it matched were still there. That is why the
  // decision was moved into a pure function: this now runs the code instead of reading it.
  const rights = over => ({ instanceAdmin: false, createSpaces: false, floor: 'none', perSpace: {}, ...over });

  it('refuses a delete the token only holds write-below-admin for', () => {
    // Nothing to refuse at `write`, since S-1 levelled single-record deletes DOWN to write.
    const r = rights({ perSpace: { general: { knowledge: 'read' } } });
    const refusal = toolRightsRefusal('delete_fact', r, 'general');
    assert.ok(refusal, 'read must not reach a delete');
    assert.match(refusal, /knowledge: write/, 'the refusal must name what was needed');
    assert.match(refusal, /holds knowledge: read/, 'and what the token actually holds');
  });

  it('allows the same call once the rung is there', () => {
    assert.equal(toolRightsRefusal('delete_fact', rights({ perSpace: { general: { knowledge: 'write' } } }), 'general'), null);
  });

  it('a grant in one space does not carry into another', () => {
    const r = rights({ perSpace: { general: { knowledge: 'admin' } } });
    assert.ok(toolRightsRefusal('save_fact', r, 'other'), 'a per-space grant is per space');
  });

  it('areas do not leak into each other', () => {
    // `files: admin` must not buy a knowledge write. Separate areas is the whole point of the matrix.
    const r = rights({ perSpace: { general: { files: 'admin' } } });
    assert.ok(toolRightsRefusal('save_fact', r, 'general'));
    assert.equal(toolRightsRefusal('write_file', r, 'general'), null);
  });

  it('does nothing for a tool with no row — and a tool that cannot be checked is not passed', () => {
    /*
     * HALF INVERTED by `Q-5`. This asserted both as *"deliberate pass-throughs"*, on the grounds that
     * *"OIDC records carry no matrix, and instance-level tools are governed by `instanceAdmin`"*. The second
     * clause is still true. The first stopped being true two releases ago — an OIDC session carries `rights`
     * as a REQUIRED field, derived per request from its claim mapping — so what it was describing as
     * deliberate had become the absent-means-permission hole the owner ruled out on 2026-09-05: *"no matrix
     * = refuse - no fallback no backwards compatibility anymore."*
     *
     * The two halves are kept in one case on purpose, because the ORDER between them is the whole fix: the
     * row lookup has to come first. Refusing on an absent matrix before it would have 403'd every
     * instance-level tool, which is the same mistake pointing the other way.
     */
    // The no-matrix half — refused for a rights-row tool, passed through for an instance-level one, which is
    // the ORDER — is asserted in `no-matrix-reaches-nothing-not-everything.test.js` (`Q-45.4`).
    assert.equal(toolRightsRefusal('list_spaces', rights({ floor: 'none' }), 'general'), null,
      'an instance-level tool has no rights row and is governed by `instanceAdmin` — still a pass-through');
    assert.ok(toolRightsRefusal('delete_fact', rights({ floor: 'none' }), ''),
      'a tool that needs an area rung cannot be checked without a space, and cannot-be-checked is not passes');
  });

  it('the dispatch RETURNS the refusal rather than computing and dropping it', () => {
    // A lens computed and discarded is this repo's signature defect — it happened on three routes at once.
    const src = dispatchSource();
    /*
     * `sid`, not the first named space, and that is the part worth asserting.
     *
     * The check used to run once against `rawSpaces[0]`. On a one-space call that is the same thing, which
     * is why it stood; on a three-space `recall` the token was authorised against one of the three and
     * read all three. It is inside the per-space loop now, so the rung is checked wherever the call reads.
     */
    assert.match(src, /const rightsRefusal = toolRightsRefusal\(name, rights, sid\);/);
    // TWO WINDOWS in one pattern, converted: the subject is the BRANCH, bounded by its own brace, and the
    // claim is that the refusal is RETURNED from inside it. Neither cap could tell "inside the branch" from
    // "160 characters after it" — and "computed and dropped" versus "computed and returned" is exactly that
    // distinction. It is also the defect the test's own comment names as this repo's signature.
    // The refusal is a row in the trail without saying so here: the dispatch records nothing, `auditedToolCall` writes the row at its one exit (Q-444).
    assert.match(src, /if \(rightsRefusal\) return refuse\(403, rightsRefusal\);/,
      'the refusal must be RETURNED, carrying its own text and a 403 for the door that has a status');
  });
});

describe('the rung comparison itself', () => {
  const rights = over => ({ instanceAdmin: false, createSpaces: false, floor: 'none', perSpace: {}, ...over });

  it('write does not satisfy admin, and admin satisfies write', () => {
    assert.equal(satisfies('write', 'admin'), false);
    assert.equal(satisfies('admin', 'write'), true);
    assert.equal(satisfies('read', 'write'), false);
    assert.equal(satisfies('write', 'read'), true);
  });

  it('a per-space grant is what the tool is measured against', () => {
    const r = rights({ perSpace: { general: { knowledge: 'write' } } });
    assert.equal(effectiveRung(r, 'general', 'knowledge'), 'write');
    // The S-1 case in one line: this is the token that could delete over MCP and not over REST.
    assert.equal(satisfies(effectiveRung(r, 'general', 'knowledge'), 'write'), true);
    assert.equal(satisfies(effectiveRung(r, 'general', 'knowledge'), 'admin'), false);
    // And it reaches nothing in a space it was not granted.
    assert.equal(satisfies(effectiveRung(r, 'other', 'knowledge'), 'read'), false);
  });
});
