/**
 * Whether the explanations behind the "?" buttons start open, app-wide (F-47).
 *
 * Three layers, highest first: the reader's own choice (localStorage `ythril.help`, kept in this browser), the value the page
 * Ythril is embedded in gave this tab (sessionStorage `ythril.help.host`, from `?help=` or an `ythril:help` message), closed.
 * The owner's decision (2026-12-03): the reader wins; the host only sets the starting value for a reader who never chose. So
 * a host value never writes the reader's key, `default` from the host clears the host value, and a value that is not exactly
 * `shown`, `hidden` or `default` changes nothing at all.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { HelpModeService, parseHelpState, type HelpState } from './help-mode.service';

const PREF_KEY = 'ythril.help';
const HOST_KEY = 'ythril.help.host';
const OTHER = 'https://evil.example';

function boot(search = ''): HelpModeService {
  window.history.replaceState(null, '', `/brain${search}`);
  TestBed.resetTestingModule();
  return TestBed.inject(HelpModeService);
}
const post = (state: unknown, origin = window.location.origin) =>
  window.dispatchEvent(new MessageEvent('message', { origin, data: { type: 'ythril:help', state } }));

describe('parseHelpState', () => {
  const exact: Array<[string, HelpState | 'default']> = [['shown', 'shown'], ['hidden', 'hidden'], ['default', 'default']];
  for (const [input, out] of exact) it(`"${input}" → ${out}`, () => expect(parseHelpState(input)).toBe(out));

  const junk: unknown[] = ['Shown', 'SHOWN', 'Hidden', 'DEFAULT', ' shown', 'shown ', 'show', 'open', 'closed', '', 'true', 'false',
    '1', '0', 'null', 1, 0, true, false, null, undefined, {}, ['shown'], { state: 'shown' }];
  for (const input of junk) it(`${JSON.stringify(input) ?? 'undefined'} → null`, () => expect(parseHelpState(input)).toBeNull());
});

describe('HelpModeService', () => {
  beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });
  afterEach(() => {
    TestBed.resetTestingModule();
    localStorage.clear(); sessionStorage.clear();
    window.history.replaceState(null, '', '/');
  });

  describe('layer order: the reader beats the host, the host beats closed', () => {
    const prefs: Array<HelpState | null> = ['shown', 'hidden', null];
    const hosts: Array<HelpState | null> = ['shown', 'hidden', null];
    for (const pref of prefs) {
      for (const host of hosts) {
        const expected = pref !== null ? pref === 'shown' : host === 'shown';
        it(`reader ${pref ?? 'no choice'} × host ${host ?? 'none'} → ${expected ? 'open' : 'closed'}`, () => {
          if (pref !== null) localStorage.setItem(PREF_KEY, pref);
          const svc = boot(host !== null ? `?help=${host}` : '');
          expect(svc.preference()).toBe(pref);
          expect(svc.hostValue()).toBe(host);
          expect(svc.openByDefault()).toBe(expected);
        });
      }
    }

    it('the same order holds when the values change after construction', () => {
      const svc = boot();
      expect(svc.openByDefault()).toBe(false);
      post('shown');
      expect(svc.openByDefault()).toBe(true);
      svc.setPreference('hidden');
      expect(svc.openByDefault(), 'the reader beats the host').toBe(false);
      post('shown');
      expect(svc.openByDefault(), 'a later host value still loses to the reader').toBe(false);
      svc.setPreference(null);
      expect(svc.openByDefault(), 'no choice: the host value applies again').toBe(true);
    });
  });

  describe('the reader\'s choice', () => {
    it('setPreference writes ythril.help, and setPreference(null) removes it', () => {
      const svc = boot();
      svc.setPreference('shown');
      expect(svc.preference()).toBe('shown');
      expect(localStorage.getItem(PREF_KEY)).toBe('shown');
      svc.setPreference('hidden');
      expect(localStorage.getItem(PREF_KEY)).toBe('hidden');
      svc.setPreference(null);
      expect(svc.preference()).toBeNull();
      expect(localStorage.getItem(PREF_KEY)).toBeNull();
    });

    it('a stored value that is not exactly shown or hidden is no choice', () => {
      for (const stored of ['default', 'SHOWN', 'yes', '']) {
        localStorage.setItem(PREF_KEY, stored);
        expect(boot().preference(), JSON.stringify(stored)).toBeNull();
      }
    });
  });

  describe('the host value from ?help=', () => {
    it('?help=shown at construction sets the host value and remembers it for the tab', () => {
      const svc = boot('?help=shown');
      expect(svc.hostValue()).toBe('shown');
      expect(sessionStorage.getItem(HOST_KEY)).toBe('shown');
    });

    it('the tab keeps it across a new document whose URL has no ?help= (a sign-in round trip)', () => {
      boot('?help=hidden');
      expect(boot('?code=abc&state=xyz').hostValue()).toBe('hidden');
    });

    it('the URL is read once: a later URL change does not move the value', () => {
      const svc = boot('?help=shown');
      window.history.replaceState(null, '', '/brain?help=hidden');
      expect(svc.hostValue()).toBe('shown');
    });

    it('?help=default clears the host value the tab held', () => {
      sessionStorage.setItem(HOST_KEY, 'shown');
      const svc = boot('?help=default');
      expect(svc.hostValue()).toBeNull();
      expect(sessionStorage.getItem(HOST_KEY)).toBeNull();
    });

    it('a junk ?help= value changes nothing', () => {
      for (const junk of ['SHOWN', '1', 'open', '']) {
        sessionStorage.setItem(HOST_KEY, 'hidden');
        const svc = boot(`?help=${junk}`);
        expect(svc.hostValue(), junk).toBe('hidden');
        expect(sessionStorage.getItem(HOST_KEY), junk).toBe('hidden');
      }
    });

    it('never writes the reader\'s key', () => {
      boot('?help=shown');
      boot('?help=hidden');
      boot('?help=default');
      expect(localStorage.getItem(PREF_KEY)).toBeNull();
    });
  });

  describe('the host value from an ythril:help message', () => {
    it('a same-origin message sets the host value for the tab', () => {
      const svc = boot();
      post('hidden');
      expect(svc.hostValue()).toBe('hidden');
      expect(sessionStorage.getItem(HOST_KEY)).toBe('hidden');
      post('shown');
      expect(svc.hostValue()).toBe('shown');
      expect(sessionStorage.getItem(HOST_KEY)).toBe('shown');
    });

    it('a default message clears it', () => {
      const svc = boot('?help=shown');
      post('default');
      expect(svc.hostValue()).toBeNull();
      expect(sessionStorage.getItem(HOST_KEY)).toBeNull();
      expect(svc.openByDefault()).toBe(false);
    });

    it('a junk state changes nothing', () => {
      const svc = boot('?help=shown');
      for (const junk of ['Hidden', 'closed', 0, false, null, undefined, { state: 'hidden' }]) post(junk);
      expect(svc.hostValue()).toBe('shown');
      expect(sessionStorage.getItem(HOST_KEY)).toBe('shown');
    });

    it('a message from an unlisted origin changes nothing', () => {
      const svc = boot('?help=shown');
      post('hidden', OTHER);
      post('hidden', 'null');
      expect(svc.hostValue()).toBe('shown');
    });

    it('never writes the reader\'s key', () => {
      boot();
      post('shown');
      post('hidden');
      post('default');
      expect(localStorage.getItem(PREF_KEY)).toBeNull();
    });
  });
});
