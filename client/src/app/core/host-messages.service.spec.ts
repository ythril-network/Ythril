/**
 * The one window `message` listener, and who it trusts (F-47).
 *
 * A page Ythril is embedded in steers it by postMessage (`ythril:theme`, and now `ythril:help`). Each listener checked the
 * sender itself; with a second message type that check would be written twice. HostMessagesService owns the listener and the
 * trust rule: a message is heard when it comes from Ythril's own origin, or from an origin the operator listed for embedding.
 * An opaque origin (`"null"`: a sandboxed frame, a file) and every other origin are refused. Until the list arrives from
 * /api/theme it is empty, so only same-origin is heard (fail-closed); the list is read live, so a later list counts for later
 * messages. A trusted message reaches only the handler registered for its `type`.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { HostMessagesService, isTrustedHostMessage } from './host-messages.service';

const SELF = 'https://ythril.example';
const PORTAL = 'https://portal.example';
const OTHER = 'https://evil.example';

const ev = (origin: string, data: unknown = { type: 't' }) => new MessageEvent('message', { origin, data });

describe('isTrustedHostMessage', () => {
  const rows: Array<[string, string, readonly string[], string, boolean]> = [
    ['same origin, empty list', SELF, [], SELF, true],
    ['same origin, other origins listed', SELF, [PORTAL], SELF, true],
    ['a listed origin', PORTAL, [PORTAL], SELF, true],
    ['a listed origin among several', PORTAL, [OTHER + ':8443', PORTAL], SELF, true],
    ['an unlisted origin', OTHER, [PORTAL], SELF, false],
    ['any other origin while the list is empty', PORTAL, [], SELF, false],
    ['an origin that only starts like a listed one', PORTAL + '.evil.example', [PORTAL], SELF, false],
    ['a listed origin on another port', PORTAL + ':8080', [PORTAL], SELF, false],
    ['the opaque origin "null"', 'null', [PORTAL], SELF, false],
    ['the opaque origin "null", even when listed', 'null', ['null'], SELF, false],
    ['the opaque origin "null", even when Ythril itself is opaque', 'null', [], 'null', false],
    ['an empty origin', '', [PORTAL], SELF, false],
  ];
  for (const [name, origin, list, self, expected] of rows) {
    it(`${name} → ${expected ? 'trusted' : 'refused'}`, () => {
      expect(isTrustedHostMessage(ev(origin), list, self)).toBe(expected);
    });
  }

  it('without a self origin, the window\'s own origin is the same origin', () => {
    expect(isTrustedHostMessage(ev(window.location.origin), [])).toBe(true);
    expect(isTrustedHostMessage(ev(OTHER), [])).toBe(false);
  });
});

describe('HostMessagesService', () => {
  let got: Record<string, Array<Record<string, unknown>>>;
  let svc: HostMessagesService;
  const post = (origin: string, data: unknown) => window.dispatchEvent(new MessageEvent('message', { origin, data }));

  beforeEach(() => {
    TestBed.resetTestingModule();
    svc = TestBed.inject(HostMessagesService);
    got = { a: [], b: [] };
    svc.on('f47:a', (d) => got['a']!.push(d));
    svc.on('f47:b', (d) => got['b']!.push(d));
  });
  afterEach(() => { TestBed.resetTestingModule(); localStorage.clear(); sessionStorage.clear(); });

  it('a trusted message reaches the handler of its type, and only that one', () => {
    post(window.location.origin, { type: 'f47:a', n: 1 });
    expect(got['a']).toEqual([{ type: 'f47:a', n: 1 }]);
    expect(got['b']).toEqual([]);
  });

  it('a message of no registered type, or with no object data, reaches no handler', () => {
    post(window.location.origin, { type: 'f47:c' });
    post(window.location.origin, 'f47:a');
    post(window.location.origin, null);
    post(window.location.origin, { n: 1 });
    expect(got).toEqual({ a: [], b: [] });
  });

  it('an untrusted message reaches no handler', () => {
    post(OTHER, { type: 'f47:a' });
    post('null', { type: 'f47:b' });
    expect(got).toEqual({ a: [], b: [] });
  });

  it('a second registration of a type replaces the first', () => {
    const second: Array<Record<string, unknown>> = [];
    svc.on('f47:a', (d) => second.push(d));
    post(window.location.origin, { type: 'f47:a', n: 1 });
    expect(second, 'the later handler hears it').toEqual([{ type: 'f47:a', n: 1 }]);
    expect(got['a'], 'the earlier one no longer does').toEqual([]);
  });

  it('after the injector is destroyed no handler hears a message', () => {
    post(window.location.origin, { type: 'f47:a', n: 1 });
    expect(got['a'], 'heard while alive (the control)').toEqual([{ type: 'f47:a', n: 1 }]);
    TestBed.resetTestingModule();
    post(window.location.origin, { type: 'f47:a', n: 2 });
    post(window.location.origin, { type: 'f47:b', n: 3 });
    expect(got['a']).toEqual([{ type: 'f47:a', n: 1 }]);
    expect(got['b']).toEqual([]);
  });

  it('a listed origin is refused before the list arrives, heard after, and refused again once the list drops it', () => {
    post(PORTAL, { type: 'f47:a', n: 1 });
    expect(got['a'], 'fail-closed until the operator\'s list is known').toEqual([]);
    svc.setAllowedOrigins([PORTAL]);
    post(PORTAL, { type: 'f47:a', n: 2 });
    post(OTHER, { type: 'f47:a', n: 3 });
    expect(got['a']).toEqual([{ type: 'f47:a', n: 2 }]);
    svc.setAllowedOrigins([]);
    post(PORTAL, { type: 'f47:a', n: 4 });
    expect(got['a'], 'the list is read live for every message').toEqual([{ type: 'f47:a', n: 2 }]);
  });
});
