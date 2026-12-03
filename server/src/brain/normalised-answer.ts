/**
 * How a door answers an edge stored in its DECLARED form (Q-767): written under an inverse name, or backwards under a symmetric label, and
 * stored as the one declared edge. The caller sent one thing and the store holds another, so the answer says what was sent.
 *
 * ## What it prevents
 *
 * A record door whose inline `edges` were normalised answering the record alone: the agent reads back its own `Fluffy ownedBy Mia`, finds
 * `Mia owns Fluffy` instead and concludes the write went wrong, or writes it again. Every record door that applies inline edges (REST and
 * MCP, create and update) spreads {@link inlineNormalisedFields} into its answer, and the MCP doors add {@link inlineNormalisedLines} to
 * their text, so no door words it its own way and an empty list is never answered.
 */
import type { NormalisedFrom } from './write-plan/edge-declared-form.js';

/** An inline edge stored in its declared form: its index in the body's `edges`, and the label and ends it was sent with (`applyConnections`' rows). */
export interface InlineNormalised { edge: number; normalisedFrom: NormalisedFrom }

/** The answer field for a record's inline edges: `normalised`, one row per edge stored in its declared form, or nothing when none was. */
export function inlineNormalisedFields(normalised: readonly InlineNormalised[]): { normalised?: InlineNormalised[] } {
  return normalised.length > 0 ? { normalised: [...normalised] } : {};
}

/** The sentence an edge stored in its declared form adds to a tool's text: what was sent, and what is stored. */
export function normalisedLine(sent: NormalisedFrom, stored: { label: string; from: string; to: string }): string {
  return `Sent as '${sent.label}' (${sent.from} → ${sent.to}); stored as its declared edge '${stored.label}' (${stored.from} → ${stored.to}).`;
}

/** The text lines of a record's inline edges stored in their declared form, by their index in `edges`. */
export function inlineNormalisedLines(normalised: readonly InlineNormalised[]): string[] {
  return normalised.map(({ edge, normalisedFrom: s }) =>
    `edges[${edge}] sent as '${s.label}' (${s.from} → ${s.to}) is stored as its declared edge, read from the other end.`);
}
