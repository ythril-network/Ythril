/**
 * What a foreign schema catalogue answered, for the two routes that pass it on (`schema-library.ts`).
 */
import { boundedJson } from '../util/bounded-read.js';

/** The caller of a refused request reads this when the catalogue gave no reason of its own that can be passed on. */
const CATALOG_REFUSED = 'The catalog refused the request and gave no readable reason.';

/**
 * Read a catalogue's answer: its status, and its body, which is always a JSON object. A 200 with anything else throws: passed on, it would read as a
 * catalogue with no entries. A refusal is one by its status, so there such a body becomes {@link CATALOG_REFUSED}.
 */
export async function catalogAnswer(resp: Response): Promise<{ ok: boolean; status: number; body: object }> {
  const reading = boundedJson<unknown>(resp, 'schema library peer');
  const body = resp.ok ? await reading : await reading.catch(() => null);
  if (typeof body === 'object' && body !== null && !Array.isArray(body)) return { ok: resp.ok, status: resp.status, body };
  if (resp.ok) throw new Error('the catalogue answered with JSON that is no object');
  return { ok: false, status: resp.status, body: { error: CATALOG_REFUSED } };
}
