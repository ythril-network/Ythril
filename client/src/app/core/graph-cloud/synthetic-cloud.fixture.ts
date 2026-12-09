/**
 * A cloud built from record ids and the pairs of ids they are joined by, for the specs of the layout cache and its placement: the wire answer a
 * server would give for one member, parsed by `parseGraphCloud` like any other.
 */
import { parseGraphCloud, type GraphCloud, type GraphCloudAnswer } from './cloud';
import yflows from './yflows-cloud.fixture.json';

export interface Graph { ids: string[]; edges: Array<[string, string]> }

export const SYNTHETIC_SPACE = 'probe-space';

export function cloudOf(g: Graph, revision: string, space = SYNTHETIC_SPACE): GraphCloud {
  const at = new Map(g.ids.map((id, i) => [id, i]));
  const answer: GraphCloudAnswer = {
    space, revision, members: [space], memberRecords: [g.ids.length], ids: g.ids, names: g.ids, types: ['T'], type: g.ids.map(() => 0),
    labels: ['joins'], edges: g.edges.flatMap(([a, b]) => [at.get(a) ?? -1, at.get(b) ?? -1]), edgeLabel: g.edges.map(() => 0), edgesLeftOut: 0,
  };
  return parseGraphCloud(answer);
}

/** How many copies of the y-flows cloud the 100k budget cloud holds: 52 x 1946 = 101,192 records (DEC-F48-2's 100k). */
export const TILES = 52;
/** One edge in this many of each tile is rewired to the same record of another tile (5 %, challenge F7), so walks cross tiles. */
export const CROSS_LINK_EVERY = 20;

/**
 * The answer the budget specs read: the y-flows fixture (its real names, type mix and label mix) tiled {@link TILES} times, each name suffixed
 * `-t<k>`. One edge in {@link CROSS_LINK_EVERY} of each tile ends in another tile, and the busiest record of tile 0 is joined to the busiest
 * record of every other tile, so a depth-3 walk from it reaches a large share of the cloud (the floor budgets.spec.ts asserts) instead of
 * staying inside one tile.
 */
export function syntheticAnswer100k(): GraphCloudAnswer {
  const base = yflows as GraphCloudAnswer;
  const n = base.ids.length, m = base.edgeLabel.length;
  const degree = new Int32Array(n);
  for (let e = 0; e < m; e++) {
    const s = base.edges[e * 2], d = base.edges[e * 2 + 1];
    if (s !== d) { degree[s]++; degree[d]++; }
  }
  let hub = 0;
  for (let i = 1; i < n; i++) if (degree[i] > degree[hub]) hub = i;
  const ids: string[] = [], names: string[] = [], type: number[] = [], edges: number[] = [], edgeLabel: number[] = [];
  for (let k = 0; k < TILES; k++) {
    for (let i = 0; i < n; i++) {
      ids.push(`${base.ids[i]}-t${k}`);
      names.push(`${base.names[i]}-t${k}`);
      type.push(base.type[i]);
    }
    for (let e = 0; e < m; e++) {
      const s = base.edges[e * 2], d = base.edges[e * 2 + 1];
      const crosses = s !== d && e % CROSS_LINK_EVERY === 0;
      const to = crosses ? (k + 1 + (e % (TILES - 1))) % TILES : k;
      edges.push(k * n + s, to * n + d);
      edgeLabel.push(base.edgeLabel[e]);
    }
  }
  for (let k = 1; k < TILES; k++) {
    edges.push(hub, k * n + hub);
    edgeLabel.push(0);
  }
  const space = 'synthetic-100k';
  return {
    space, revision: `y-flows-x${TILES}`, members: [space], memberRecords: [ids.length], ids, names, types: [...base.types], type,
    labels: [...base.labels], edges, edgeLabel, edgesLeftOut: 0,
  };
}

/** {@link syntheticAnswer100k}, parsed: a fresh cloud each call, so a spec can time the first search on a cloud nothing has searched. */
export function syntheticCloud100k(): GraphCloud {
  return parseGraphCloud(syntheticAnswer100k());
}
