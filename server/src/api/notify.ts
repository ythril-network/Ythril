/**
 * Notify channel — peers call this to announce events.
 * Used for out-of-band notifications: pending votes, departures, space deletion warnings.
 *
 * Route prefix: /api/notify
 * Rate limit: notifyRateLimit (60/min)
 */

import { Router } from 'express';
import { pageList } from '../brain/list-page.js';
import { defaultBudgetChars } from '../brain/result-budget.js';
import { z } from 'zod';
import { requireAuth, isInstanceAdmin } from '../auth/middleware.js';
import { notifyRateLimit } from '../rate-limit/middleware.js';
import { getConfig, saveConfig } from '../config/loader.js';
import { revokePeerCredentialsIfOrphaned } from '../auth/tokens.js';
import { peerBoundTo } from '../auth/peer-bound.js';
import { log, peerText, refusalOfParse } from '../util/log.js';
import { takeOffRoster, announceOwnDeparture } from '../networks/roster.js';
import { isShuttingDown } from '../lifecycle.js';
import { NOTIFY_DATA_MAX_BYTES, NOTIFY_RING_MAX_BYTES } from '../util/request-bounds.js';

export const notifyRouter = Router();

// ── Event schema ────────────────────────────────────────────────────────────

export const NotifyBody = z.object({
  networkId: z.string().min(1),
  instanceId: z.string().min(1),  // caller's instanceId
  event: z.enum([
    'vote_pending',
    'member_departed',
    'member_removed',           // sent to the ejected instance after a remove vote passes
    'space_deletion_pending',
    'space_wipe_pending',       // a wipe round is open — pull it now rather than at the next scheduled sync
    'space_rebase_pending',     // a space_rebase round is open (Q-748): the voting period is the time to veto or leave

    // A schema-change round is open. `spaces/meta-update.ts` has sent this since the schema vote shipped and it was
    // never in this list, so every peer refused it with a 400 that the sender's fire-and-forget never read (`Q-108`).
    'meta_change_pending',
    'sync_available',   // "I have new data, come pull me"
    'ping',             // health check / keep-alive
  ]),
  data: z.record(z.string(), z.unknown()).optional(),  // event-specific payload
});

/**
 * The events on which this instance runs a sync cycle at once. The sender's table (`NOTICE_EVENTS`, `networks/notify-members.ts`) says
 * which notices wake a receiver; `every-round-is-opened-and-settled-by-one-function` holds the two to the same set, so a notice cannot
 * be sent as a wake-up that the receiver only records. `meta_change_pending` is recorded and wakes nothing (W19).
 */
export const SYNC_TRIGGER_EVENTS = ['sync_available', 'space_deletion_pending', 'space_wipe_pending', 'space_rebase_pending'] as const;

// In-memory event log (not persistent — restart clears it)
// Production deployments would store this in MongoDB.
interface NotifyEvent {
  id: string;
  networkId: string;
  instanceId: string;
  event: string;
  data?: Record<string, unknown>;
  receivedAt: string;
}

const MAX_EVENTS = 500;

/**
 * The refusal for a `data` over `NOTIFY_DATA_MAX_BYTES` serialised, or null (`Q-108`).
 *
 * Every sender in this codebase sends a space id and a label; the route took anything up to the JSON body limit and
 * kept it, so 500 kept events could hold gigabytes. Bytes, because bytes are what the ring holds.
 */
export function notifyDataError(data: unknown): string | null {
  if (data === undefined) return null;
  const bytes = Buffer.byteLength(JSON.stringify(data), 'utf8');
  return bytes > NOTIFY_DATA_MAX_BYTES
    ? `\`data\` may be at most ${NOTIFY_DATA_MAX_BYTES} bytes serialised (got ${bytes})` : null;
}

/**
 * The kept events, bounded on BOTH axes: a count (`MAX_EVENTS`) and the bytes they hold (`NOTIFY_RING_MAX_BYTES`).
 * Oldest first out, whichever bound binds. Counted alone, the ring was a count of unbounded things.
 */
class NotifyRing {
  private readonly events: { event: NotifyEvent; bytes: number }[] = [];
  private held = 0;

