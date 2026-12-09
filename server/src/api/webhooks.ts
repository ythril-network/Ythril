/**
 * Webhook management API — CRUD for webhook subscriptions.
 *
 * Route prefix: /api/admin/webhooks
 *
 * Authentication: requireAdmin (PAT Bearer token with admin flag)
 */

import { Router, type Response } from 'express';
import { z } from 'zod';
import { requireAdminMfa } from '../auth/middleware.js';
import { globalRateLimit } from '../rate-limit/middleware.js';
import { isSsrfSafeUrl } from '../util/ssrf.js';
import {
  listWebhooks,
  getWebhook,
  getWebhookFull,
  createWebhook,
  updateWebhook,
  deleteWebhook,
  listDeliveries,
  webhookDeliveryStats,
} from '../webhooks/store.js';
import { deliverToWebhook, testPingPayload } from '../webhooks/dispatcher.js';
import { ALL_WEBHOOK_EVENTS } from '../webhooks/types.js';
import type { WebhookEventType, WebhookSubscription } from '../webhooks/types.js';
import { WEBHOOK_EVENT_CATALOGUE, WEBHOOK_EVENT_GROUPS } from '../webhooks/event-catalogue.js';
import { getConfig } from '../config/loader.js';
import { log, peerText, refusalOfParse } from '../util/log.js';
import { holdInBackground } from '../util/background-work.js';
import { MAX_NETWORK_IDS, MAX_SPACE_IDS } from '../util/request-bounds.js';
import { parseLimit } from '../util/pagination.js';
import { sendCaughtFailure } from './send-failure.js';

export const webhooksRouter = Router();

// All routes require admin token + MFA (matches other admin endpoints)
webhooksRouter.use(globalRateLimit, requireAdminMfa);

// ── Validation schemas ──────────────────────────────────────────────────────

export const CreateBody = z.object({
  url: z.string().url()
    .refine(u => u.startsWith('https://'), { message: 'Webhook URL must use HTTPS' })
    .refine(u => isSsrfSafeUrl(u), { message: 'Webhook URL must not target private or reserved IP ranges' }),
  secret: z.string().min(8, 'Secret must be at least 8 characters'),
  spaces: z.array(z.string().min(1)).max(MAX_SPACE_IDS).optional(),
  networks: z.array(z.string().min(1)).max(MAX_NETWORK_IDS).optional(),
  events: z.array(z.string().refine(e => ALL_WEBHOOK_EVENTS.has(e), { message: 'Invalid event type' })).max(ALL_WEBHOOK_EVENTS.size).optional(),
  enabled: z.boolean().optional(),
});

export const UpdateBody = z.object({
  url: z.string().url()
    .refine(u => u.startsWith('https://'), { message: 'Webhook URL must use HTTPS' })
    .refine(u => isSsrfSafeUrl(u), { message: 'Webhook URL must not target private or reserved IP ranges' })
    .optional(),
  secret: z.string().min(8, 'Secret must be at least 8 characters').optional(),
  spaces: z.array(z.string().min(1)).max(MAX_SPACE_IDS).optional(),
  networks: z.array(z.string().min(1)).max(MAX_NETWORK_IDS).optional(),
  events: z.array(z.string().refine(e => ALL_WEBHOOK_EVENTS.has(e), { message: 'Invalid event type' })).max(ALL_WEBHOOK_EVENTS.size).optional(),
  enabled: z.boolean().optional(),
});

/** The parse issue of one id the instance does not know, shaped as zod's so the refusal is `refusalOfParse`'s one body. */
interface UnknownIdIssue { code: 'custom'; path: (string | number)[]; message: string }

/** The two id lists a create or update body may carry. */
type IdLists = { spaces?: string[] | undefined; networks?: string[] | undefined };

/**
 * The body parsed by `schema` with every id it names known (Q-148, design question 8), or null after answering `400` with
 * `refusalOfParse`'s one `{ error, issues }` body: a malformed body and an unknown id are refused alike, so an unknown space id and an
 * unknown network id share one shape, each issue naming its field, index and id. An id `held` already holds is kept: a network this
 * instance has left stays stored (its own-leave event still names it), and an edit that resends the stored list passes.
 */
