import type { ToolHandler } from './types.js';
import { space_schema_layersTool, space_set_network_precedenceTool } from './schema-layers.js';
import { space_schema_versionsTool } from './schema-versions.js';
import { space_schema_rdfTool } from './schema-rdf.js';
import { import_schema_rdfTool } from './schema-rdf-import.js';
import { export_rdfTool } from './rdf.js';
import { sparql_queryTool } from './sparql.js';
import { sparql_updateTool } from './sparql-update.js';
import { import_rdfTool, import_rdf_statusTool } from './rdf-import.js';
import { space_schema_convertTool, space_schema_conversionTool } from './schema-convert.js';
import { list_unconvertedTool, dismiss_unconvertedTool, dismiss_unconverted_shownTool } from './unconverted.js';
import { list_spacesTool, space_statsTool, space_metaTool, update_spaceTool, space_renameTool, schema_updateTool, save_spaceTool, delete_space_dataTool , list_tokensTool } from './spaces.js';
import { entity_type_statsTool } from './entity-type-stats.js';
import { save_factTool, update_factTool, delete_factTool } from './fact.js';
import { recallTool, find_similarTool } from './search.js';
import { read_spillTool } from './read-spill.js';
import { queryTool } from './filter.js';
import { save_bulkTool } from './bulk.js';
import { ingestTool, ingest_statusTool } from './ingest.js';
import { graph_mergeTool, save_entityTool, update_entityTool, delete_entityTool } from './entity.js';
import { save_edgeTool, graph_traverseTool, update_edgeTool, delete_edgeTool } from './edge.js';
import { save_linkTool, delete_linkTool } from './link.js';
import { delete_entity_previewTool } from './entity-cascade.js';
import { save_chronoTool, update_chronoTool, delete_chronoTool } from './chrono.js';
import { read_fileTool, write_fileTool, update_file_metaTool, list_dirTool, delete_fileTool, create_dirTool, move_fileTool, retry_embed_fileTool } from './file.js';
import { file_changesTool } from './file-changes.js';
import { network_peersTool, network_syncTool } from './sync.js';
import { network_member_admitTool, network_member_signing_keyTool, network_reparent_selfTool, network_member_adoptTool, network_member_revert_parentTool } from './network-topology.js';
import { network_join_remoteTool, network_join_by_keyTool, network_member_addTool, network_member_removeTool, network_introduction_acceptTool } from './network-join.js';
import { network_getTool, network_createTool, network_updateTool, network_leaveTool, network_add_spaceTool, network_pending_spaceTool, network_votesTool, network_voteTool, network_vote_outcomesTool, network_sync_historyTool, network_change_notesTool, network_rereadTool, network_inviteTool, network_forkTool } from './networks.js';
import { file_stamp_reportTool } from './file-stamp-report.js';
import { schema_validateTool } from './schema-validate.js';
import { helpTool } from './help.js';
import { view_listTool, view_getTool, view_createTool, view_updateTool, view_deleteTool, view_copyTool, view_orphansTool, view_claimTool, view_purge_retiredTool, view_migrationTool } from './views.js';
import { list_embed_jobsTool, retry_embed_recordTool, retry_embed_mediaTool, space_reindexTool, space_reembedTool } from './embed.js';
import { space_rdf_rebuildTool, space_rdf_indexTool } from './rdf-index.js';
import { list_forksTool, resolve_forkTool } from './forks.js';
import { list_conflictsTool, get_conflictTool, resolve_conflictTool, bulk_resolve_conflictsTool, list_link_violationsTool, delete_link_violationTool, clear_link_violationsTool } from './conflicts.js';
import { list_duplicatesTool, merge_duplicateTool, dismiss_duplicateTool, reopen_duplicateTool } from './duplicates.js';
import { list_contradictionsTool, scan_contradictionsTool, resolve_contradictionTool, dismiss_contradictionTool, reopen_contradictionTool } from './contradictions.js';

export type { ToolHandler, ToolContext, ToolResult, ToolSchemas } from './types.js';

/**
 * The MCP tool registry - the single source of truth.
 *
 * `tools/list`, the read-only gate, the admin gate and the space-required gate are
 * ALL derived from these entries, so adding a tool means adding it here and nowhere
 * else. Order is preserved so `tools/list` stays stable.
 */
