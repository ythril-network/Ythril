/**
 * What a foreign schema catalogue answered, for the two routes that pass it on (`schema-library.ts`).
 */
import { boundedJson } from '../util/bounded-read.js';
import { peerText } from '../util/log.js';
import { isPlainObject, ownValue } from '../util/plain-object.js';

/** The caller of a refused request reads this when the catalogue gave no reason of its own that can be passed on. */
const CATALOG_REFUSED = 'The catalog refused the request and gave no readable reason.';

/** What a route asks a catalogue for: its list, or one entry of it. */
export type CatalogField = 'entries' | 'entry';

/**
 * Read a catalogue's answer. A success is passed on as the one field that was asked for, so nothing else the catalogue sent reaches the caller; one
 * without that field throws: passed on, it would read as a catalogue with no entries. A refusal is one by its status, and carries the catalogue's own
 * reason as one bounded line, or {@link CATALOG_REFUSED}.
 */
export async function catalogAnswer(resp: Response, field: CatalogField): Promise<{ ok: boolean; status: number; body: object }> {
  const reading = boundedJson<unknown>(resp, 'schema library peer');
  if (!resp.ok) {
    const reason = ownValue(await reading.catch(() => null), 'error');
    return { ok: false, status: resp.status, body: { error: typeof reason === 'string' && reason !== '' ? peerText(reason) : CATALOG_REFUSED } };
  }
  const held = ownValue(await reading, field);
  if (field === 'entries' ? !Array.isArray(held) : !isPlainObject(held)) throw new Error(`the catalogue's answer carries no ${field}`);
  return { ok: true, status: resp.status, body: { [field]: held } };
}
