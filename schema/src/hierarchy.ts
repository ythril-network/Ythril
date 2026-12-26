/**
 * The hierarchy of one kind of names, types or edge labels: which names are one group, what each group lies below, and how much that is in all (Q-1256).
 *
 * ## What it prevents
 *
 * A question about a hierarchy that walks it again for each name, for each pair of names on a ring or for each pair of declarations costs the square or
 * the cube of the schema. Here a hierarchy is calculated once, group by group, parents first, so each group is made from finished ones and costs what it
 * takes from them.
 *
 * ## The rules
 *
 * - Names that are equivalent, declared on either side, are one GROUP. A group lies below the groups its names list as parents; a link inside a group is
 *   none. Groups that lie below one another are a RING, found in one pass (strongly connected parts); what a ring lists as its parents is not read.
 * - The LINE of a name is its group and every group above it. What the others of the line declare, the name inherits.
 * - The SIZE counts what all names together take from one another and each step a schema can ask for without taking more: the seven things
 *   `docs/integration-guide/06i-type-relations.md` names. It is a sum over the declarations, so it does not depend on the order of the keys, and every
 *   member of a network comes to the same number for the same schema. What is left of a group whose contradictions are taken out is made anew and counted
 *   beside what the whole group counted. Past {@link HIERARCHY_SIZE_MAX} the calculation stops: the hierarchy is `tooLarge` and answers as if no name
 *   declared a link.
 *
 * Names are numbers here, given in the order of the names, so a list of numbers in order is a list of names in order and an entry of a line is four bytes.
 *
 * A leaf: pure, imports only the bounded cache, and knows neither the fields a link is declared by nor what a name declares besides ({@link Passing}).
 */
import { LruMap } from './lru-map.js';

/** The largest size a hierarchy may have, for each kind of types and for the edge labels. */
export const HIERARCHY_SIZE_MAX = 5_000_000;

/** What a refusal says of a hierarchy past the limit: of what there is too much, what was counted, the limit, and what brings it under. */
export function tooLargeSentence(what: string, counted: string, helps: string): string {
  const limit = HIERARCHY_SIZE_MAX.toLocaleString('en-US');
  return `The ${what} inherit too much from each other: more than ${limit} ${counted} counted, at most ${limit} are allowed. ${helps}`;
}

const NONE: readonly number[] = Object.freeze([]);
const NOTHING_ABOVE = new Int32Array(0);

/** `numbers` in ascending order: the list itself where it is in order already, as most are. */
export const ascending = (numbers: readonly number[]): readonly number[] =>
  (numbers.every((n, i) => i === 0 || numbers[i - 1]! <= n) ? numbers : Array.from(Int32Array.from(numbers).sort()));

/** The links the names of one map declare, by number. Each list is in order and holds only names of the map, never the declaring name itself. */
export interface Links {
  readonly names: readonly string[];
  readonly ids: ReadonlyMap<string, number>;
  readonly parents: ReadonlyArray<readonly number[]>;
  /** The names each lists as its equivalents: as declared, on its own side only. */
  readonly equivalents: ReadonlyArray<readonly number[]>;
}

/** `names` in order (by default the order of their UTF-16 units), and the number of each. */
export function numbered(names: readonly string[], order?: (a: string, b: string) => number): { readonly names: readonly string[]; readonly ids: ReadonlyMap<string, number> } {
  const inOrder = [...names].sort(order);
  const ids = new Map<string, number>();
  for (let i = 0; i < inOrder.length; i++) ids.set(inOrder[i]!, i);
  return { names: inOrder, ids };
}

/** The numbers of those of `listed` that `ids` holds, in order, without `self`. */
export function numbersOf(ids: ReadonlyMap<string, number>, listed: readonly string[], self: number): readonly number[] {
  if (listed.length === 0) return NONE;
  const found: number[] = [];
  for (const name of listed) { const id = ids.get(name); if (id !== undefined && id !== self) found.push(id); }
  return ascending(found);
}

