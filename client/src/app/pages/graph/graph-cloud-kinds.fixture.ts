/**
 * The `kinds=all` answer the Graph tab's specs mount (bundle-443): records of every kind, member by member and kind by kind inside each member,
 * joined by edges and link lines, and a layout runner that puts each record where its row says. Moved here from the kinds and edge panel specs,
 * which each carried a copy.
 */
import type { CloudCut, GraphCloudAnswer } from '../../core/graph-cloud/cloud';
import type { Runner } from './graph-cloud.harness.fixture';

export type Kind = 'entity' | 'fact' | 'chrono' | 'file';
/** The kinds, in the order the answer counts them (`memberKindRecords`). */
export const KINDS: readonly Kind[] = ['entity', 'fact', 'chrono', 'file'];

/** The `kinds=all` answer's additive fields (contract, "Server"). */
export type KindsAnswer = GraphCloudAnswer & { kinds?: string[]; memberKindRecords?: number[]; links?: number[]; linkLabel?: number[]; cut?: CloudCut };

/** One record: its member (the answer's space when not given), id, name, kind, entity type ('person' for an entity, '' else, when not given) and place. */
export interface KindRow { member?: string; id: string; name: string; kind: Kind; type?: string; at: [number, number, number] }
/** A line by its ends' ids and its label: [from, to, label]. */
export type LineRow = readonly [string, string, string];

export interface KindsBuilt { body: KindsAnswer; runner: Runner; positions: Float32Array; ids: string[] }

/**
 * The kinds answer of `rows` (given member by member, kind by kind); a line with an end not among the rows is left out. The labels table holds
 * the labels of every line given, kept or not.
 */
export function kindsAnswer(options: {
  space: string; members?: string[]; rows: readonly KindRow[]; edges: readonly LineRow[]; links: readonly LineRow[]; cut?: CloudCut;
}): KindsBuilt {
  const { space, rows } = options;
  const members = options.members ?? [space];
  const memberOf = (r: KindRow): string => r.member ?? space;
  const typeOf = (r: KindRow): string => r.type ?? (r.kind === 'entity' ? 'person' : '');
  const ids = rows.map((r) => r.id);
  const types = [...new Set(rows.map(typeOf))];
  const labelNames = [...new Set([...options.edges, ...options.links].map(([, , l]) => l))];
  const at = (id: string): number => ids.indexOf(id);
  const kept = (list: readonly LineRow[]): LineRow[] => list.filter(([f, t]) => at(f) >= 0 && at(t) >= 0);
  const edges = kept(options.edges), links = kept(options.links);
  const positions = Float32Array.from(rows.flatMap((r) => r.at));
  const body: KindsAnswer = {
    space, revision: 'rev-k', members, memberRecords: members.map((m) => rows.filter((r) => memberOf(r) === m).length), ids,
    names: rows.map((r) => r.name), types, type: rows.map((r) => types.indexOf(typeOf(r))),
    labels: labelNames, edges: edges.flatMap(([f, t]) => [at(f), at(t)]), edgeLabel: edges.map(([, , l]) => labelNames.indexOf(l)), edgesLeftOut: 0,
    kinds: [...KINDS], memberKindRecords: members.flatMap((m) => KINDS.map((k) => rows.filter((r) => memberOf(r) === m && r.kind === k).length)),
    links: links.flatMap(([f, t]) => [at(f), at(t)]), linkLabel: links.map(([, , l]) => labelNames.indexOf(l)),
    ...(options.cut ? { cut: options.cut } : {}),
  };
  return { body, runner: async () => positions.slice(), positions, ids };
}
