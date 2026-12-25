/**
 * How much of an answer from outside this instance reads, and the one loop that reads it.
 *
 * Asked by the readers of an answer (`bounded-read.ts`) and by the guarded fetch that takes an answer off its connection before a reader sees it
 * (`ssrfSafeFetch`). The limit has to hold where the bytes arrive, so both ask it here.
 *
 * It imports nothing, on purpose. `bounded-read.ts` knows the configured model keys and so stands above `ssrf.ts`, which could not import it.
 */

/**
 * Default ceiling for one upstream response body.
 *
 * 256 MiB: comfortably above a legitimate 50-page render at 600 DPI (the shipped `maxPages` default at the
 * schema's maximum quality), and far below anything that threatens the heap. Deliberately one generous number
 * rather than a per-caller guess — a cap tuned so tightly that it rejects real work would be reverted, and a
 * reverted cap protects nothing.
 *
 * `YTHRIL_MAX_UPSTREAM_RESPONSE_BYTES` raises or lowers it. An operator who has set `maxPages: 2000` at 600 DPI
 * genuinely needs more than this, and the error message says so rather than leaving them to guess.
 */
export const DEFAULT_MAX_UPSTREAM_RESPONSE_BYTES = 256 * 1024 * 1024;

export function maxUpstreamResponseBytes(): number {
  const raw = process.env['YTHRIL_MAX_UPSTREAM_RESPONSE_BYTES']?.trim();
  if (!raw) return DEFAULT_MAX_UPSTREAM_RESPONSE_BYTES;
  const n = Number(raw);
  // A malformed value must not silently remove the bound, so it falls back rather than becoming 0 or NaN.
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_MAX_UPSTREAM_RESPONSE_BYTES;
  return n;
}

/**
 * The refusal of a body past its ceiling, a class of its own so a caller that has a word for "too large" (a schema snapshot over its cap, `over_cap`)
 * tells it from a body that failed to parse or a connection that broke, without reading the message.
 */
export class ResponseTooLargeError extends Error {
  constructor(label: string, private readonly detail: string, private readonly maxBytes: number) {
    super(`${label} response ${detail} (max ${maxBytes} bytes). If this is legitimate, raise YTHRIL_MAX_UPSTREAM_RESPONSE_BYTES.`);
    this.name = 'ResponseTooLargeError';
  }

  /** The same refusal, named by the reader that knows what it asked for. */
  from(label: string): ResponseTooLargeError {
    return new ResponseTooLargeError(label, this.detail, this.maxBytes);
  }
}

/**
 * Read a response's body whole, or refuse it.
 *
 * Checks `content-length` first — a declared oversize body is refused without reading a byte — then streams and
 * aborts the moment the cap is passed. The `content-length` check is an optimisation, not the guard: it is
 * advisory and an upstream may omit or lie about it, which is why the streaming check exists regardless.
 *
 * A body that breaks off or times out throws what the connection said. It is never read as a shorter one.
 *
 * @param label  Named in the refusal, because "response too large" without a source is an unactionable log line.
 */
export async function readBounded(res: Response, label: string, maxBytes: number): Promise<Buffer> {
  const declared = res.headers.get('content-length');
  if (declared && Number(declared) > maxBytes) {
    await stopReading(res.body);
    throw new ResponseTooLargeError(label, `too large: ${declared} bytes`, maxBytes);
  }

  if (!res.body) {
    // Some runtimes buffer bodies and expose no stream. Fall back to text() with a post-hoc check — weaker,
    // because the allocation has already happened, but it is the only option and it still refuses to PARSE.
    const whole = Buffer.from(await res.text(), 'utf8');
    if (whole.byteLength > maxBytes) throw new ResponseTooLargeError(label, `exceeded ${maxBytes} bytes`, maxBytes);
    return whole;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { value, done } = await reader.read().catch((err: unknown) => {
      // The guarded fetch met the limit first and could not know what was asked for.
      throw err instanceof ResponseTooLargeError ? err.from(label) : err;
    });
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await stopReading(reader);
      throw new ResponseTooLargeError(label, `exceeded ${maxBytes} bytes`, maxBytes);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/** Cancel rather than drain: the point is to stop paying for bytes we have already decided to refuse. */
export async function stopReading(body: { cancel(): Promise<void> } | null): Promise<void> {
  try { await body?.cancel(); } catch { /* the connection is going away anyway */ }
}