/** A group of equivalent names with everything it lies below. Groups are numbered as they are finished, so a group's number is larger than any above it. */
export interface Group {
  /** Its names, in order. */
  readonly members: readonly number[];
  /** The groups it lies directly below; none for a group on a ring. */
  readonly parents: readonly number[];
  /** Every group it lies below, in order. */
  readonly above: Int32Array;
}

/** What names pass on to those below them, and how that is judged: the half of the calculation that is not about links. */
export interface Passing {
  /** For each name: how many definitions a name that inherits from it takes (the second thing the size counts). */
  readonly gives: ArrayLike<number>;
  /**
   * The names of the finished group `group` that contradict what they inherit. `add` is told each step that comparing costs (the fourth thing the size
   * counts) before it is made, and answers whether there is room for it; without room the judgement is given up.
   */
  judge(hierarchy: Hierarchy, group: number, add: (steps: number) => boolean): readonly number[];
}

export interface HierarchyOptions {
  readonly passing?: Passing;
  /**
   * Take the contradictions out from the top down: a name on a ring loses what it lists as its parents, and a name that contradicts loses all its links
   * before anything below it is judged. A relation below a contradiction so stays when the contradiction is settled above it.
   */
  readonly settle?: boolean;
  /** For each name the names it says it shares no member with (the seventh thing the size counts). */
  readonly apart?: ReadonlyArray<readonly number[]>;
}

export class Hierarchy {
  readonly names: readonly string[];
  readonly ids: ReadonlyMap<string, number>;
  readonly groups: Group[] = [];
  /** The number of each name's group. */
  readonly groupOf: Int32Array;
  /** The names of each ring, in order. Found whatever the size is. */
  readonly rings: Array<readonly number[]> = [];
  /** The names whose definitions contradict what they inherit; when the contradictions were taken out, the names that lost their links for it. */
  readonly contradicting = new Set<number>();
  /** What each name lists as its parents, as far as it is read, and the names each is linked with as equivalent, declared on either side. */
  parents: Array<readonly number[]>;
  beside: Array<readonly number[]>;
  /** What was counted; past the limit the count at which the calculation stopped. */
  size = 0;
  tooLarge = false;

  private readonly equivalents: Array<readonly number[]>;
  /** For each group: what a name takes from its own members, and from everything above it (the first three things the size counts). */
  private readonly weightOf: number[] = [];
  private readonly lineOf: number[] = [];
  /** Marks of one step, told apart by the number of the step, so nothing has to be cleared. */
  private readonly marks: Int32Array;
  private step = 0;
  private below: { readonly start: Int32Array; readonly groups: Int32Array } | undefined;
  private reading: Int32Array | undefined;

  constructor(links: Links, private readonly options: HierarchyOptions = {}) {
    const n = links.names.length;
    this.names = links.names;
    this.ids = links.ids;
    this.parents = links.parents.slice();
    this.equivalents = links.equivalents.slice();
    this.beside = new Array<readonly number[]>(n).fill(NONE);
    this.groupOf = new Int32Array(n).fill(-1);
    this.marks = new Int32Array(n);
    const all: number[] = [];
    for (let i = 0; i < n; i++) all.push(i);
    const parts = this.partsOf(all), rings = this.rings.length;
    this.finishAll(parts);
    this.countApart();
    if (this.tooLarge) this.readNone(rings);
  }

  /** Whether group `upper` lies above group `lower`. */
  isAbove(upper: number, lower: number): boolean {
    if (upper >= lower) return false;
    const { above } = this.groups[lower]!;
    let from = 0, to = above.length;
    while (from < to) { const mid = (from + to) >> 1; if (above[mid]! < upper) from = mid + 1; else to = mid; }
    return above[from] === upper;
  }

