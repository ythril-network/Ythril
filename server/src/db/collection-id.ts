/**
 * The store's own id of a collection: a rename keeps it, and a collection that was dropped and made again under the same name has another one.
 *
 * It answers *"is what stands under this name still the collection I knew?"*, which neither the name nor the number of its documents can.
 */
import { getDb } from './mongo.js';

/** The id of the collection that stands under `name`, or `null` when none does. */
export async function collectionIdOf(name: string): Promise<string | null> {
  const [found] = await getDb().listCollections({ name }, { nameOnly: false }).toArray();
  return found ? String(found.info?.uuid) : null;
}