export const ALL_TOOLS: ToolHandler[] = [
  helpTool,
  list_spacesTool,
  save_factTool,
  recallTool,
  find_similarTool,
  read_spillTool,
  graph_mergeTool,
  update_factTool,
  delete_factTool,
  space_statsTool,
  entity_type_statsTool,
  space_metaTool,
  space_schema_layersTool,
  space_set_network_precedenceTool,
  space_schema_versionsTool,
  space_schema_rdfTool,
  import_schema_rdfTool,
  export_rdfTool,
  sparql_queryTool,
  sparql_updateTool,
  import_rdfTool,
  import_rdf_statusTool,
  space_schema_convertTool,
  space_schema_conversionTool,
  list_unconvertedTool,
  dismiss_unconvertedTool,
  dismiss_unconverted_shownTool,
  queryTool,
  save_entityTool,
  save_edgeTool,
  graph_traverseTool,
  update_entityTool,
  update_edgeTool,
  // The three deletes an agent could not reach: REST has deleted all four record types since it existed,
  // MCP had `delete_fact` alone, so the only way to remove one edge was to wipe the whole space.
  delete_entityTool,
  delete_edgeTool,
  save_linkTool,
  delete_linkTool,
  delete_entity_previewTool,
  save_chronoTool,
  update_chronoTool,
  delete_chronoTool,
  read_fileTool,
  write_fileTool,
  update_file_metaTool,
  list_dirTool,
  file_changesTool,
  delete_fileTool,
  retry_embed_fileTool,
  file_stamp_reportTool,
  create_dirTool,
  move_fileTool,
  update_spaceTool,
  space_renameTool,
  schema_updateTool,
  schema_validateTool,
  save_spaceTool,
  space_reindexTool,
  space_reembedTool,
  space_rdf_rebuildTool,
  space_rdf_indexTool,
  delete_space_dataTool,
  list_tokensTool,
  save_bulkTool,
  ingestTool,
  ingest_statusTool,
  network_peersTool,
  network_syncTool,
  network_getTool,
  network_createTool,
  network_updateTool,
  network_leaveTool,
  network_add_spaceTool,
  network_pending_spaceTool,
  network_votesTool,
  network_voteTool,
  network_vote_outcomesTool,
  network_sync_historyTool,
  network_change_notesTool,
  network_rereadTool,
  network_inviteTool,
  network_forkTool,
  network_join_remoteTool,
  network_join_by_keyTool,
  network_member_addTool,
  network_member_removeTool,
  network_introduction_acceptTool,
  network_member_admitTool,
  network_member_signing_keyTool,
  network_reparent_selfTool,
  network_member_adoptTool,
  network_member_revert_parentTool,
  list_embed_jobsTool,
  retry_embed_recordTool,
  retry_embed_mediaTool,
  // Review's forks (bundle-81): two versions of one fact at one version, listed and resolved.
  list_forksTool,
  resolve_forkTool,
  // Review's three queues (bundle-20: Q-86, Q-1041, Q-1042): each tool translates the act its REST route runs. No `scan_duplicates`: D-95.
  list_conflictsTool,
  get_conflictTool,
  resolve_conflictTool,
  bulk_resolve_conflictsTool,
  list_link_violationsTool,
  delete_link_violationTool,
  clear_link_violationsTool,
  list_duplicatesTool,
  merge_duplicateTool,
  dismiss_duplicateTool,
  reopen_duplicateTool,
  list_contradictionsTool,
  scan_contradictionsTool,
  resolve_contradictionTool,
  dismiss_contradictionTool,
  reopen_contradictionTool,
  // Personal views (Q-531): the caller's own, and the instance admin's three doors beside them.
  view_listTool,
  view_getTool,
  view_createTool,
  view_updateTool,
  view_deleteTool,
  view_copyTool,
  view_orphansTool,
  view_claimTool,
  view_purge_retiredTool,
  view_migrationTool,
];

export const TOOLS_BY_NAME: ReadonlyMap<string, ToolHandler> =
  new Map(ALL_TOOLS.map(t => [t.name, t]));