  /** Whether `upper` is in the line of `name`: the name itself, one equivalent to it, or one above it. */
  inLineOf(name: number, upper: number): boolean {
    const g = this.groupOf[name]!, u = this.groupOf[upper]!;
    return g === u || this.isAbove(u, g);
  }

  /** The names equivalent to `name`, in order, itself among them. */
  alike(name: number): readonly number[] {
    return this.groups[this.groupOf[name]!]!.members;
  }

  /** The names of every group above `name`, in order. */
  above(name: number): readonly number[] {
    return this.membersOf(this.groups[this.groupOf[name]!]!.above);
  }

  /** The names of every group below `name`, in order. */
  under(name: number): readonly number[] {
    return this.membersOf(this.groupsBelow(this.groupOf[name]!));
  }

  /** What `name` inherits from, the fewest links away first, and in order among those as far away. */
  nearestFirst(name: number): readonly number[] {
    const g = this.groups[this.groupOf[name]!]!;
    if (g.above.length === 0 && g.members.length === 1) return NONE;
    const inLine = ++this.step, out: number[] = [];
    for (const m of g.members) this.marks[m] = inLine;
    for (const a of g.above) for (const m of this.groups[a]!.members) this.marks[m] = inLine;
    this.marks[name] = 0;
    for (let level: readonly number[] = [name]; level.length > 0;) {
      const next: number[] = [];
      const reach = (y: number): void => { if (this.marks[y] === inLine) { this.marks[y] = 0; next.push(y); } };
      for (const x of level) { this.parents[x]!.forEach(reach); this.beside[x]!.forEach(reach); }
      level = ascending(next);
      for (const y of level) out.push(y);
    }
    return out;
  }

  /** The names that have both `a` and `b` in their line, in order. */
  sharedBelow(a: number, b: number): readonly number[] {
    const [few, many] = this.countReading(a) <= this.countReading(b) ? [a, b] : [b, a];
    const upper = this.groupOf[many]!, shared: number[] = [];
    const take = (g: number): void => { if (g === upper || this.isAbove(upper, g)) for (const m of this.groups[g]!.members) shared.push(m); };
    take(this.groupOf[few]!);
    this.groupsBelow(this.groupOf[few]!).forEach(take);
    return ascending(shared);
  }

  /** How many names have `name` in their line, itself among them. */
  countReading(name: number): number {
    if (!this.reading) {
      const counts = new Int32Array(this.groups.length);
      for (let g = 0; g < this.groups.length; g++) {
        const { members, above } = this.groups[g]!;
        counts[g]! += members.length;
        for (const a of above) counts[a]! += members.length;
      }
      this.reading = counts;
    }
    return this.reading[this.groupOf[name]!]!;
  }

  private membersOf(groups: Int32Array): readonly number[] {
    const out: number[] = [];
    for (const g of groups) for (const m of this.groups[g]!.members) out.push(m);
    return ascending(out);
  }

  /** The groups below `group`. The lines turned round, one behind the other, are made when somebody asks. */
  private groupsBelow(group: number): Int32Array {
    if (!this.below) {
      const start = new Int32Array(this.groups.length + 1);
      for (const g of this.groups) for (const a of g.above) start[a + 1]! += 1;
      for (let g = 0; g < this.groups.length; g++) start[g + 1]! += start[g]!;
      const at = start.slice(), groups = new Int32Array(start[this.groups.length]!);
      for (let g = 0; g < this.groups.length; g++) for (const a of this.groups[g]!.above) { groups[at[a]!] = g; at[a]! += 1; }
      this.below = { start, groups };
    }
    return this.below.groups.subarray(this.below.start[group]!, this.below.start[group + 1]!);
  }

  /** Adds to the size and answers whether the limit still has room. */
  private readonly add = (steps: number): boolean => {
    this.size += steps;
    if (this.size > HIERARCHY_SIZE_MAX) this.tooLarge = true;
    return !this.tooLarge;
  };

