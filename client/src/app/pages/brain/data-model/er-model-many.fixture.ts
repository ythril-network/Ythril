/**
 * A space of many types that the Data model specs share when a rule is only seen at the size the bench measures (Q-1118): `MANY_TYPES` types of varying
 * height, most of them joined to about two fifths of the others, by a fixed rule so the model is the same on every run. The bench's `bench-dm-120`
 * space has the same shape (2,856 lines drawn).
 *
 * What it prevents: one spec's idea of "a large model" differing from another's, so one passes where the other fails on the same code.
 */
import type { ErModel, ErProperty } from '../../../core/er-model.types';

/** The number of types of {@link manyTypes}. */
export const MANY_TYPES = 120;
/** The rule that joins a pair of types: (a, b) is joined when `(a * JOIN_A + b * JOIN_B) % JOIN_MODULUS < JOIN_BELOW`; heights repeat every HEIGHT_CYCLE types. */
const JOIN_A = 31, JOIN_B = 17, JOIN_MODULUS = 5, JOIN_BELOW = 2, HEIGHT_CYCLE = 6;

const props = (n: number): ErProperty[] => Array.from({ length: n }, (_, i) => ({ name: `field${i}`, type: 'string', required: i === 0 }));

/** `count` types of varying height with a join between most pairs, by a fixed rule (see the constants above). */
export function manyTypes(count = MANY_TYPES): ErModel {
  const names = Array.from({ length: count }, (_, i) => `Type-${i}`);
  const relationships = [];
  for (let a = 0; a < count; a++) for (let b = a + 1; b < count; b++) if ((a * JOIN_A + b * JOIN_B) % JOIN_MODULUS < JOIN_BELOW) relationships.push({ from: names[a]!, to: names[b]!, label: 'joins', count: 1 });
  return {
    spaceId: 'many', entityTypes: names.map((type, i) => ({ type, count: i + 1, declared: true, properties: props(1 + (i % HEIGHT_CYCLE)), linkedFrom: { facts: 0, chrono: 0, files: 0 } })),
    relationships, danglingEdges: 0, truncated: null, totals: { entities: 0, edges: 0 },
  };
}

/** How far point (x, y) lies from the outline of the rectangle: outside to the rectangle, inside to its nearest edge (the bench's `offOutline`). */
export function offOutline(x: number, y: number, r: { x: number; y: number; w: number; h: number }): number {
  const dx = Math.max(r.x - x, 0, x - (r.x + r.w)), dy = Math.max(r.y - y, 0, y - (r.y + r.h)), out = Math.hypot(dx, dy);
  return out > 0 ? out : Math.min(x - r.x, r.x + r.w - x, y - r.y, r.y + r.h - y);
}
