/**
 * The spaces a sync did not exchange and why, one entry per space across every member and network it covered: the `held` and `declined` lists of a
 * history row, of the cycle's webhook and of every waited answer.
 *
 * ## What it prevents
 *
 * A door that folds its members' lists by hand can leave one out, and its answer then cannot say which space a member lacks. One fold serves the
 * scheduled cycle, the single-peer sync and the sync over every network, so all of them name the same spaces: a reason is kept PER MEMBER, so two
 * members that decline one space for two reasons never read as one (Q-1123, S-O1).
 */
import type { SyncDeclinedSpace, SyncHeldSpace } from './history.js';
import type { MemberExchange } from './space-exchange.js';

/** Each list is absent when it would be empty, so an answer or a row with nothing to say is the one it always was. */
export interface SpacesNotExchanged { held?: SyncHeldSpace[]; declined?: SyncDeclinedSpace[] }

/** What one member's exchange left out, in the shape a cycle lists it. */
export function notExchangedWith(memberId: string, exchange: Partial<Pick<MemberExchange, 'held' | 'declined'>>): SpacesNotExchanged {
  return {
    held: (exchange.held ?? []).map(h => ({ spaceId: h.spaceId, members: [memberId], reason: h.reason, ...(h.families ? { families: h.families } : {}) })),
    declined: (exchange.declined ?? []).map(d => ({ spaceId: d.spaceId, members: [memberId], ...(d.reason ? { reasons: { [memberId]: d.reason } } : {}) })),
  };
}

/** Fold the lists of several members or networks into one entry per space. A held space keeps the first reason met; a decline keeps each member's. */
export function mergeNotExchanged(parts: readonly SpacesNotExchanged[]): SpacesNotExchanged {
  const held = new Map<string, SyncHeldSpace>(), declined = new Map<string, SyncDeclinedSpace>();
  for (const part of parts) {
    for (const h of part.held ?? []) {
      const entry = held.get(h.spaceId);
      held.set(h.spaceId, entry ? { ...entry, members: union(entry.members, h.members) } : h);
    }
    for (const d of part.declined ?? []) {
      const entry = declined.get(d.spaceId);
      const reasons = { ...entry?.reasons, ...d.reasons };
      declined.set(d.spaceId, { spaceId: d.spaceId, members: union(entry?.members ?? [], d.members), ...(Object.keys(reasons).length > 0 ? { reasons } : {}) });
    }
  }
  return {
    ...(held.size > 0 ? { held: [...held.values()] } : {}),
    ...(declined.size > 0 ? { declined: [...declined.values()] } : {}),
  };
}

const union = (a: readonly string[], b: readonly string[]): string[] => [...new Set([...a, ...b])];
