/**
 * `ythril:theme` keeps restyling Ythril when its listener moves (F-47).
 *
 * ThemeService had no spec. F-47 moves the window `message` listener into HostMessagesService, which ThemeService registers
 * `ythril:theme` on. These cases pin what the theme message does today so the move cannot change it: a same-origin message
 * sets CSS custom properties (and only those), a listed origin is heard once /api/theme has named it and not before, any
 * other origin is refused, and a message of another type restyles nothing.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ThemeService } from './theme.service';

const PORTAL = 'https://portal.example';
const OTHER = 'https://evil.example';

const post = (origin: string, data: unknown) => window.dispatchEvent(new MessageEvent('message', { origin, data }));
const prop = (name: string) => document.documentElement.style.getPropertyValue(name);

describe('ThemeService — runtime theme messages', () => {
  let http: HttpTestingController;
  let ready: Promise<void>;

  beforeEach(() => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    ready = TestBed.inject(ThemeService).init();
  });
  afterEach(() => {
    document.documentElement.removeAttribute('style');
    TestBed.resetTestingModule();
    localStorage.clear(); sessionStorage.clear();
  });

  const answer = async (allowedOrigins: string[]) => {
    http.expectOne('/api/theme').flush({ cssUrl: null, allowedOrigins });
    await ready;
  };

  it('a same-origin ythril:theme message sets its CSS custom properties, and nothing else', async () => {
    await answer([]);
    post(window.location.origin, { type: 'ythril:theme', tokens: { '--f47-primary': '#123456', display: 'none', '--f47-num': 7 } });
    expect(prop('--f47-primary')).toBe('#123456');
    expect(document.documentElement.style.display, 'a standard property is never set').toBe('');
    expect(prop('--f47-num'), 'a value that is not a string is ignored').toBe('');
  });

  it('a same-origin message is heard before /api/theme answers', () => {
    post(window.location.origin, { type: 'ythril:theme', tokens: { '--f47-early': 'red' } });
    expect(prop('--f47-early')).toBe('red');
    http.expectOne('/api/theme').flush({ cssUrl: null, allowedOrigins: [] });
  });

  it('a listed origin is refused until /api/theme names it, then heard', async () => {
    post(PORTAL, { type: 'ythril:theme', tokens: { '--f47-a': 'red' } });
    expect(prop('--f47-a'), 'fail-closed before the list is known').toBe('');
    await answer([PORTAL]);
    post(PORTAL, { type: 'ythril:theme', tokens: { '--f47-a': 'blue' } });
    expect(prop('--f47-a')).toBe('blue');
  });

  it('an unlisted or opaque origin restyles nothing', async () => {
    await answer([PORTAL]);
    post(OTHER, { type: 'ythril:theme', tokens: { '--f47-b': 'red' } });
    post('null', { type: 'ythril:theme', tokens: { '--f47-b': 'green' } });
    expect(prop('--f47-b')).toBe('');
  });

  // A change from before F-47: the old listener took any origin the operator listed, "null" included, and a sandboxed frame or
  // a file has that origin whatever it is. Every such sender shares it, so listing it trusted anyone; it is refused now.
  it('the opaque origin "null" restyles nothing, even when the operator listed it', async () => {
    await answer(['null', PORTAL]);
    post(PORTAL, { type: 'ythril:theme', tokens: { '--f47-d': 'blue' } });
    expect(prop('--f47-d'), 'the list is in force (the control)').toBe('blue');
    post('null', { type: 'ythril:theme', tokens: { '--f47-e': 'red' } });
    expect(prop('--f47-e')).toBe('');
  });

  it('a message of another type restyles nothing', async () => {
    await answer([]);
    post(window.location.origin, { type: 'ythril:help', tokens: { '--f47-c': 'red' }, state: 'shown' });
    expect(prop('--f47-c')).toBe('');
  });
});
