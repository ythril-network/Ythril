/**
 * What a foreign schema catalogue is asked for, and what it answered, for the two routes that pass it on (`schema-library.ts`).
 */
import { boundedJson } from '../util/bounded-read.js';
import { peerText } from '../util/log.js';
import { isPlainObject, ownValue } from '../util/plain-object.js';

/** The caller of a refused request reads this when the catalogue gave no reason of its own that can be passed on. */
const CATALOG_REFUSED = 'The catalog refused the request and gave no readable reason.';

/** A request to a catalogue: its address, and the field its answer has to carry (the list, or one entry of it). */
export interface CatalogRequest { url: string; field: 'entries' | 'entry' }

/** The request for the list of the catalogue at `address`, or for its entry `entryName`. The address may name the public door itself, with a slash or without. */
export function catalogRequest(address: string, entryName?: string): CatalogRequest {
  const base = address.replace(/\/$/, '');
  const list = base.endsWith('/public') ? base : `${base}/public`;
  return entryName === undefined ? { url: list, field: 'entries' } : { url: `${list}/${encodeURIComponent(entryName)}`, field: 'entry' };
}

/**
 * Read a catalogue's answer. A success is passed on as the one field that was asked for, so nothing else the catalogue sent reaches the caller; one
 * without that field throws: passed on, it would read as a catalogue with no entries. A refusal is one by its status, and carries the catalogue's own
 * reason, its `error` and its `message`, each as one bounded line, or {@link CATALOG_REFUSED}.
 */
export async function catalogAnswer(resp: Response, field: CatalogRequest['field']): Promise<{ ok: boolean; status: number; body: object }> {
  const reading = boundedJson<unknown>(resp, 'schema library peer');
  if (!resp.ok) {
    const answer = await reading.catch(() => null);
    const said = (name: string): string | undefined => {
      const text = ownValue(answer, name);
      return typeof text === 'string' && text.trim() !== '' ? peerText(text) : undefined;
    };
    const message = said('message');
    return { ok: false, status: resp.status, body: { error: said('error') ?? message ?? CATALOG_REFUSED, ...(message !== undefined ? { message } : {}) } };
  }
  const held = ownValue(await reading, field);
  if (field === 'entries' ? !Array.isArray(held) : !isPlainObject(held)) throw new Error(`the catalogue's answer carries no ${field}`);
  return { ok: true, status: resp.status, body: { [field]: held } };
}
