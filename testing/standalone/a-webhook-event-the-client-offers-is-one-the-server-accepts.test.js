/**
 * Every webhook event the Settings page offers is one the server accepts, and every event the server emits can be
 * picked there.
 *
 * The client kept its own list (`WEBHOOK_EVENT_GROUPS` in `client/src/app/core/webhook.types.ts`) for the picker. When
 * the knowledge type `memory` became `fact` in 5.0 (`A-2`), the server's event names moved to `fact.*` and the
 * client's did not: the page went on offering `memory.created`, `memory.updated` and `memory.deleted`, and the server
 * refused every subscription that ticked one with "Invalid event type" — from 5.0.0 until 5.4.0, on the one control
 * an operator uses to subscribe to fact events at all.
 *
 * Since Q-149 the picker reads the server's catalogue (`GET /api/admin/webhooks/events`), so the client holds no list of
 * events that could drift: this gate holds that no such list comes back, that the picker's source of events is that
 * route, and that the client's event type names exactly the server's events (`ALL_WEBHOOK_EVENTS`, the catalogue's ids,
 * `test.ping` included: the catalogue offers it like every other event).
 *
 * Run: node --test testing/standalone/a-webhook-event-the-client-offers-is-one-the-server-accepts.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { trackedSources, REPO_ROOT } from './_sources.mjs';
import { stripComments } from './_strip-comments.mjs';

let ALL_WEBHOOK_EVENTS;
before(async () => { ({ ALL_WEBHOOK_EVENTS } = await import('../../server/dist/webhooks/types.js')); });

const TYPES = 'client/src/app/core/webhook.types.ts';
/** Comments out (the shared stripper), so a docblock that names an event or the old list is not read as code. */
const code = (path) => stripComments(readFileSync(join(REPO_ROOT, path), 'utf8'));
/** The tracked client sources, specs out: the product's own code. */
const clientSources = () => trackedSources(['client/src/app'], { specs: false });

function clientType() {
  const m = /export type WebhookEventType =([^;]+);/.exec(code(TYPES));
  assert.ok(m, 'WebhookEventType is gone from webhook.types.ts — re-point this gate');
  return [...m[1].matchAll(/'([^']+)'/g)].map(x => x[1]);
}

/** Client sources (not specs) that hold an array literal of two or more quoted event ids: a hand-kept event list. */
function handKeptLists() {
  const files = clientSources();
  const ids = [...ALL_WEBHOOK_EVENTS].map(e => e.replace(/[.]/g, '\\.')).join('|');
  const list = new RegExp(`\\[\\s*'(?:${ids})'\\s*,\\s*'(?:${ids})'`);
  return files.filter(f => list.test(code(f)));
}

describe('the webhook picker and the server agree on event names', () => {
  it('the client holds no list of events of its own: the picker reads the server catalogue', () => {
    assert.doesNotMatch(code(TYPES), /WEBHOOK_EVENT_GROUPS/, 'webhook.types.ts still keeps an event list beside the server catalogue');
    assert.deepEqual(handKeptLists(), [], 'a client source keeps a list of event ids the catalogue should give it');
    const fetches = clientSources().filter(f => code(f).includes("'/api/admin/webhooks/events'"));
    assert.ok(fetches.length > 0, 'no client source asks GET /api/admin/webhooks/events: the picker has no source of events');
  });

  it('flags a planted hand-kept list', () => {
    const [a, b] = [...ALL_WEBHOOK_EVENTS];
    const ids = [...ALL_WEBHOOK_EVENTS].map(e => e.replace(/[.]/g, '\\.')).join('|');
    assert.match(`const X = ['${a}', '${b}'];`, new RegExp(`\\[\\s*'(?:${ids})'\\s*,\\s*'(?:${ids})'`));
  });

  it('the client type names the same events the server does', () => {
    assert.deepEqual([...new Set(clientType())].sort(), [...ALL_WEBHOOK_EVENTS].sort());
  });
});
