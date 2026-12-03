/**
 * The app starts, and the auth guard answers, when the browser blocks site storage (F-47).
 *
 * A reader who blocks site data gets a `window.localStorage` that throws from its getter. The start-up language read was
 * guarded, but `AuthService` read the stored token and the OIDC issuer key unguarded in its constructor, and the auth
 * interceptor constructs it for the first request of start-up (`/api/theme`): the app never started. The language initializer
 * alone cannot see that, so this spec runs the real initializers of `appConfig` and then the real `authGuard`, with the
 * storage throwing, and reads the same answer a reader without a session gets: sign in.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { ApplicationInitStatus } from '@angular/core';
import { ActivatedRouteSnapshot, Router, RouterStateSnapshot, UrlTree } from '@angular/router';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { appConfig } from '../app.config';
import { authGuard } from './auth.guard';
import { AuthService } from './auth.service';

const blocked = () => { throw new DOMException('denied', 'SecurityError'); };

function configure(): void {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({ providers: [...appConfig.providers, provideHttpClientTesting()] });
}

describe('start-up with site storage blocked', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
    localStorage.clear(); sessionStorage.clear();
    window.history.replaceState(null, '', '/');
  });

  it('the real initializers finish, and the auth guard sends a reader with no session to sign-in', async () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(blocked);
    vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(blocked);
    configure();
    const init = TestBed.inject(ApplicationInitStatus);
    // The theme initializer's request passes the auth interceptor, which constructs AuthService: the boot read happens here.
    for (const req of TestBed.inject(HttpTestingController).match('/api/theme')) req.flush({ cssUrl: null, allowedOrigins: [] });
    await init.donePromise;

    const verdict = await TestBed.runInInjectionContext(() =>
      authGuard({} as ActivatedRouteSnapshot, { url: '/brain' } as RouterStateSnapshot));
    expect(verdict instanceof UrlTree).toBe(true);
    expect(TestBed.inject(Router).serializeUrl(verdict as UrlTree)).toBe('/login');
    expect(TestBed.inject(AuthService).isAuthenticated()).toBe(false);
  });

  it('constructing AuthService alone does not throw', () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(blocked);
    configure();
    expect(() => TestBed.inject(AuthService)).not.toThrow();
  });

  it('a token sign-in keeps the token for the tab, and sign-out does not throw, when both storages throw', () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(blocked);
    vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(blocked);
    configure();
    const auth = TestBed.inject(AuthService);
    expect(() => auth.login('ythril_abc')).not.toThrow();
    expect(auth.isAuthenticated()).toBe(true);
    expect(auth.token()).toBe('ythril_abc');
    expect(() => auth.logout()).not.toThrow();
    expect(auth.isAuthenticated()).toBe(false);
  });

  it('an OIDC sign-in keeps the token for the tab, and sign-out does not throw, when both storages throw', async () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(blocked);
    vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(blocked);
    configure();
    const auth = TestBed.inject(AuthService);
    expect(() => auth.loginOidc('opaque', 'https://idp.example', 'cid', ['openid'], 'idt')).not.toThrow();
    expect(auth.token()).toBe('opaque');
    expect(() => auth.loginOidc('opaque2', 'https://idp.example', 'cid', ['openid'])).not.toThrow();
    // No stored issuer: a plain redirect to sign-in, no IdP call.
    expect(await auth.logoutOidc()).toBe(false);
    expect(auth.isAuthenticated()).toBe(false);
  });

  it('the OIDC callback with no kept round trip fails as a normal failed sign-in (an Error), not a storage exception', async () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(blocked);
    vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(blocked);
    configure();
    const auth = TestBed.inject(AuthService);
    await expect(auth.exchangeOidcCode('code', 'state')).rejects.toThrow(/OIDC state mismatch/);
  });

  it('the OIDC redirect starts, with nothing kept, when the session storage refuses', async () => {
    vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(blocked);
    configure();
    const auth = TestBed.inject(AuthService);
    const http = TestBed.inject(HttpTestingController);
    const started = auth.startOidcLogin({ enabled: true, issuerUrl: 'https://idp.example', clientId: 'cid' });
    http.expectOne('https://idp.example/.well-known/openid-configuration').flush({ authorization_endpoint: 'about:blank#idp' });
    // Past the storage writes the code reaches the redirect, which jsdom may refuse or ignore; only a storage exception matters.
    await started.catch((e: unknown) => { expect(String(e)).not.toMatch(/insecure|denied|SecurityError/); });
  });

  it('a working storage still gives the stored token', () => {
    localStorage.setItem('ythril_token', 'ythril_abc');
    configure();
    expect(TestBed.inject(AuthService).token()).toBe('ythril_abc');
  });
});