function parsedWithKnownIds<S extends z.ZodType<IdLists>>(
  res: Response, schema: S, body: unknown, held?: Pick<WebhookSubscription, 'spaces' | 'networks'>,
): z.output<S> | null {
  const parsed = schema.safeParse(body);
  const data = parsed.success ? withoutRepeatsOfHeldIds(parsed.data, held) : null;
  const refusal = parsed.success ? refusalOfUnknownIds(data as IdLists, held) : refusalOfParse(parsed.error);
  if (data && refusal === null) return data;
  res.status(400).json(refusal);
  return null;
}

/**
 * `body` with a repeat of an id `held` holds dropped, first occurrence kept. An older release stored a list as it was sent, a repeat included,
 * and the page resends the stored list on every edit: refusing the repeat made such a subscription unsavable, and the id it repeats is
 * one the subscription already holds, so it is the stored list that is tidied, never the edit that is refused. A repeat of an id the
 * subscription does not hold is still the caller's mistake (`unknownIdIssues`).
 */
function withoutRepeatsOfHeldIds<B extends IdLists>(body: B, held?: Pick<WebhookSubscription, 'spaces' | 'networks'>): B {
  if (!held) return body;
  const out: IdLists = { ...body };
  for (const field of ['spaces', 'networks'] as const) {
    const list = body[field];
    if (!list) continue;
    const holds = new Set(held[field] ?? []);
    const seen = new Set<string>();
    out[field] = list.filter(id => {
      if (!holds.has(id)) return true;
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  }
  return out as B;
}

/** `refusalOfParse`'s body for the ids of `body` this instance does not know and `held` does not hold, or that a list names twice, or null when there are none. */
function refusalOfUnknownIds(body: IdLists, held?: Pick<WebhookSubscription, 'spaces' | 'networks'>): ReturnType<typeof refusalOfParse> | null {
  const issues = unknownIdIssues(body, held);
  return issues.length === 0 ? null : refusalOfParse({ issues });
}

function unknownIdIssues(body: IdLists, held?: Pick<WebhookSubscription, 'spaces' | 'networks'>): UnknownIdIssue[] {
  const config = getConfig();
  const known = { spaces: new Set(config.spaces.map(s => s.id)), networks: new Set(config.networks.map(n => n.id)) };
  const noun = { spaces: 'space', networks: 'network' } as const;
  const issues: UnknownIdIssue[] = [];
  for (const field of ['spaces', 'networks'] as const) {
    const seen = new Set<string>();
    // The id goes in as it came: `refusalOfParse` renders every message once, escaped and cut, and a first pass here would be cut a second time.
    (body[field] ?? []).forEach((id, i) => {
      if (seen.has(id)) issues.push({ code: 'custom', path: [field, i], message: `${id} is named twice in ${field}` });
      else if (!known[field].has(id) && !(held?.[field] ?? []).includes(id)) {
        issues.push({ code: 'custom', path: [field, i], message: `${id} is not a ${noun[field]} this instance knows` });
      }
      seen.add(id);
    });
  }
  return issues;
}

// ── GET /api/admin/webhooks — list all subscriptions ────────────────────────

webhooksRouter.get('/', async (_req, res) => {
  try {
    const webhooks = await listWebhooks();
    res.json({ webhooks });
  } catch (err) {
    sendCaughtFailure(res, `GET /api/admin/webhooks`, err);
  }
});

// ── GET /api/admin/webhooks/events — the event catalogue (Q-147) ───────────
// Before `/:id`, which would read `events` as a subscription id. The catalogue is the one list: the client's picker and the guide read it.

webhooksRouter.get('/events', (_req, res) => {
  res.json({ groups: WEBHOOK_EVENT_GROUPS, events: WEBHOOK_EVENT_CATALOGUE });
});

// ── GET /api/admin/webhooks/stats — the last day of attempts per event (Q-149) ──
// Before `/:id`, like `/events`. One answer for the whole page: per subscription, its events' attempts in the window and its latest attempt.

webhooksRouter.get('/stats', async (_req, res) => {
  try {
    const ids = (await listWebhooks()).map(w => w.id);
    res.json({ webhooks: await webhookDeliveryStats(ids) });
  } catch (err) {
    sendCaughtFailure(res, `GET /api/admin/webhooks/stats`, err);
  }
});

// ── GET /api/admin/webhooks/:id — subscription detail ───────────────────────

webhooksRouter.get('/:id', async (req, res) => {
  try {
    const webhook = await getWebhook(req.params['id'] as string);
    if (!webhook) {
      res.status(404).json({ error: 'Webhook not found' });
      return;
    }
    res.json(webhook);
  } catch (err) {
    sendCaughtFailure(res, `GET /api/admin/webhooks/:id`, err);
  }
});

// ── POST /api/admin/webhooks — create a subscription ────────────────────────

webhooksRouter.post('/', async (req, res) => {
  const body = parsedWithKnownIds(res, CreateBody, req.body);
  if (!body) return;

  try {
    const { subscription, id } = await createWebhook({
      url: body.url,
      secret: body.secret,
      spaces: body.spaces,
      networks: body.networks,
      events: body.events as WebhookEventType[] | undefined,
      enabled: body.enabled,
    });
    res.status(201).json({ ...subscription, id });
  } catch (err) {
    sendCaughtFailure(res, `POST /api/admin/webhooks`, err);
  }
});

// ── PATCH /api/admin/webhooks/:id — update a subscription ───────────────────

webhooksRouter.patch('/:id', async (req, res) => {
  try {
    // The ids the subscription holds are read first: an id it already holds is accepted (`parsedWithKnownIds`). A subscription that
    // does not exist is answered 404 by the update below, which writes nothing.
    const held = await getWebhook(req.params['id'] as string);
    const body = parsedWithKnownIds(res, UpdateBody, req.body, held ?? undefined);
    if (!body) return;
    const updated = await updateWebhook(req.params['id'] as string, {
      url: body.url,
      secret: body.secret,
      spaces: body.spaces,
      networks: body.networks,
      events: body.events as WebhookEventType[] | undefined,
      enabled: body.enabled,
    });
    if (!updated) {
      res.status(404).json({ error: 'Webhook not found' });
      return;
    }
    res.json(updated);
  } catch (err) {
    sendCaughtFailure(res, `PATCH /api/admin/webhooks/:id`, err);
  }
});

// ── DELETE /api/admin/webhooks/:id — remove a subscription ──────────────────

webhooksRouter.delete('/:id', async (req, res) => {
  try {
    const deleted = await deleteWebhook(req.params['id'] as string);
    if (!deleted) {
      res.status(404).json({ error: 'Webhook not found' });
      return;
    }
    res.status(204).end();
  } catch (err) {
    sendCaughtFailure(res, `DELETE /api/admin/webhooks/:id`, err);
  }
});

// ── POST /api/admin/webhooks/:id/test — send a test event ───────────────────

webhooksRouter.post('/:id/test', async (req, res) => {
  try {
    const full = await getWebhookFull(req.params['id'] as string);
    if (!full) {
      res.status(404).json({ error: 'Webhook not found' });
      return;
    }

    // The envelope a probe of a failing subscription is sent in too (`testPingPayload`); a delivered test ping recovers a failing one.
    const payload = testPingPayload({ message: 'Test webhook delivery from Ythril' }, {
      ...(req.authToken && 'id' in req.authToken ? { tokenId: req.authToken.id } : {}),
      ...(req.authToken?.name ? { tokenLabel: req.authToken.name } : {}),
    });

    // Deliver directly to THIS webhook only — not broadcast via emitWebhookEvent
    holdInBackground('webhook-test-delivery', null, deliverToWebhook(full, JSON.stringify(payload), 'test.ping', '_test').catch(err => {
      log.warn(`Test webhook delivery error for ${peerText(full.id)}: ${peerText(err)}`);
    }));

    res.json({ ok: true, message: 'Test event queued for delivery' });
  } catch (err) {
    sendCaughtFailure(res, `POST /api/admin/webhooks/:id/test`, err);
  }
});

// ── GET /api/admin/webhooks/:id/deliveries — delivery log ───────────────────

webhooksRouter.get('/:id/deliveries', async (req, res) => {
  try {
    const webhook = await getWebhook(req.params['id'] as string);
    if (!webhook) {
      res.status(404).json({ error: 'Webhook not found' });
      return;
    }

    const limit = parseLimit(req.query['limit'], 100, 100);
    const deliveries = await listDeliveries(req.params['id'] as string, limit);
    res.json({ deliveries });
  } catch (err) {
    sendCaughtFailure(res, `GET /api/admin/webhooks/:id/deliveries`, err);
  }
});
