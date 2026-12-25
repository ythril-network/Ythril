/**
 * What a foreign schema catalogue answered, for the two routes that pass it on (`schema-library.ts`).
 */
import { boundedJson } from '../util/bounded-read.js';

/**
 * Read a catalogue's answer: its status, and its body as JSON. A 200 whose body cannot be read throws: passed on without it, it would read as a
 * catalogue with no entries. A refusal is one by its status, so there a body nobody can read is `null`.
 */
export async function catalogAnswer(resp: Response): Promise<{ ok: boolean; status: number; body: unknown }> {
  const reading = boundedJson<unknown>(resp, 'schema library peer');
  return { ok: resp.ok, status: resp.status, body: resp.ok ? await reading : await reading.catch(() => null) };
}
