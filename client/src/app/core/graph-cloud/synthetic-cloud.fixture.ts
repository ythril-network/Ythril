/**
 * A cloud built from record ids and the pairs of ids they are joined by, for the specs of the layout cache and its placement: the wire answer a
 * server would give for one member, parsed by `parseGraphCloud` like any other.
 */
import { parseGraphCloud, type GraphCloud, type GraphCloudAnswer } from './cloud';
import yflows from './yflows-cloud.fixture.json';

export interface Graph { ids: string[]; edges: Array<[string, string]> }

/** The four kinds of record on the wire, in the server's `REF_KINDS` order: the order a member's records are sent in. */
export type KindName = 'entity' | 'fact' | 'chrono' | 'file';
const KIND_ORDER: readonly KindName[] = ['entity', 'fact', 'chrono', 'file'];

/** What a cut answer says: the records and the edges it shows of the space's total. */
export interface CutFields { records: { shown: number; total: number }; edges: { shown: number; total: number } }

/**
 * The fields a `kinds=all` answer adds to the compact answer (bundle-443). Declared here, optional, so this fixture compiles and runs whether or
 * not `GraphCloudAnswer` knows them yet: a parser that does not know them ignores them, one that does reads them.
 */
export interface KindsFields {
  kinds?: string[];
  memberKindRecords?: number[];
  links?: number[];
  linkLabel?: number[];
  cut?: CutFields;
}
export type KindsAnswer = GraphCloudAnswer & KindsFields;

/** One record of a kinds answer: its id, its kind and, when it is not the default, its type name and member. */
export interface KindRecord { id: string; kind: KindName; type?: string; member?: string }

/**
 * A space of records of any kind: `records` in the order the server sends them (member by member, inside a member kind by kind in the kinds'
 * order; the builder throws when a case lists them in another), `edges` and `links` as pairs of indexes into `records`.
 */
export interface KindsGraph {
  records: KindRecord[];
  edges?: Array<[number, number]>;
  links?: Array<[number, number]>;
  cut?: CutFields;
  space?: string;
  revision?: string;
}

/** The entity type a record gets when its case names none (every other kind carries the empty type, as the server sends it), and the two line labels. */
export const DEFAULT_ENTITY_TYPE = 'T';
export const EDGE_LABEL_NAME = 'joins';
export const LINK_LABEL_NAME = 'about';
const DEFAULT_MEMBER = 'm';

/** The answer `GET graph-cloud?kinds=all` gives for `g`: names are ids, entity types are `T` unless named, other kinds carry the empty type. */
export function kindsAnswerOf(g: KindsGraph): KindsAnswer {
  const members: string[] = [], counts: number[][] = [], types: string[] = [], type: number[] = [];
  const typeAt = (name: string): number => {
    let k = types.indexOf(name);
    if (k < 0) { types.push(name); k = types.length - 1; }
    return k;
  };
  let lastMember = -1, lastKind = -1;
  for (const r of g.records) {
    const name = r.member ?? DEFAULT_MEMBER;
    let m = members.indexOf(name);
    if (m < 0) { members.push(name); counts.push([0, 0, 0, 0]); m = members.length - 1; }
    else if (m !== lastMember) throw new Error(`the records of member ${name} are not together`);
    if (m !== lastMember) lastKind = -1;
    const k = KIND_ORDER.indexOf(r.kind);
    if (k < lastKind) throw new Error(`record ${r.id} (${r.kind}) is listed after a record of a later kind in member ${name}`);
    lastMember = m; lastKind = k;
    counts[m][k]++;
    type.push(typeAt(r.type ?? (r.kind === 'entity' ? DEFAULT_ENTITY_TYPE : '')));
  }
  const edges = g.edges ?? [], links = g.links ?? [];
  const answer: KindsAnswer = {
    space: g.space ?? SYNTHETIC_SPACE, revision: g.revision ?? 'r', members, memberRecords: counts.map((c) => c.reduce((a, b) => a + b, 0)),
    ids: g.records.map((r) => r.id), names: g.records.map((r) => r.id), types, type, labels: [EDGE_LABEL_NAME, LINK_LABEL_NAME],
    edges: edges.flat(), edgeLabel: edges.map(() => 0), edgesLeftOut: 0,
    kinds: [...KIND_ORDER], memberKindRecords: counts.flat(), links: links.flat(), linkLabel: links.map(() => 1),
  };
  if (g.cut) answer.cut = g.cut;
  return answer;
}

