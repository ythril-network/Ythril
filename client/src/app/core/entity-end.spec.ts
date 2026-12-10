/**
 * The one spelling of "this edge end is a record of kind K" (bundle-443, A2): an entity end is the server's `$in` form with `null`, any other kind
 * is its own word; and the two client readers of it, the relations module and the edge panel's address, send that form and no other.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ENTITY_END, endKindFilter } from './graph-cloud/entity-end';
import { RECORD_KINDS } from './graph-cloud/record-kinds';

describe('the kind filter of an edge end', () => {
  it('is the server\'s $in form with null for an entity, and the kind\'s own word for every other kind', () => {
    expect(ENTITY_END).toEqual({ $in: [null, 'entity'] });
    expect(endKindFilter('entity')).toBe(ENTITY_END);
    for (const kind of RECORD_KINDS.filter((k) => k !== 'entity')) expect(endKindFilter(kind)).toBe(kind);
  });

  it('is the only spelling of an entity end in the client: no $nin of the other kinds, and no second $in', () => {
    const own = ['src/app/core/record-relations.ts', 'src/app/pages/graph/graph-edge-panel.component.ts'];
    for (const file of own) {
      const code = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      expect(code, `${file} spells no entity end of its own`).not.toMatch(/\$nin|\$in\b|\$exists/);
      expect(code, `${file} reads the shared filter`).toContain('endKindFilter');
    }
  });
});
