/**
 * `readStored`, `writeStored` and `removeStored` never throw (F-47).
 *
 * A browser with site data blocked throws from `localStorage` itself (the getter) or from each of its methods, and five hand
 * copies of a try/catch guarded that each their own way; `app.config.ts` read `lang` with no guard at all, so a reader who
 * blocks site data got a boot crash. One module answers "read, write or remove this key, or do nothing": a storage that is
 * missing or throws reads as null and swallows writes, never a crash, and a working one behaves as storage.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { readStored, writeStored, removeStored } from './guarded-storage';

const AREAS = ['local', 'session'] as const;
const storageProp = (area: 'local' | 'session') => (area === 'local' ? 'localStorage' : 'sessionStorage') as 'localStorage' | 'sessionStorage';
const nativeOf = (area: 'local' | 'session'): Storage => (area === 'local' ? localStorage : sessionStorage);

describe('guarded storage', () => {
  afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); sessionStorage.clear(); });

  for (const area of AREAS) {
    describe(`${area} area`, () => {
      it('a working storage keeps what is written, and forgets what is removed', () => {
        expect(readStored(area, 'f47.k')).toBeNull();
        writeStored(area, 'f47.k', 'v1');
        expect(readStored(area, 'f47.k')).toBe('v1');
        expect(nativeOf(area).getItem('f47.k'), 'it writes the browser storage itself').toBe('v1');
        removeStored(area, 'f47.k');
        expect(readStored(area, 'f47.k')).toBeNull();
        expect(nativeOf(area).getItem('f47.k')).toBeNull();
      });

      it('writes only its own area', () => {
        writeStored(area, 'f47.only', 'here');
        const other = area === 'local' ? sessionStorage : localStorage;
        expect(other.getItem('f47.only')).toBeNull();
      });

      it('a storage whose methods throw reads null and swallows writes and removes', () => {
        nativeOf(area).setItem('f47.k', 'kept');
        vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
        vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('blocked'); });
        expect(readStored(area, 'f47.k')).toBeNull();
        expect(() => writeStored(area, 'f47.k', 'v')).not.toThrow();
        expect(() => removeStored(area, 'f47.k')).not.toThrow();
      });

      it('a storage whose getter throws (site data blocked) reads null and swallows writes and removes', () => {
        vi.spyOn(window, storageProp(area), 'get').mockImplementation(() => { throw new DOMException('denied', 'SecurityError'); });
        expect(readStored(area, 'f47.k')).toBeNull();
        expect(() => writeStored(area, 'f47.k', 'v')).not.toThrow();
        expect(() => removeStored(area, 'f47.k')).not.toThrow();
      });

      it('a missing storage reads null and swallows writes and removes', () => {
        vi.spyOn(window, storageProp(area), 'get').mockReturnValue(undefined as unknown as Storage);
        expect(readStored(area, 'f47.k')).toBeNull();
        expect(() => writeStored(area, 'f47.k', 'v')).not.toThrow();
        expect(() => removeStored(area, 'f47.k')).not.toThrow();
      });
    });
  }
});
