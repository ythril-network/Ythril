/**
 * The `ingest` sequence both doors run, from a request to a started run — so the REST route and the MCP tool
 * cannot differ in which space they check, which body they accept, or which refusals they make. Each door only
 * shapes the answer: REST as a status code, MCP as a tool result.
 *
 * The production wiring lives here too: the decision model, the writer, the NLP sidecar and the space's own entity
 * search for the extractor; the batch door for the write. Phase 0 probes the same functions the run will call, so
 * a refusal and a failure mid-run cannot disagree about whether a model is configured.
 *
 * The heavy-call rail is here too (`S-8`), and it is why `callerKey` is a required argument rather than middleware:
 * a run is minutes of model calls, the REST route had only the global limiter while the MCP tool was rate limited,
 * and a limit that each door mounts for itself is one door away from missing. It counts STARTED runs — after the
 * refusals, so a start refused before anything is paid for costs no slot.
 */
import { getConfig } from '../config/loader.js';
import { decide, decisionBackend } from './decide.js';
import { generate, generationBackend } from './generate.js';
import { isNlpAvailable, spansOf } from './conversation/nlp-client.js';
import { spaceEntitySearch } from './conversation/shortlist.js';
import { extractConversation } from './conversation/extract.js';
import { extractionGrowth, writeExtraction } from './conversation/write-extraction.js';
import { parseIngestRequest, ingestRefusals, spaceContextFrom, startIngest, transcriptOf, type IngestDeps, type IngestProbes, type IngestRequest } from './ingest.js';
import { ingestRuns, INGEST_BUSY, type IngestRun } from './ingest-runs.js';
import { holdsRung, rungRefusal } from '../auth/reachable-spaces.js';
import type { TokenRights } from '../config/rights-shape.js';
import { consumeHeavyToolCall, HEAVY_CALLS_PER_WINDOW } from '../rate-limit/heavy-tool.js';
import { growthTogether } from '../quota/record-growth.js';
import type { Growth } from '../quota/room-ledger.js';
import { holdRoom } from '../quota/space-room.js';
import { unknownSpaceAnswer } from '../spaces/unknown-space.js';

/** The refusal a caller over the rail gets, the same words on both doors. */
export const INGEST_RATE_LIMITED = `ingest is rate limited — at most ${HEAVY_CALLS_PER_WINDOW} runs a minute per token; try again shortly`;

export const INGEST_PROBES: IngestProbes = {
  decision: () => decisionBackend(),
  generation: () => generationBackend(),
  nlp: () => isNlpAvailable(),
};

function productionDeps(spaceId: string): IngestDeps {
  return {
    extract: (conversationId, source, vocabulary) => extractConversation(conversationId, source, vocabulary, {
      decide: (state, questions) => decide(decisionBackend(), state, questions),
      write: async (prompt) => (await generate(generationBackend(), prompt)).text,
      spans: (texts) => spansOf(texts),
      searchSpace: spaceEntitySearch(spaceId),
    }),
    write: (target, extraction, opts) => writeExtraction(target, extraction, opts),
  };
}

export type BeginIngest =
  | { status: 202; run: IngestRun }
  | { status: 400 | 403 | 404 | 410 | 429; error: string }
  | { status: 409; error: string; refusals: string[] };

/**
 * What a run brings, as far as it is known before a model is asked: an extraction all of it, a conversation its transcripts, and for its records as much
 * again as was said in it.
 */
function growthOfRun(spaceId: string, request: IngestRequest, opts: { claimType: string; transcripts: boolean }): Growth {
  if (request.extraction) return extractionGrowth(spaceId, request.extraction, opts);
  const sessions = [...transcriptOf(request.conversation!)].map(([date, text]) => ({ date, turns: [], text }));
  return growthTogether([
    { brain: sessions.reduce((bytes, s) => bytes + Buffer.byteLength(s.text, 'utf8'), 0) },
    extractionGrowth(spaceId, { conversationId: request.conversationId, sessions }, opts),
  ]);
}

/** @throws QuotaError when the space or the instance has no room for what the run would write: refused before a model is paid. */
export async function beginIngest(
  spaceId: string, body: unknown, rights: TokenRights | undefined,
  /** Who the rail counts against: the calling token's id, or its IP when it has none. */
  callerKey: string,
): Promise<BeginIngest> {
  const unknown = unknownSpaceAnswer(null, spaceId);
  if (unknown) return { status: unknown.status, error: unknown.body.error };
  // A run lands in the space the door named (a view never writes: the doors answer one as an unknown space). The grant of a START - write
  // on knowledge there - was judged by the door's guard; a missing matrix holds no rung, so it is refused here as well.
  if (!rights || !holdsRung(rights, spaceId, 'knowledge', 'write')) return { status: 403, error: rungRefusal('write', 'knowledge', spaceId) };
  const parsed = parseIngestRequest(body);
  if (!parsed.ok) return { status: 400, error: parsed.error };
  const ctx = spaceContextFrom(getConfig().spaces.find(s => s.id === spaceId)?.meta);
  const refusals = await ingestRefusals(parsed.request, ctx, INGEST_PROBES);
  if (refusals.length) {
    return { status: 409, error: `ingest cannot run into '${spaceId}': ${refusals.join('; ')}`, refusals };
  }
  // Before the rate limit, so a start refused for capacity costs the caller no slot.
  if (!ingestRuns.hasRoom()) return { status: 429, error: INGEST_BUSY };
  // Fails closed: no rights matrix means no second area, so no files.
  const transcripts = !!rights && holdsRung(rights, spaceId, 'files', 'write');
  // Given back at once: the write asks again, for what the run found (`writeExtraction`).
  (await holdRoom(spaceId, () => growthOfRun(spaceId, parsed.request, { claimType: ctx.claimType, transcripts }))).cancel();
  if (!consumeHeavyToolCall(callerKey)) return { status: 429, error: INGEST_RATE_LIMITED };
  return { status: 202, run: startIngest(spaceId, parsed.request, ctx, productionDeps(spaceId), { transcripts }) };
}

/**
 * A run, looked up under the spaces a read names: the space it was started in, or the members of the caller's own view.
 *
 * A READ, so a read-only token still reads its run. A run in a space the caller does not read is answered as no run, exactly as one in a
 * space that does not exist - the refusal is not told apart from "nothing there". `spaces` is what the door resolved (`readSpacesOfRequest`,
 * `readSpacesOfCall`), never a raw id.
 */
export function ingestStatus(spaces: readonly string[], runId: string): IngestRun | undefined {
  for (const spaceId of spaces) {
    const run = ingestRuns.get(spaceId, runId);
    if (run) return run;
  }
  return undefined;
}