  push(event: NotifyEvent): void {
    const bytes = Buffer.byteLength(JSON.stringify(event), 'utf8');
    this.events.push({ event, bytes });
    this.held += bytes;
    while (this.events.length > MAX_EVENTS || (this.held > NOTIFY_RING_MAX_BYTES && this.events.length > 0)) {
      this.held -= this.events.shift()!.bytes;
    }
  }

  /** Oldest first. */
  list(): NotifyEvent[] { return this.events.map(e => e.event); }

  bytes(): number { return this.held; }
}

export const notifyRing = new NotifyRing();

// ── POST /api/notify ────────────────────────────────────────────────────────

notifyRouter.post('/', notifyRateLimit, requireAuth, (req, res) => {
  const parsed = NotifyBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json(refusalOfParse(parsed.error));
    return;
  }

  const { networkId, instanceId, event, data } = parsed.data;
  const dataErr = notifyDataError(data);
  if (dataErr) {
    res.status(400).json({ error: dataErr });
    return;
  }

  // Validate the caller is a member of the network
  const cfg = getConfig();
  const net = cfg.networks.find(n => n.id === networkId);
  if (!net) {
    res.status(404).json({ error: 'Network not found' });
    return;
  }

  const isMember = net.members.some(m => m.instanceId === instanceId);
  if (!isMember) {
    // Allow if instanceId matches our own instance (for self-test pings)
    if (instanceId !== cfg.instanceId) {
      // member_departed is an advisory notification: a peer announcing they are
      // leaving. Accept idempotently regardless of current membership state —
      // the member may already have been removed by a prior handling of this event,
      // or may never have been a member on this replica (e.g. asymmetric config).
      if (event !== 'member_departed') {
        res.status(403).json({ error: 'Caller is not a member of this network' });
        return;
      }
    }
  }

  // Verify the caller's token is authorised to claim this instanceId.
  // Peer tokens created during the invite handshake carry a peerInstanceId field
  // linking the PAT to the specific peer.  Admin tokens are exempt (admins
  // already have full instance control).  Non-admin / non-peer tokens may only
  // send events as the local instance (self-test pings).
  if (instanceId !== cfg.instanceId) {
    const authToken = req.authToken as { peerInstanceId?: string; admin?: boolean };
    if (!isInstanceAdmin(authToken) && peerBoundTo(authToken) !== instanceId) {
      res.status(403).json({ error: 'Token is not authorised for the claimed instanceId' });
      return;
    }
  }

  const entry: NotifyEvent = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    networkId,
    instanceId,
    event,
    data,
    receivedAt: new Date().toISOString(),
  };

  notifyRing.push(entry);

  log.info(`Notify: [${event}] from ${instanceId} in network ${networkId}`);

  // The events that wake a sync cycle here. `sync_available`: the sender has new data. A pending space_deletion, space_wipe or
  // space_rebase (Q-748, which renames every address of a space): each is irreversible and space-scoped, so the round wants to be in front of an operator now rather than at the next scheduled cycle —
  // a deadline that expires unseen is a vote nobody got to cast.
  if ((SYNC_TRIGGER_EVENTS as readonly string[]).includes(event)) {
    import('../sync/engine.js').then(({ runSyncForNetwork }) => {
      // Checked AFTER the import, where the decision is made: a notice that arrived before shutdown began but whose import settled after it
      // would otherwise start a cycle the wait for cycles has already stopped waiting for (bundle-39 D5). Said once, at debug: a refused wake
      // is not a fault, the next start syncs anyway.
      if (isShuttingDown()) { log.debug(`Triggered sync (${peerText(event)}) for network ${peerText(networkId)} not started: shutting down`); return; }
      runSyncForNetwork(networkId).catch(err =>
        log.error(`Triggered sync (${peerText(event)}) for network ${peerText(networkId)} failed: ${peerText(err)}`),
      );
    }).catch(err => log.error(`Failed to import sync engine (${peerText(event)}): ${peerText(err)}`));
  }

  // N-7: when a member departs, auto-adopt its children as direct children of this instance
  if (event === 'member_departed' && net.type === 'braintree') {
    const orphans = net.members.filter(m => m.parentInstanceId === instanceId);
    if (orphans.length > 0) {
      const cfgW = getConfig();
      const netW = cfgW.networks.find(n => n.id === networkId);
      if (netW) {
        let changed = false;
        for (const orphan of netW.members.filter(m => m.parentInstanceId === instanceId)) {
          orphan.parentInstanceId = cfgW.instanceId;
          const me = netW.members.find(m => m.instanceId === cfgW.instanceId);
          if (me) {
            me.children = me.children ?? [];
            if (!me.children.includes(orphan.instanceId)) me.children.push(orphan.instanceId);
          }
          log.info(
            `N-7 auto-adopt: re-parented '${orphan.label}' (${orphan.instanceId}) ` +
            `from departed ${instanceId} in network '${netW.label}'`,
          );
          changed = true;
        }
        if (changed) saveConfig(cfgW);
      }
    }
  }

  // All network types: remove the departed member from our local member list
  if (event === 'member_departed') {
    const cfgDep = getConfig();
    const netDep = cfgDep.networks.find(n => n.id === networkId);
    if (netDep) {
      if (takeOffRoster(netDep, instanceId, 'left', 'notice')) {
        saveConfig(cfgDep);
        log.info(`Departed member ${instanceId} removed from network ${networkId}`);
      }
    }
    // The departing peer's PAT stays valid only while it is still a member of
    // some other shared network; otherwise revoke it (and our outbound token).
    revokePeerCredentialsIfOrphaned(instanceId)
      .catch(err => log.error(`peer credential revocation for ${instanceId}: ${err}`));
  }

  // We have been ejected from this network — mark as ejected and remove it locally
  if (event === 'member_removed') {
    const cfgEject = getConfig();
    cfgEject.ejectedFromNetworks = cfgEject.ejectedFromNetworks ?? [];
    if (!cfgEject.ejectedFromNetworks.includes(networkId)) {
      cfgEject.ejectedFromNetworks.push(networkId);
    }
    const netIdx = cfgEject.networks.findIndex(n => n.id === networkId);
    const formerMembers = netIdx >= 0 ? cfgEject.networks[netIdx]!.members.map(m => m.instanceId) : [];
    if (netIdx >= 0) {
      // Q-147: announced before the network goes, while its label is still here; this instance is the member ejected.
      announceOwnDeparture(cfgEject.networks[netIdx]!, { instanceId: cfgEject.instanceId, label: cfgEject.instanceLabel }, 'ejected', 'notice');
      cfgEject.networks.splice(netIdx, 1);
    }
    saveConfig(cfgEject);
    log.warn(`Ejected from network ${networkId} — network removed and marked as ejected`);
    // Ex-peers of the deleted network keep their PATs only if they still share
    // another network with us; otherwise their credentials are revoked so they
    // cannot keep hitting our data endpoints after the ejection.
    for (const memberId of formerMembers) {
      if (memberId === cfgEject.instanceId) continue;
      revokePeerCredentialsIfOrphaned(memberId)
        .catch(err => log.error(`peer credential revocation for ${memberId}: ${err}`));
    }
  }

  res.status(204).end();
});

// ── GET /api/notify — list recent events (admin) ───────────────────────────

notifyRouter.get('/', notifyRateLimit, requireAuth, (req, res) => {
  const { networkId, limit, skip, maxChars, maxBytes } = req.query as Record<string, string | undefined>;
  let results = notifyRing.list().reverse(); // newest first
  if (networkId) results = results.filter(e => e.networkId === networkId);
  // Q-130: the shared page rule, so a list cut at its page size says so and can be read on with `skip`. It was
  // `slice(0, 200)` with nothing in the answer to tell a complete list from a cut one.
  const page = pageList(results, { limit, skip, maxChars, maxBytes }, { defaultLimit: 50, maxLimit: 200, budgetChars: defaultBudgetChars('rest') });
  if (!page.ok) { res.status(400).json({ error: page.error }); return; }
  res.json({ events: page.rows, ...page.fields });
});