  /**
   * Finishes the groups of `parts`, parents first. The names of a group that is grouped anew, because some of them lost their links, are counted anew: they
   * are looked at once more, and names told apart can be compared where the group was not.
   */
  private finishAll(parts: ReadonlyArray<ReadonlyArray<readonly number[]>>): void {
    for (const part of parts) {
      const onRing = part.length > 1;
      if (onRing && this.options.settle) for (const members of part) for (const m of members) this.parents[m] = NONE;
      for (const members of part) { if (this.tooLarge) return; this.finish(members, onRing); }
    }
  }

  /** The groups of `names`, those of one ring together, each part behind every part it lies below. `names` are all names, or those of one group. */
  private partsOf(names: readonly number[]): Array<ReadonlyArray<readonly number[]>> {
    this.linkBeside(names);
    const local = new Map<number, number>(), groups: Array<readonly number[]> = [];
    for (const name of names) {
      if (local.has(name)) continue;
      const members = [name];
      local.set(name, groups.length);
      for (let i = 0; i < members.length; i++) for (const y of this.beside[members[i]!]!) if (!local.has(y)) { local.set(y, groups.length); members.push(y); }
      groups.push(ascending(members));
    }
    // The groups among these that each lies directly below; a parent outside of them is finished already.
    const up: number[][] = [], seen = new Int32Array(groups.length);
    for (let g = 0; g < groups.length; g++) {
      const mine: number[] = [];
      for (const m of groups[g]!) for (const p of this.parents[m]!) {
        const u = local.get(p);
        if (u !== undefined && u !== g && seen[u] !== g + 1) { seen[u] = g + 1; mine.push(u); }
      }
      up.push(mine);
    }
    const parts = stronglyConnected(up).map(part => part.map(g => groups[g]!));
    for (const part of parts) if (part.length > 1) this.rings.push(ascending(part.flat()));
    return parts;
  }

  /** Who is linked with whom as equivalent among `names`, on either side. */
  private linkBeside(names: readonly number[]): void {
    const found = new Map<number, Set<number>>();
    const link = (a: number, b: number): void => { const held = found.get(a); if (held) held.add(b); else found.set(a, new Set([b])); };
    for (const name of names) { this.beside[name] = NONE; for (const e of this.equivalents[name]!) { link(name, e); link(e, name); } }
    for (const [name, beside] of found) this.beside[name] = ascending([...beside]);
  }

  /** Finishes one group: its line, its size, and what it contradicts. Everything above it is finished. */
  private finish(members: readonly number[], onRing: boolean): void {
    const parents = onRing ? NONE : this.groupsAbove(members);
    // One parent: what its line holds is known, so the size is asked before the line is made. Several: joining their lines is the fifth thing it counts.
    let above: Int32Array = NOTHING_ABOVE, line = 0;
    if (parents.length > 1) {
      let steps = 0;
      for (const p of parents) steps += 1 + this.groups[p]!.above.length;
      if (!this.add(steps)) return;
      above = this.union(parents);
      for (const a of above) line += this.weightOf[a]!;
    } else if (parents.length === 1) line = this.lineOf[parents[0]!]! + this.weightOf[parents[0]!]!;
    let weight = 0;
    for (const m of members) weight += 1 + (this.options.passing?.gives[m] ?? 0) + this.parents[m]!.length + this.beside[m]!.length;
    if (!this.add(members.length * line + (members.length - 1) * weight)) return;
    if (parents.length === 1) {
      const theirs = this.groups[parents[0]!]!.above;
      above = new Int32Array(theirs.length + 1);
      above.set(theirs);
      above[theirs.length] = parents[0]!;
    }

    const number = this.groups.length;
    this.groups.push({ members, parents, above });
    this.weightOf.push(weight);
    this.lineOf.push(line);
    for (const m of members) this.groupOf[m] = number;
    if (!this.options.passing || (above.length === 0 && members.length === 1)) return;
    const contradicting = this.options.passing.judge(this, number, this.add);
    if (this.tooLarge || contradicting.length === 0) return;
    for (const m of contradicting) this.contradicting.add(m);
    if (!this.options.settle || !contradicting.some(m => this.parents[m]!.length > 0 || this.equivalents[m]!.length > 0)) return;
    // The group is taken back, those that contradict stand without their links, and what is left of it is grouped and finished anew. That is one more look
    // for each group: what one name of it contradicts above, all of them contradict, so afterwards only equivalents with a longer list are left to differ.
    this.groups.pop();
    this.weightOf.pop();
    this.lineOf.pop();
    for (const m of contradicting) { this.parents[m] = NONE; this.equivalents[m] = NONE; }
    this.finishAll(this.partsOf(members));
  }

