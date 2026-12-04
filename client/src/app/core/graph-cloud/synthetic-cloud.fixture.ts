/**
 * A cloud built from record ids and the pairs of ids they are joined by, for the specs of the layout cache and its placement: the wire answer a
 * server would give for one member, parsed by `parseGraphCloud` like any other.
 */
import { parseGraphCloud, type GraphCloud, type GraphCloudAnswer } from './cloud';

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
