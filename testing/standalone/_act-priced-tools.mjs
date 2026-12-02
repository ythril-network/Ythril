/**
 * The MCP tools priced by the ACT they call, and the proof a tool really calls it.
 *
 * ## Why a module
 *
 * A tool whose route scopes by ITERATING spaces cannot carry one `TOOL_RIGHTS` row (a row names one space and one rung), so it is priced by the
 * one act both doors run, which asks the rung in each space it walks. Two gates read that table: `mcp-tool-rights` (the tool and its route
 * each reach the act) and `check-i-privacy-no-cross-space-leak` (a tool that takes a `space` is asked the space question by a row or by its
 * act). The check was the second reader, and a second copy of the table is a table that drifts, so it is here, once.
 *
 * ## What counts as priced by an act
 *
 * Asserted BY THE CALL (bundle-20 M9): the tool's registered handler reaches the act in the call graph (`_call-graph.mjs`, resolved through
 * each module's own imports), never a regex over a file, which a comment, an import or a sibling handler naming the function would satisfy
 * while the handler itself called something else. {@link actPricedTools} returns only the tools whose handler does.
 */
import { reachableFrom, toolHandlerRoot } from './_call-graph.mjs';

const NETWORK_ACTS = 'server/src/networks/network-acts.ts';
const CONFLICT_ACTS = 'server/src/review/conflict-acts.ts';
const DUPLICATE_ACTS = 'server/src/review/duplicate-acts.ts';
const CONTRADICTION_ACTS = 'server/src/review/contradiction-acts.ts';

/** Tools whose route scopes by ITERATING spaces, priced by the one function both doors call: `filter` defined `in` that file. */
export const ITERATES_IN_HANDLER = {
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

/**
 * The tools whose registered handler reaches the act that prices them (`ITERATES_IN_HANDLER`), by calls through the call graph.
 *
 * @param {ReturnType<import('./_call-graph.mjs').moduleIndex>} index  the server's module index
 * @param {Record<string, { filter: string, in: string }>} [table]  the tools and their acts; the real table unless a test plants one
 * @returns {Set<string>} tool names
 */
export function actPricedTools(index, table = ITERATES_IN_HANDLER) {
  const out = new Set();
  for (const [tool, { filter, in: file }] of Object.entries(table)) {
    const key = `${file}:${filter}`;
    if (!index.bodies.has(key)) continue;
    if (reachableFrom(index, [toolHandlerRoot(index, tool)], { closures: true }).has(key)) out.add(tool);
  }
  return out;
}