  /** The finished groups the parents of `members` belong to, each once. A parent among the members is none. */
  private groupsAbove(members: readonly number[]): readonly number[] {
    const step = ++this.step, found: number[] = [];
    for (const m of members) this.groupOf[m] = -1;
    for (const m of members) for (const p of this.parents[m]!) {
      const g = this.groupOf[p]!;
      if (g !== -1 && this.marks[g] !== step) { this.marks[g] = step; found.push(g); }
    }
    return found;
  }

  /** `parents` and everything above each of them, each group once, in order. */
  private union(parents: readonly number[]): Int32Array {
    const step = ++this.step, found: number[] = [];
    const take = (g: number): void => { if (this.marks[g] !== step) { this.marks[g] = step; found.push(g); } };
    for (const p of parents) { take(p); this.groups[p]!.above.forEach(take); }
    return Int32Array.from(found).sort();
  }

  /** Counts each name kept apart from another: the names that have the one of the two in their line that fewer have. */
  private countApart(): void {
    const { apart } = this.options;
    if (this.tooLarge || !apart?.some(targets => targets.length > 0)) return;
    for (let i = 0; i < apart.length; i++) for (const d of apart[i]!) if (!this.add(Math.min(this.countReading(i), this.countReading(d)))) return;
  }

  private ringOf: ReadonlyMap<string, readonly number[]> | undefined;
  /** Whether both names are on one and the same ring. */
  areOnOneRing(a: string, b: string): boolean {
    this.ringOf ??= new Map(this.rings.flatMap(ring => ring.map(i => [this.names[i]!, ring] as const)));
    const ring = this.ringOf.get(a);
    return ring !== undefined && ring === this.ringOf.get(b);
  }

  /** Past the limit no link is read: each name stands alone. The first `rings` stay known, since finding them costs no more than reading the links. */
  private readNone(rings: number): void {
    const n = this.names.length;
    this.groups.length = this.weightOf.length = this.lineOf.length = 0;
    this.rings.length = rings;
    this.contradicting.clear();
    this.reading = undefined;
    this.parents = new Array<readonly number[]>(n).fill(NONE);
    this.beside = new Array<readonly number[]>(n).fill(NONE);
    for (let i = 0; i < n; i++) { this.groups.push({ members: [i], parents: NONE, above: NOTHING_ABOVE }); this.groupOf[i] = i; }
  }
}

/**
 * Asks whether a name of `now` has the line it had in `then`: the same names, joined by the same links as far as they are read, and `isChanged` says no of each
 * of them. What such a name inherits and contradicts is then the same in both. Both are hierarchies as stated.
 */
export function lineKept(then: Hierarchy, now: Hierarchy, isChanged: (name: string) => boolean): (name: string) => boolean {
  const wasOnRing = new Set(then.rings.flat()), isOnRing = new Set(now.rings.flat());
  const isSame = (links: readonly number[], before: readonly number[]): boolean =>
    links.length === before.length && links.every((x, k) => now.names[x] === then.names[before[k]!]);
  const isKept = (i: number): boolean => {
    const name = now.names[i]!, was = then.ids.get(name);
    return was !== undefined && wasOnRing.has(was) === isOnRing.has(i) && isSame(now.parents[i]!, then.parents[was]!) && isSame(now.beside[i]!, then.beside[was]!)
      && !isChanged(name);
  };
  const own = now.groups.map(({ members }) => members.every(isKept));
  const kept = now.groups.map(({ above }, g) => own[g] === true && above.every(a => own[a] === true));
  return name => kept[now.groupOf[now.ids.get(name)!]!] === true;
}

