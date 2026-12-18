/**
 * A spec's own write as a write request of its own (Q-961 S15 fix round 4, R5: the -db runner sets strict write-request mode).
 *
 * ## The question it answers
 *
 * "How does a spec that lands a stamped write itself (`withLandingStamp`), as a door would, make it inside a request?" A door opens the request of what it
 * answers; a spec that plays a door does the same, with this. A spec that tests the request, or strict mode, opens its own with `withWriteRequest`.
 *
 * ## What it prevents
 *
 * A spec whose setup or held write is refused by strict mode as "outside a write request", with the server's door as the suspect: the refusal is the guard
 * working, and the spec's stand-in door is the path that opens no request.
 */

/** Run `run` inside a write request of its own (`withWriteRequest` with `own: true`) and answer what it answers. */
export async function inOwnRequest(run) {
  const { withWriteRequest } = await import('../../server/dist/rdf/triple-index/write-request.js');
  return withWriteRequest(run, { own: true });
}

/**
 * `fn` as a door would call it: every call of the result runs in a write request of its own, answers what `fn` answers and throws what `fn` throws. For a spec
 * that calls a server write function (`upsertEdge`, `bulkWrite`, `callTool`) where a door calls it, so each call is one request as each REST or MCP request is.
 */
export function eachInOwnRequest(fn) {
  return (...args) => inOwnRequest(() => fn(...args));
}
