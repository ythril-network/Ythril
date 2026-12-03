/**
 * The host's start-up values are read before the first navigation (F-47).
 *
 * `?help=` and `?embedded=` are read from the URL when their service is constructed. A root service is constructed when
 * something first injects it, and the first thing that did was a component; but the auth guard redirects to sign-in before
 * any component of the page exists, so the flag was gone with the URL before anyone read it (`?embedded=` had that defect
 * already). The app's initializers now construct EmbedService, HostMessagesService and HelpModeService, so the value is read,
 * and kept for the tab, before any navigation or component. This spec runs the real initializers of `appConfig`, changes the
 * URL as a redirect would, creates no component and injects none of the three services: what the tab keeps proves they read
 * the URL during start-up.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { ApplicationInitStatus } from '@angular/core';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { appConfig } from './app.config';

describe('appConfig initializers', () => {
  beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });
  afterEach(() => {
    TestBed.resetTestingModule();
    localStorage.clear(); sessionStorage.clear();
    window.history.replaceState(null, '', '/');
  });

  it('read ?help= and ?embedded= from the start-up URL before any component exists', async () => {
    window.history.replaceState(null, '', '/brain?embedded=1&help=shown');
    TestBed.resetTestingModule();
    // The HTTP testing backend stands in for the network only: ThemeService's initializer waits on /api/theme, answered here
    // with no theme, as a server with none configured answers.
    TestBed.configureTestingModule({ providers: [...appConfig.providers, provideHttpClientTesting()] });
    const init = TestBed.inject(ApplicationInitStatus);
    for (const req of TestBed.inject(HttpTestingController).match('/api/theme')) req.flush({ cssUrl: null, allowedOrigins: [] });
    await init.donePromise;
    // What the sign-in redirect does to the URL before the page's first component is created.
    window.history.replaceState(null, '', '/login?code=abc&state=xyz');

    expect(sessionStorage.getItem('ythril.embedded'), 'EmbedService read ?embedded=1 during start-up').toBe('1');
    expect(sessionStorage.getItem('ythril.help.host'), 'HelpModeService read ?help=shown during start-up').toBe('shown');
    expect(localStorage.getItem('ythril.help'), 'a host value is never the reader\'s choice').toBeNull();
  });
});
