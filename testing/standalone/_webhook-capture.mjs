/**
 * Catch every webhook body the dispatcher sends, through its first-delivery seam, for the tests that ask what an event carries (Q-147).
 *
 * ## The question it answers
 *
 * *"Which events did the code path raise, and what was in each?"* A delivery is an outbound request the SSRF guard refuses to send to
 * anything a test could listen on, so the body is read where the dispatcher hands it to `deliver` (`setFirstDeliveryDepsForTest`), after
 * the real match against a real subscription in the harness database. Nothing of the dispatcher is replaced but the socket.
 *
 * ## The guards a hand-written copy drops
 *
 * - **The subscription has an EMPTY events list**, so it matches every event: a case that sees an event proves "empty means every event"
 *   for it, and a case that sees none is not explained by a filter.
 * - **Absence is read after a positive twin** ({@link CaptureRig.settle}): a `test.ping`-free twin event is emitted after the step and waited
 *   for; the limiter starts one subscription's deliveries in the order they were offered and the seam records a body when its delivery
 *   STARTS, so an event the step raised would be recorded before the twin.
 * - **`hold()` parks every delivery until `release()`**, to show a caller does not wait on delivery; `stop()` releases and restores production.
 */
import { waitFor } from '../_shared/wait-for.mjs';

/**
 * @param {{ dispatcher: object, store: object }} mods the built `webhooks/dispatcher.js` and `webhooks/store.js`
 * @returns {Promise<CaptureRig>}
 */
export async function captureWebhooks({ dispatcher, store }) {
  const sub = await store.createWebhook({ url: 'https://capture.ythril-test.invalid/hook', secret: 'capture-secret' });
  const bodies = [];
  let parked = null;
  let twins = 0;
  dispatcher.setFirstDeliveryDepsForTest({
    async deliver(s, body, event, spaceId, deliveryId) {
      bodies.push(JSON.parse(body));
      if (parked) await parked.p;
      return { id: deliveryId, webhookId: s.id, event, spaceId, timestamp: new Date().toISOString(), responseStatus: 204, latencyMs: 1, success: true };
    },
  });
  return {
    sub: sub.id,
    bodies,
    /** The bodies of `event`, in the order their deliveries started. */
    of: (event) => bodies.filter(b => b.event === event),
    /** Wait until `n` bodies of `event` were delivered. */
    async seen(event, n = 1) {
      await waitFor(() => bodies.filter(b => b.event === event).length >= n, 15_000, 10,
        () => `${bodies.filter(b => b.event === event).length} of ${n} ${event} deliveries; seen: ${bodies.map(b => b.event).join(', ') || 'none'}`,
        { what: `${n} ${event}` });
      return bodies.filter(b => b.event === event);
    },
    /** Emit a positive twin and wait for it: every event raised before it has had its delivery started. */
    async settle(spaceId) {
      const tag = `twin-${++twins}`;
      dispatcher.emitWebhookEvent({ event: 'fact.created', spaceId, entry: { _id: tag } });
      await waitFor(() => bodies.some(b => b.event === 'fact.created' && b.entry?._id === tag), 15_000, 10, `the twin ${tag} was never delivered`, { what: tag });
    },
    hold() { let release; parked = { p: new Promise(r => { release = r; }), release }; },
    release() { parked?.release(); parked = null; },
    async stop() {
      parked?.release(); parked = null;
      dispatcher.setFirstDeliveryDepsForTest(null);
      await store.deleteWebhook(sub.id).catch(() => {});
    },
  };
}

/**
 * Assert the envelope every network event carries: the catalogue's four fields for its id, `network` as given, and no `spaceId`.
 * `row` is the catalogue's own row for the event, read by the caller from the built module.
 */
export function networkEnvelope(assert, body, row, network) {
  assert.deepEqual(
    { group: body.group, displayName: body.displayName, description: body.description, kind: body.kind },
    { group: row.group, displayName: row.displayName, description: row.description, kind: row.kind },
    `${body.event}: the envelope's catalogue fields`,
  );
  assert.deepEqual(body.network, network, `${body.event}: the envelope's network`);
  assert.equal('spaceId' in body, false, `${body.event}: a network event carries a spaceId (${JSON.stringify(body.spaceId)})`);
  assert.match(body.timestamp, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, `${body.event}: timestamp`);
}
