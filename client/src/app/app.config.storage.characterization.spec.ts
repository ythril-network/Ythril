/**
 * Characterization (F-47): the start-up language initializer in `appConfig` and its read of `localStorage['lang']`, as it is
 * before F-47 moves the app's storage access onto a shared guarded module.
 *
 * The initializer is taken out of `appConfig.providers` (the APP_INITIALIZER whose dependency is TranslocoService) and run
 * against a stand-in TranslocoService, so what is pinned is exactly what that factory does with each stored value. Unlike the
 * other storage sites, this read had NO guard: a store that threw made the initializer throw, and Angular failed the
 * application's start-up with it. That case was pinned as surprising, and F-47 turned it into the default language.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { APP_INITIALIZER } from '@angular/core';
import { TranslocoService } from '@jsverse/transloco';
import { Subject } from 'rxjs';
import { appConfig } from './app.config';

interface FactoryProvider { provide: unknown; useFactory: (...deps: unknown[]) => () => unknown; deps?: unknown[] }

function languageInitializer(): (transloco: unknown) => () => unknown {
  const found = (appConfig.providers as unknown[]).filter((p): p is FactoryProvider =>
    !!p && typeof p === 'object' && (p as FactoryProvider).provide === APP_INITIALIZER
    && Array.isArray((p as FactoryProvider).deps) && (p as FactoryProvider).deps!.includes(TranslocoService));
  expect(found, 'exactly one initializer depends on TranslocoService').toHaveLength(1);
  return found[0].useFactory;
}

function run() {
  const changes = new Subject<string>();
  let active = 'en';
  const transloco = {
    setActiveLang: vi.fn((lang: string) => { active = lang; }),
    getActiveLang: () => active,
    langChanges$: changes,
  };
  const start = () => languageInitializer()(transloco)();
  return { transloco, changes, start };
}

describe('appConfig language initializer storage, as it is before F-47', () => {
  beforeEach(() => { localStorage.removeItem('lang'); document.documentElement.lang = ''; });
  afterEach(() => { vi.restoreAllMocks(); localStorage.removeItem('lang'); document.documentElement.lang = ''; });

  it('nothing stored: the active language is left alone and <html lang> is set to it', () => {
    const { transloco, start } = run();
    start();
    expect(transloco.setActiveLang).not.toHaveBeenCalled();
    expect(document.documentElement.lang).toBe('en');
  });

  it('a stored supported language (en, de, pl) is made active and written to <html lang>', () => {
    for (const lang of ['de', 'pl', 'en']) {
      localStorage.setItem('lang', lang);
      const { transloco, start } = run();
      start();
      expect(transloco.setActiveLang, lang).toHaveBeenCalledWith(lang);
      expect(document.documentElement.lang).toBe(lang);
    }
  });

  it('a stored value it does not expect (another language, another case, padding, empty) is ignored', () => {
    for (const stored of ['fr', 'DE', ' de', 'de-DE', '']) {
      localStorage.setItem('lang', stored);
      const { transloco, start } = run();
      start();
      expect(transloco.setActiveLang, JSON.stringify(stored)).not.toHaveBeenCalled();
      expect(document.documentElement.lang).toBe('en');
    }
  });

  it('every later language change is written to <html lang>; the initializer itself writes nothing to storage', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const { changes, start } = run();
    start();
    changes.next('pl');
    expect(document.documentElement.lang).toBe('pl');
    expect(setItem).not.toHaveBeenCalled();
  });

  // F-47 fixed the case pinned here as a surprising throw: the read now goes through guarded storage.
  it('a store that throws on read does not throw: the start-up language falls back to the default', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    const { transloco, start } = run();
    expect(() => start()).not.toThrow();
    expect(transloco.setActiveLang).not.toHaveBeenCalled();
    expect(document.documentElement.lang, '<html lang> is the active, default language').toBe('en');
  });
});
