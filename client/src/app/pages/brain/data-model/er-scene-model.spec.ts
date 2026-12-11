/**
 * The adapter from a space's ErModel to what the 3D scene draws (D-96, row C2, and the D-80 seam of the decomposition's section d): every entity
 * type is a box, every pair of joined types one pair with its relationship count, every kind of record that links to a type a kind box, and an
 * endpoint that is not an entity type stays in the model as a placeholder node instead of being dropped.
 */
import { describe, it, expect } from 'vitest';
import { kindId, sceneModelOf, type KindKey } from './er-scene-model';
import { FACT_LINKS, FILE_LINKS, LONELY_TYPE, yflowsErModel } from './er-model.fixture';
import { YFLOWS_MODEL } from '../../../core/diagram-layout/yflows-model.fixture';

const pairKey = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`);

describe('sceneModelOf', () => {
  it('keeps an endpoint that is not an entity type, as a placeholder node joined like any type', () => {
    // D-80: an edge label may admit another relationship as its from end; such an endpoint is no entity type.
    const scene = sceneModelOf(yflowsErModel([{ from: 'edge:has-child-with', to: 'Phase', label: 'child', count: 2 }]));
    const node = scene.nodes.find((n) => n.id === 'edge:has-child-with');
    expect(node, 'the endpoint was dropped').toBeDefined();
    expect(node!.kind).toBe('endpoint');
    const pair = scene.pairs.find((p) => p.key === pairKey('edge:has-child-with', 'Phase'));
    expect(pair?.count).toBe(1);
    expect(scene.shelf).not.toContain('edge:has-child-with');
  });

  it('has one pair per joined type pair, counting its relationships, and marks a type joined to itself', () => {
    const model = yflowsErModel([{ from: 'Gate', to: 'Phase', label: 'second', count: 7 }]);
    const scene = sceneModelOf(model);
    const typePairs = scene.pairs.filter((p) => !p.link);
    const expected = new Set(YFLOWS_MODEL.pairs.map(([a, b]) => pairKey(a, b)));
    expect(new Set(typePairs.map((p) => p.key))).toEqual(expected);
    expect(typePairs.length).toBe(expected.size);
    expect(typePairs.find((p) => p.key === pairKey('Gate', 'Phase'))?.count).toBe(2);
    expect(typePairs.filter((p) => p.self).map((p) => p.a).sort()).toEqual(YFLOWS_MODEL.pairs.filter(([a, b]) => a === b).map(([a]) => a).sort());
  });

  it('draws a kind box for each kind that links to a type, joined to each such type with its link count, and shelves an empty kind and an empty type with no join', () => {
    const scene = sceneModelOf(yflowsErModel());
    const kinds = scene.nodes.filter((n) => n.kind === 'kind');
    expect(kinds.map((k) => k.kindKey).sort()).toEqual(['chrono', 'facts', 'files']);
    const linkPairs = (k: KindKey) => Object.fromEntries(scene.pairs.filter((p) => p.link === k).map((p) => [p.a === kindId(k) ? p.b : p.a, p.count]));
    expect(linkPairs('facts')).toEqual(FACT_LINKS);
    expect(linkPairs('files')).toEqual(FILE_LINKS);
    expect(kinds.find((k) => k.kindKey === 'facts')!.count).toBe(Object.values(FACT_LINKS).reduce((a, b) => a + b, 0));
    expect([...scene.shelf].sort()).toEqual([kindId('chrono'), LONELY_TYPE].sort());
  });
});
