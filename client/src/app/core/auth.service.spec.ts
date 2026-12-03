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

  it('a working storage still gives the stored token', () => {
    localStorage.setItem('ythril_token', 'ythril_abc');
    configure();
    expect(TestBed.inject(AuthService).token()).toBe('ythril_abc');
  });
});
