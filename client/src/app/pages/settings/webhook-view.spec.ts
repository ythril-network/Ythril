/**
 * A slot's colour in a subscription's strip, from the figures the server answers (`slotState`, Q-149, page review item 1).
 *
 * A failing subscription is sent no real delivery, so its last failed attempt of an event leaves the last day after 24 hours. The server
 * answers each event's latest attempt however old it is (`sent` and `failed` count only the last day), and the slot reads that attempt:
 * a subscription that went on failing yesterday reads red today, not green because a day has gone by.
 */
import { describe, it, expect } from 'vitest';
import { slotState } from './webhook-view';
import type { WebhookEventStats } from '../../core/webhook.types';

const DAY_MS = 24 * 60 * 60 * 1000;
const at = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();
const stats = (over: Partial<WebhookEventStats>): WebhookEventStats =>
  ({ event: 'fact.created', sent: 0, failed: 0, lastAt: at(DAY_MS + 3_600_000), lastStatus: 502, lastSuccess: false, ...over });

describe('slotState', () => {
  it('reads an event red when its latest attempt failed, though that attempt is older than the last day and nothing was sent since', () => {
    expect(slotState('fact.created', [], stats({ sent: 0, failed: 0, lastAt: at(25 * 3_600_000), lastSuccess: false }))).toBe('failed');
    expect(slotState('fact.created', ['fact.created'], stats({ lastAt: at(29 * DAY_MS), lastSuccess: false }))).toBe('failed');
  });

  it('reads an event green when its latest attempt succeeded, however many failed before it, and when it has no attempt at all', () => {
    expect(slotState('fact.created', [], stats({ sent: 5, failed: 4, lastAt: at(1_000), lastStatus: 200, lastSuccess: true }))).toBe('good');
    expect(slotState('fact.created', [], undefined)).toBe('good');
  });

  it('reads an event grey when the subscription does not take it, whatever its attempts were', () => {
    expect(slotState('fact.created', ['entity.created'], stats({ lastSuccess: false }))).toBe('off');
  });

  it('reads a subscribed event neutral, never green, while the figures could not be read; one not subscribed stays grey', () => {
    expect(slotState('fact.created', [], undefined, true)).toBe('unknown');
    expect(slotState('fact.created', ['fact.created'], stats({ lastSuccess: true }), true)).toBe('unknown');
    expect(slotState('fact.created', ['entity.created'], undefined, true)).toBe('off');
  });
});