/** {@link kindsAnswerOf}, parsed. */
export function kindsCloudOf(g: KindsGraph): GraphCloud {
  return parseGraphCloud(kindsAnswerOf(g));
}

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
export function syntheticAnswer100k(options: { kinds?: boolean } = {}): KindsAnswer {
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
  const answer: KindsAnswer = {
    space, revision: `y-flows-x${TILES}`, members: [space], memberRecords: [ids.length], ids, names, types: [...base.types], type,
    labels: [...base.labels], edges, edgeLabel, edgesLeftOut: 0,
  };
  return options.kinds ? withKinds(answer) : answer;
}

/** The shares of the entities that the kinds mix adds, as facts, chrono entries and files: about 6 %, 3 % and 2 % (bundle-443). */
export const FACT_SHARE = 0.06, CHRONO_SHARE = 0.03, FILE_SHARE = 0.02;
/** A prime that spreads the links of the non-entity records over the entities. */
const LINK_SPREAD = 7919;

/**
 * `entities` with a facts, a chrono and a files block after the entities (one member, the wire order), each non-entity record joined by a link
 * to an entity and every other one by a second link to another: the answer of `kinds=all` for a space of {@link syntheticAnswer100k}'s size.
 * Non-entity records carry the empty type, and the links carry one more label, `about`.
 */
function withKinds(entities: KindsAnswer): KindsAnswer {
  const e = entities.ids.length;
  const counts = [e, Math.round(e * FACT_SHARE), Math.round(e * CHRONO_SHARE), Math.round(e * FILE_SHARE)];
  const emptyType = entities.types.length, linkClass = entities.labels.length;
  const ids = [...entities.ids], names = [...entities.names], type = [...entities.type], links: number[] = [], linkLabel: number[] = [];
  const prefix = ['', 'fact', 'chrono', 'file'];
  let at = e;
  for (let k = 1; k < counts.length; k++) {
    for (let t = 0; t < counts[k]; t++, at++) {
      ids.push(`${prefix[k]}-${t}`);
      names.push(`${prefix[k]} ${t}`);
      type.push(emptyType);
      links.push(at, (t * LINK_SPREAD + k) % e);
      linkLabel.push(linkClass);
      if (t % 2 === 0) { links.push(at, ((t + 1) * LINK_SPREAD + k) % e); linkLabel.push(linkClass); }
    }
  }
  return {
    ...entities, memberRecords: [ids.length], ids, names, types: [...entities.types, ''], type, labels: [...entities.labels, LINK_LABEL_NAME],
    kinds: [...KIND_ORDER], memberKindRecords: counts, links, linkLabel,
  };
}

/**
 * A directed cloud of `records` entities for the directed walk's budget: record i points at the records `fan * i + 1` to `fan * i + fan` (a heap-shaped
 * fan-out, so a walk out from record 0 reaches `1 + fan + fan^2 + fan^3` records within depth 3), and a record with no children points at one record
 * spread over the cloud, so every record has an edge out. The y-flows tiles' edges point mostly at a few hubs, so a depth-3 walk *out* from their
 * busiest source reaches under 0.1 % of the cloud: a budget over it would pass by doing next to nothing.
 */
export function directedFanAnswer(records: number, fan: number): GraphCloudAnswer {
  const edges: number[] = [];
  for (let i = 0; i < records; i++) {
    const first = fan * i + 1;
    if (first >= records) { edges.push(i, (i * LINK_SPREAD + 13) % records); continue; }
    for (let j = 0; j < fan && first + j < records; j++) edges.push(i, first + j);
  }
  const space = 'synthetic-fan';
  return {
    space, revision: `fan-${records}-${fan}`, members: [space], memberRecords: [records], ids: Array.from({ length: records }, (_, i) => `d${i}`),
    names: Array.from({ length: records }, (_, i) => `fan ${i}`), types: ['T'], type: new Array<number>(records).fill(0), labels: ['joins'],
    edges, edgeLabel: new Array<number>(edges.length / 2).fill(0), edgesLeftOut: 0,
  };
}

/** {@link syntheticAnswer100k}, parsed: a fresh cloud each call, so a spec can time the first search on a cloud nothing has searched. */
export function syntheticCloud100k(options: { kinds?: boolean } = {}): GraphCloud {
  return parseGraphCloud(syntheticAnswer100k(options));
}