/**
 * The strongly connected parts of the graph `up`(for each node the nodes it points at), each part behind every part it points at. One pass, without
 * recursion, since a line of types can be longer than a call stack is deep.
 */
function stronglyConnected(up: ReadonlyArray<readonly number[]>): number[][] {
  const n = up.length;
  const index = new Int32Array(n).fill(-1), low = new Int32Array(n), next = new Int32Array(n), open = new Uint8Array(n);
  const waiting: number[] = [], path: number[] = [], parts: number[][] = [];
  let count = 0;
  for (let start = 0; start < n; start++) {
    if (index[start] !== -1) continue;
    path.push(start);
    while (path.length > 0) {
      const node = path[path.length - 1]!;
      if (index[node] === -1) { index[node] = low[node] = count++; waiting.push(node); open[node] = 1; }
      const to = up[node]![next[node]!];
      if (to !== undefined) {
        next[node]! += 1;
        if (index[to] === -1) path.push(to);
        else if (open[to] === 1) low[node] = Math.min(low[node]!, index[to]!);
        continue;
      }
      path.pop();
      const from = path[path.length - 1];
      if (from !== undefined) low[from] = Math.min(low[from]!, low[node]!);
      if (low[node] !== index[node]) continue;
      const part: number[] = [];
      for (;;) { const member = waiting.pop()!; open[member] = 0; part.push(member); if (member === node) break; }
      parts.push(part);
    }
  }
  return parts;
}

// ── Kept by content ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * How many calculated contents are kept, the least recently used dropped first, and how much they may weigh together: a schema at the limit as it stood
 * before a save and as it stands after it, and room for the text each is found by.
 */
const KEPT_CONTENTS = 256;
const KEPT_WEIGHT = 3 * HIERARCHY_SIZE_MAX;
const HASH_START = 5381;
const HASH_STEP = 33;

/** What is kept for one content: anything that says how heavy it is, in the unit of the size. */
interface Weighed { readonly weight: number }
const kept = new LruMap<string, { readonly text: string; readonly value: Weighed }>(KEPT_CONTENTS, undefined,
  { weigh: ({ text, value }) => text.length + value.weight, maxWeight: KEPT_WEIGHT });
const built = new Map<string, number>();

/** How often a hierarchy of `kind` (`entity`, `fact`, `chrono`, or `edge` for the labels) was calculated: the proof that one schema is calculated once. */
export const hierarchyBuildCount = (kind: string): number => built.get(kind) ?? 0;

/**
 * What `make` calculates from `content`, a plain JSON value, calculated once for one content of one kind, whichever object holds it: a schema is a new
 * object after every change of the configuration and at every door that takes it. The order of its keys is part of the content. `make` is handed a copy of
 * its own, so an object that is edited in place later changes no kept answer.
 */
export function keptByContent<T extends Weighed>(kind: string, content: unknown, make: (copy: unknown) => T): T {
  const text = JSON.stringify(content) ?? 'null';
  let hash = HASH_START;
  for (let i = 0; i < text.length; i++) hash = (Math.imul(hash, HASH_STEP) + text.charCodeAt(i)) | 0;
  // The key only narrows the search: the whole text is compared before an answer is taken.
  const key = `${kind} ${text.length} ${hash}`;
  const held = kept.get(key);
  if (held?.text === text) return held.value as T;
  built.set(kind, hierarchyBuildCount(kind) + 1);
  const value = make(JSON.parse(text));
  kept.set(key, { text, value });
  return value;
}
