/**
 * Read, write or remove one key of the browser's local or session storage, or do nothing: never an exception (F-47).
 *
 * A private window or a browser with site data blocked throws from `window.localStorage` itself (the getter) or from each of
 * its methods, and some embeddings have no storage at all. Five sites each wrote their own try/catch, each a little
 * differently, and two wrote none: the sidebar's remembered state and the start-up language read crashed the page (the
 * latter the whole app's start) for a reader who blocks site data. This module is the one place the guard lives, so no
 * caller can forget it: a storage that is missing or throws reads as null and swallows writes and removes; a working one
 * behaves as storage. A preference that cannot be kept is still applied for the page's life by its caller.
 *
 * Every storage access in the client goes through here; `client-storage-goes-through-guarded-storage.test.js` refuses any
 * other, except the named exceptions in its allowlist.
 */

/** Which storage: `local` is kept in this browser, `session` for this tab. */
export type StorageArea = 'local' | 'session';

function storageOf(area: StorageArea): Storage | null {
  try {
    const s = area === 'local' ? window.localStorage : window.sessionStorage;
    return s ?? null;
  } catch { return null; }
}

/** The stored string, or null when the key is absent or the storage is missing or refuses. */
export function readStored(area: StorageArea, key: string): string | null {
  try { return storageOf(area)?.getItem(key) ?? null; } catch { return null; }
}

/** Store the value; a storage that is missing or refuses (blocked, full) keeps nothing, silently. */
export function writeStored(area: StorageArea, key: string, value: string): void {
  try { storageOf(area)?.setItem(key, value); } catch { /* not kept: the caller still applies it */ }
}

/** Forget the key; a storage that is missing or refuses does nothing. */
export function removeStored(area: StorageArea, key: string): void {
  try { storageOf(area)?.removeItem(key); } catch { /* nothing to forget where nothing is kept */ }
}
