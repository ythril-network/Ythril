/**
 * A token you READ must be a token you can WRITE back.
 *
 * ## What was reported
 *
 * `GET /api/tokens` returns the whole record minus the hash — twelve fields. `PATCH /api/tokens/:id`
 * accepted two, `name` and `rights`, and refused everything else by way of `.strict()`. So the ordinary
 * integration shape — read a token, change its name, send it back — answered 400 with "Unrecognized key(s)".
 *
 * The reporter's words: *"the shape you read is not the shape you may write, and nothing says which fields
 * are which."*
 *
 * ## Why neither obvious fix is right, and what the third one is
 *
 * **Strip them**, the way `id`/`hash`/`prefix` are stripped, and a body carrying another `peerInstanceId` beside
 * the name is silently dropped and answered **200** — an attempt to change a token that looks exactly like
 * one that worked.
 *
 * **Refuse them** and you have the report.
 *
 * The distinction both answers lose is ECHO versus CHANGE. The same value back is a round-trip: ignore it.
 * A different value is an attempt to edit through a field that no longer writes: refuse it, and name the
 * field that does. That needs the stored record, which is why it cannot live in the schema — a `.refine()`
 * sees only the body, and every check below is one a schema is structurally unable to make.
 *
 * Run: node --test testing/standalone/token-read-shape-round-trips.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

let ECHOABLE_FIELDS, isEcho;
before(async () => {
  ({ ECHOABLE_FIELDS, isEcho } = await import('../../server/dist/api/tokens.js'));
});

const strip = s => s.replace(/(^|[^:])\/\/.*$/gm, '$1').replace(/\/\*[\s\S]*?\*\//g, '');
const src = () => strip(readFileSync('server/src/api/tokens.ts', 'utf8'));

describe('every field the list route emits is answerable by the edit route', () => {
  it('covers the record, field for field — derived from the type, not hand-listed', () => {
    // The point of deriving: a field added to `TokenRecord` tomorrow appears in `GET` for free and would
    // silently go back to 400-ing the round-trip. Hand-listing the names here would keep passing.
    const types = strip(readFileSync('server/src/config/types.ts', 'utf8'));
    const body = types.slice(types.indexOf('export interface TokenRecord'));
    const fields = [...body.slice(0, body.indexOf('\n}')).matchAll(/^\s{2}(\w+)\??:/gm)].map(m => m[1]);
    assert.ok(fields.length >= 10, `parsed only ${fields.length} fields off TokenRecord — re-point this`);

    // `hash` never leaves the server; `id`/`prefix` are stripped; `name`, `rights` and `mfa` are the three the
    // route actually edits. Everything else must be echoable or the round-trip 400s on it.
    //
    // `mfa` joined the editable set rather than the echoable one: it was settable only while minting, which
    // meant changing a scheduler's second factor required revoking the token and minting a replacement —
    // rotating a secret to change a flag. Granting an exemption still costs a live TOTP code on the request,
    // pinned by `mfa-is-editable-and-still-guarded.test.js`.
    // `rateLimitPerMinute` joined the editable set for the same reason `mfa` did: a quota that could only be
    // set while minting would mean changing a client's budget required revoking its token and issuing a new
    // one — rotating a secret to change a number. It is a property of the token, so it is edited on the token.
    // `expiresAt` joined the editable set for the same reason (Q-122): ending or extending a token's life is an edit of the token.
    // `lastUsed` and `lastUsedIp` are stripped like `id`: each use of the token writes them, so the value read is seldom the value stored.
    assert.deepEqual(ECHOABLE_FIELDS.filter(f => ['lastUsed', 'lastUsedIp'].includes(f)), [], 'a token used since it was read would be refused');
    const accountedFor = new Set(['hash', 'id', 'prefix', 'lastUsed', 'lastUsedIp', 'name', 'rights', 'mfa', 'rateLimitPerMinute', 'expiresAt',
      ...ECHOABLE_FIELDS]);
    const orphans = fields.filter(f => !accountedFor.has(f));
    assert.deepEqual(orphans, [],
      `${orphans.join(', ')} are returned by GET and would be refused by PATCH — a token read back cannot `
      + 'be written back, which is the exact report this fixed');
  });

  it('the older scope fields are no echo: no answer carries them, so a body that does is refused by name', () => {
    // `a-token-answer-carries-rights-and-no-older-scope-field-db.test.js` drives the refusal; here only that the list
    // of what may be sent back does not take them in again.
    assert.deepEqual(ECHOABLE_FIELDS.filter(f => ['spaces', 'admin', 'readOnly'].includes(f)), []);
  });
});

describe('echo versus change', () => {
  it('the same value back is an echo, whatever the type', () => {
    assert.equal(isEcho('2026-08-01T00:00:00Z', '2026-08-01T00:00:00Z'), true);
    assert.equal(isEcho(null, null), true);
    assert.equal(isEcho(null, undefined), true, 'an unset field may be sent back as null');
  });

  it('a different value is a change', () => {
    assert.equal(isEcho('2026-08-02T00:00:00Z', '2026-08-01T00:00:00Z'), false);
    assert.equal(isEcho('peer-2', undefined), false);
    assert.equal(isEcho(null, 'peer-1'), false);
  });

  it('an absent boolean and an explicit false ARE the same token', () => {
    // `schemaLibrary` is omitted from the record when false, so a client that sends `false` back has changed nothing.
    assert.equal(isEcho(false, undefined), true);
    assert.equal(isEcho(true, undefined), false);
    assert.equal(isEcho(false, true), false);
  });

  it('a boolean sent for a field that holds text is a change', () => {
    assert.equal(isEcho(true, 'peer-1'), false);
  });
});

describe('the route wires it in the only order that works', () => {
  const patch = () => {
    const s = src();
    const i = s.indexOf("tokensRouter.patch('/:id'");
    return s.slice(i, s.indexOf('tokensRouter.post', i));
  };

  it('presence is read off the RAW body, not the parsed data', () => {
    // `z.unknown()` cannot tell an absent key from one explicitly set to `undefined`, and that is the
    // difference between "did not mention the field" and "sent it empty".
    assert.match(patch(), /hasOwnProperty\.call\(sentBody, f\)/,
      'reading presence off the parsed object cannot distinguish absent from undefined');
  });

  it('the change check runs BEFORE the nothing-to-change answer', () => {
    // Order is the message quality. A body of `{peerInstanceId: 'other'}` must say that the field is set when the token is
    // minted, not "provide name or rights" — the latter is true and tells the caller nothing about what they attempted.
    const b = patch();
    assert.ok(b.indexOf('attempted.length > 0') < b.indexOf("name === undefined && rights === undefined"),
      'the empty-body refusal would mask the useful one');
  });

  it('both answers come after the token is known to exist', () => {
    // Otherwise a PATCH to a nonexistent id reports on its BODY, which tells an unauthenticated prober that
    // the id was at least well-formed. 404 first.
    const b = patch();
    assert.ok(b.indexOf("res.status(404)") < b.indexOf('attempted.length > 0'),
      'a 400 about field shape must not precede the 404 for a token that is not there');
  });

  it('the echo fields are declared on the schema, so strictness still catches a MIS-SPELLING', () => {
    // The half that must not be lost: `.strict()` is what stops `spaceIds` from being accepted and dropped.
    // Widening the schema to `.passthrough()` would have fixed the round-trip and re-opened that.
    const s = src();
    const schema = s.slice(s.indexOf('const RenameTokenBody'), s.indexOf('tokensRouter.patch'));
    assert.match(schema, /\}\)\.strict\(\)/, 'the edit body must stay strict — a mis-spelled field is a silent no-op');
    assert.match(schema, /ECHOABLE_FIELDS\.map/,
      'the echo fields must be declared from the one list, not spelled again beside it');
  });
});
