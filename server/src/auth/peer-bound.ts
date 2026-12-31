/**
 * The peer a token is bound to: the one reader of a token record's `peerInstanceId`.
 *
 * ## What it prevents
 *
 * A peer token is a PEER's credential and every other token the operator's, and a door that reads the field itself decides which of the
 * two it is looking at. The field was read by hand at every door — the sync routes, the governance relay, the rights middleware, the
 * search fan-out, the tool dispatch — each correct while every site agreed on what counts as bound: a non-empty string. The first door
 * to read it slightly differently (an empty string taken for a peer, which is held with nobody) is a silent change of who is the operator.
 *
 * It takes the record structurally, whatever shape reached the door: an authenticated token off a request, the config's token row an
 * id resolves to, or an OIDC session built per request, which is bound to no peer. No record, or no usable value, is `undefined`:
 * an input carrying no information is the operator's own tooling, never a peer.
 *
 * It lives in `auth/` and imports nothing at run time, so the sync router, the governance relay and the tool dispatch can all reach it without
 * closing an import loop (the relay kept a local copy of its one line for that reason, and a gate held the two alike).
 */
import type { TokenRights } from '../config/rights-shape.js';

export function peerBoundTo(record: object | null | undefined): string | undefined {
  const peer = (record as { readonly peerInstanceId?: unknown } | null | undefined)?.peerInstanceId;
  return typeof peer === 'string' && peer ? peer : undefined;
}

/**
 * The refusal a token made for ONE purpose earns when it is asked to act as the operator: `undefined` when the token may, the words
 * to say when it may not. A peer-bound token (a peer's sync credential) and a schema-library token (a read of the public schema
 * library) each exist for a single door; an act that hands out new access — approving an AI connector at `/mcp-oauth/consent`,
 * minting a token at `POST /api/tokens` — would turn either into a general credential: the connector minted from a peer token's
 * consent carries the peer's rights matrix and NO peer binding, so every `peerBoundTo()` reader and every peer revocation takes it
 * for the operator's own tooling and it outlives the peer.
 *
 * One question, asked by both doors, so the two cannot disagree on what counts as special-purpose. The guards keep `schemaLibrary` out
 * of every other route (`resolveAuthTimed`), but the consent route authenticates a token pasted in its body and never passes through
 * one. `view-acts.ts` asks a narrower question ("may this own a view": peer-bound only) and keeps its own.
 *
 * @param act  What was attempted; the refusal says it cannot, and says what to do instead.
 */
export function specialPurposeApproverRefusal(
  record: object | null | undefined,
  act: 'approve a connector' | 'mint a token' = 'approve a connector',
): string | undefined {
  const special = peerBoundTo(record) !== undefined
    || (record as { readonly schemaLibrary?: unknown } | null | undefined)?.schemaLibrary === true;
  if (!special) return undefined;
  const remedy = act === 'approve a connector' ? 'Paste your own access token.' : 'Use your own access token.';
  return `This token is made for one purpose (a peer's sync or the schema library) and cannot ${act}. ${remedy}`;
}

/**
 * The refusal of rights for a library access token: `undefined` when they give it nothing, or the token is none. Such a token reads the
 * published library only, so no door that writes its rights (the mint and the edit) gives it instance administration, a floor, a grant on a
 * space or space administration.
 */
export function libraryTokenRightsRefusal(schemaLibrary: boolean | undefined, rights: TokenRights | undefined): string | undefined {
  if (!schemaLibrary || !rights) return undefined;
  const gives = rights.instanceAdmin || rights.floor || Object.keys(rights.perSpace ?? {}).length > 0
    || rights.spaceAdmin?.floor || rights.spaceAdmin?.spaces.length;
  return gives ? 'A schemaLibrary token cannot have admin or space access' : undefined;
}

/**
 * The tools a peer-bound token may not call: the user doors that store a file as THIS instance's own upload.
 *
 * ONE named set, here and nowhere else. `write_file`, `import_rdf` and `import_schema_rdf` (their REST routes ask this same function) are among the members today.
 * Since Q-244 a peer-bound token does not reach a tool at all: token resolution refuses it on every route but the sync doors
 * (`auth/peer-doors.ts`), `/mcp` and the REST tool doors included. This set stays as the tool layer's own answer, so a caller that reaches the
 * dispatch by another way still meets it.
 */
const PEER_REFUSED_TOOLS: ReadonlyMap<string, string> = new Map([
  // bundle-270 second review U2: the RDF import registers a space act, which stops the transfers of its space, and a request a peer's token made is one of them: its connection was destroyed with no answer.
  ['import_rdf', 'writes records as this instance\'s own and holds the space as an act, and this token is bound to a peer (a sync credential), which delivers records through the sync door only'],
  // Q-754: the schema-from-RDF door writes this instance's own schema; a peer's schema arrives through the sync door and the network's rounds.
  ['import_schema_rdf', 'writes this instance\'s own schema of a space, and this token is bound to a peer (a sync credential), whose schema arrives through the sync door and the network\'s rounds only'],
  ['write_file', 'stores a file as this instance\'s own upload, and this token is bound to a peer (a sync credential), which delivers files through the sync door only'],
  // bundle-255: the client file change feed lists deleted paths for the feed window; a peer reads deletions as file tombstones on its own protocol.
  ['file_changes', 'is the client file change feed, and this token is bound to a peer (a sync credential), which reads deletions as file tombstones through the sync door'],
  // bundle-20 M3: the review queues are this instance's own judgements of what sync and the scanners found; a peer's token reviews nothing here.
  ...[
    'list_conflicts', 'get_conflict', 'resolve_conflict', 'bulk_resolve_conflicts', 'list_link_violations', 'delete_link_violation', 'clear_link_violations',
    'list_duplicates', 'merge_duplicate', 'dismiss_duplicate', 'reopen_duplicate',
    'list_contradictions', 'scan_contradictions', 'resolve_contradiction', 'dismiss_contradiction', 'reopen_contradiction',
  ].map((tool): [string, string] => [tool, 'reads or changes this instance\'s own review queue, and this token is bound to a peer (a sync credential), which reviews nothing on this instance']),
]);

/**
 * The refusal a peer-bound token earns when it calls a tool: `undefined` when it may, the words to say when it may not.
 *
 * ## The question it answers, and what it prevents
 *
 * "May the peer this token is bound to call this tool?" A peer token is a SYNC credential: the peer delivers arrivals through `/api/sync/*`
 * and the byte door and calls no tool. `write_file` stored a file as this instance's own upload (authored here, announced, its metadata the
 * caller's) for a token that was only ever meant to deliver arrivals. The dispatch (`callTool`) and the listing (`toolIsVisible`, what
 * `tools/list` is built from) both ask this one function, so the list never offers a tool the dispatcher refuses, and an operator's token
 * (`peerId` undefined) is never asked.
 *
 * @param peerId  The peer the calling token is bound to, as {@link peerBoundTo} read it; `undefined` for any other token.
 */
export function peerTokenToolRefusal(peerId: string | undefined, toolName: string): string | undefined {
  const why = PEER_REFUSED_TOOLS.get(toolName);
  if (peerId === undefined || why === undefined) return undefined;
  return `Tool '${toolName}' ${why}. Use an operator token.`;
}
