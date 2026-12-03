/**
 * `?embedded=1` survives a sign-in round trip in the same tab, and nothing else.
 *
 * A sign-in inside the frame is a NEW document whose query is `code` and `state`; the flag was read from the URL
 * only, so the topbar and Sign out came back after the first sign-in (reported by the portal team, 2026-09-26).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { EmbedService } from './embed.service';

function boot(search: string): boolean {
  window.history.replaceState(null, '', `/brain${search}`);
  TestBed.resetTestingModule();
  return TestBed.inject(EmbedService).embedded();
}

describe('EmbedService', () => {
  beforeEach(() => sessionStorage.clear());

  it('reads the flag from the URL', () => {
    expect(boot('?embedded=1')).toBe(true);
    expect(boot('?embedded=0')).toBe(false);
  });

  it('keeps it across a new document in the same tab — the sign-in callback carries only code and state', () => {
    expect(boot('?embedded=1')).toBe(true);
    expect(boot('?code=abc&state=xyz')).toBe(true);
  });

  it('a tab that never carried the flag stays the full shell', () => {
    expect(boot('?code=abc&state=xyz')).toBe(false);
  });

  it('an explicit ?embedded=0 clears what the tab remembered', () => {
    boot('?embedded=1');
    expect(boot('?embedded=0')).toBe(false);
    expect(boot('')).toBe(false);
  });
});

/**
 * Characterization (F-47): what the tab's remembered flag does in every storage case today, pinned before the guarded reads and
 * writes move onto a shared module. Only the exact string '1' counts as remembered; storage that throws on any call, or a
 * `sessionStorage` that cannot even be reached, is never an exception on the page.
 */
describe('EmbedService storage, as it is before F-47', () => {
  beforeEach(() => sessionStorage.clear());
  afterEach(() => { vi.restoreAllMocks(); sessionStorage.clear(); window.history.replaceState(null, '', '/'); });

  it('the URL words are case-blind: TRUE and yes embed and are remembered as "1"; No clears', () => {
    expect(boot('?embedded=TRUE')).toBe(true);
    expect(sessionStorage.getItem('ythril.embedded')).toBe('1');
    expect(boot('?embedded=No')).toBe(false);
    expect(sessionStorage.getItem('ythril.embedded')).toBeNull();
    expect(boot('?embedded=yes')).toBe(true);
  });

  it('a URL value it does not know is as if absent: the remembered flag answers, and is neither written nor cleared', () => {
    expect(boot('?embedded=maybe')).toBe(false);
    expect(sessionStorage.getItem('ythril.embedded')).toBeNull();
    sessionStorage.setItem('ythril.embedded', '1');
    expect(boot('?embedded=maybe')).toBe(true);
    expect(sessionStorage.getItem('ythril.embedded')).toBe('1');
  });

  it('only the exact stored string "1" is remembered: "true", "yes", "01" and "" are not', () => {
    for (const stored of ['true', 'yes', '01', '']) {
      sessionStorage.setItem('ythril.embedded', stored);
      expect(boot(''), `stored ${JSON.stringify(stored)}`).toBe(false);
    }
  });

  it('storage that throws on read answers "not embedded", never an exception', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(boot('?code=abc')).toBe(false);
  });

  it('storage that throws on write still embeds from the URL; it is just not remembered', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(boot('?embedded=1')).toBe(true);
    vi.restoreAllMocks();
    expect(boot('')).toBe(false);
  });

  it('storage that throws on remove still answers false for ?embedded=0, and the old flag stays stored', () => {
    sessionStorage.setItem('ythril.embedded', '1');
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(boot('?embedded=0')).toBe(false);
    vi.restoreAllMocks();
    // Surprising, but today's behaviour: the clear failed, so the next document without the flag is embedded again.
    expect(boot('')).toBe(true);
  });

  it('a sessionStorage that cannot be reached (its getter throws) still reads the URL, and is otherwise "not embedded"', () => {
    vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => { throw new Error('SecurityError'); });
    expect(boot('?embedded=1')).toBe(true);
    expect(boot('?embedded=0')).toBe(false);
    expect(boot('')).toBe(false);
  });
});
