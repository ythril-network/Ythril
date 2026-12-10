/**
 * The kind of a record and of a line in the cloud (bundle-443, C1): the constants and the one reader the Graph tab's panels share, so no surface
 * writes `RECORD_KINDS[cloud.kind[i] ?? 0] ?? 'entity'` or a literal 0 or 1 of its own.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EDGE_LINE, LINK_LINE, kindAt } from './graph-cloud/cloud';
import { ENTITY_KIND, RECORD_KINDS } from './graph-cloud/record-kinds';

describe('the kind of a record and a line of the cloud', () => {
  it('names the entity index of the kind list, and an edge line 0 and a link line 1, as the cloud stores them', () => {
    expect(RECORD_KINDS[ENTITY_KIND]).toBe('entity');
    expect([EDGE_LINE, LINK_LINE]).toEqual([0, 1]);
  });

  it('kindAt answers each record\'s kind by its index, and an entity for a record the table does not reach', () => {
    const cloud = { kind: Uint8Array.of(0, 1, 2, 3) };
    expect(RECORD_KINDS.map((_, i) => kindAt(cloud, i))).toEqual([...RECORD_KINDS]);
    expect(kindAt(cloud, 9), 'past the table').toBe('entity');
    expect(kindAt({ kind: Uint8Array.of(7) }, 0), 'an index the list does not hold').toBe('entity');
  });

  it('is the one spelling: no Graph tab file or the relations module reads RECORD_KINDS by an index, or names a line kind by a literal', () => {
    const dir = 'src/app/pages/graph';
    const files = [...readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts')).map((f) => `${dir}/${f}`), 'src/app/core/record-relations.ts'];
    for (const file of files) {
      const code = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      expect(code, `${file} indexes RECORD_KINDS itself`).not.toMatch(/RECORD_KINDS\[/);
      expect(code, `${file} spells a line kind of its own`).not.toMatch(/\bconst\s+(LINK|EDGE|ENTITY)\s*=\s*[01]\b/);
    }
  });
});
