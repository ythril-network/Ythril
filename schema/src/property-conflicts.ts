/**
 * What the types of one line say about one property together, and where they cannot all be right (Q-770, Q-1256).
 *
 * ## What it prevents
 *
 * A type is held to its own definitions and to those of everything above it, all at once. Two of them that name another type of value, another unit or lists
 * without a common value leave no value a record could hold; a list longer than the one above it promises values the type above refuses. Each pair is looked
 * at once, where its two sides first meet: a pair that one parent's line holds already was judged at that parent. So a line costs what its types inherit and
 * not the square of it, and a contradiction is told at the type that makes it and not at every type below.
 *
 * ## The rules
 *
 * - Two declarations contradict when both name a `type` and not the same, both name what the value `carries` and not the same, or both list values and share
 *   none. A type whose list holds a value that a list above it lacks contradicts too: a subtype narrows, it never widens.
 * - Lists that share a value two by two and none all together contradict as one.
 * - Patterns, minimum, maximum and `required` never contradict here: every one of them has to hold.
 *
 * A leaf: pure, and it reads the definitions as the calculation holds them (a copy of its own, `keptByContent`).
 */
import { ascending, type Group, type Hierarchy, type Passing } from './hierarchy.js';
import { firstOf, q } from './names-in-a-refusal.js';
import { objectOf } from './plain-object.js';

/** Why two definitions of one property cannot both hold; `parents-disagree` is said of a type that declares neither. */
export type PropertyReason = 'redefined-type' | 'redefined-carries' | 'enum-widens' | 'enum-empty' | 'parents-disagree';

type Definition = Readonly<Record<string, unknown>>;
const NONE: readonly number[] = Object.freeze([]);
/** How many lists it takes to share a value two by two and none all together. */
const THREE_LISTS = 3;

const NO_DECLARATIONS: readonly Declaration[] = Object.freeze([]);

/** The values a definition allows, as written; undefined for one that lists none. */
const listIn = (definition: Definition): readonly unknown[] | undefined => (Array.isArray(definition['enum']) ? definition['enum'] as unknown[] : undefined);

/** What one type says about one property. */
class Declaration {
  /** How many values it lists, as written. */
  readonly listed: number;
  /** It allows no value at all, so it contradicts each other list, one that is empty too. */
  readonly empty: boolean;
  private made: ReadonlySet<unknown> | undefined;

  /** `meaning` is one number for all declarations with the same type, unit and list: they cannot contradict one another, unless the list is empty. */
  constructor(readonly owner: number, readonly property: number, readonly definition: Definition, readonly unit: string | undefined, readonly meaning: number) {
    const list = listIn(definition);
    this.listed = list?.length ?? 0;
    this.empty = list?.length === 0;
  }

  get values(): ReadonlySet<unknown> | undefined {
    const list = listIn(this.definition);
    return list && (this.made ??= new Set(list));
  }
}

/** Whether two lists have a value in common: the shorter is gone through. */
function meet(a: ReadonlySet<unknown>, b: ReadonlySet<unknown>): boolean {
  const [short, long] = a.size <= b.size ? [a, b] : [b, a];
  for (const v of short) if (long.has(v)) return true;
  return false;
}

/** Whether `lower` lists a value that `upper` does not. */
function widens(lower: Declaration, upper: Declaration): boolean {
  const mine = lower.values, theirs = upper.values;
  if (!mine || !theirs) return false;
  if (mine.size > theirs.size) return true;
  for (const v of mine) if (!theirs.has(v)) return true;
  return false;
}

/** Why no value can meet both, if none can. */
function clash(a: Declaration, b: Declaration): PropertyReason | undefined {
  const one = a.definition['type'], other = b.definition['type'];
  if (one !== undefined && other !== undefined && one !== other) return 'redefined-type';
  if (a.unit !== undefined && b.unit !== undefined && a.unit !== b.unit) return 'redefined-carries';
  const mine = a.values, theirs = b.values;
  return mine && theirs && !meet(mine, theirs) ? 'enum-empty' : undefined;
}

/** How a declarer says a property, in the words of the reason it disagrees for. */
function saidBy(reason: PropertyReason, definition: Definition): string {
  switch (reason) {
    case 'redefined-type': return `as ${String(definition['type'])}`;
    case 'redefined-carries': return `carrying ${JSON.stringify(definition['carries'])}`;
    default: return `with enum [${firstOf((listIn(definition) ?? []).map(v => JSON.stringify(v)), ',')}]`;
  }
}

/** One property a type inherits in two meanings: the property, why, the other type it is told with, and the sentence, made when somebody asks for it. */
export interface PropertyConflict {
  readonly property: string;
  readonly reason: PropertyReason;
  readonly name: string;
  /** Every type whose declaration it lies between, where that is more than the type itself and `name`. */
  readonly among?: () => readonly string[];
  /** The sentence about the type `where` names (`entity "Cat"`). */
  say(where: string): string;
}

/** A property that not all types of a line say alike, with everyone who declares it, in the order of the names. */
interface Shared {
  readonly property: number;
  readonly by: readonly Declaration[];
  /** Those of the group the line belongs to; the others stand above it. */
  readonly ours: readonly Declaration[];
  /** One parent's line holds every declaration that stands above: each pair of them was judged there. */
  readonly oneParent: boolean;
}

/** What the judgement of a group found that declares nothing others declare too: every such group below the same parents inherits the same. */
interface Verdict {
  /** What comparing counts for one type of it. */
  readonly steps: number;
  readonly isContradicted: boolean;
  /** The properties of which two lists in its line share no value; undefined when there is none. */
  readonly apart: Set<number> | undefined;
}

/** The line of one group, seen from it: the properties to compare, and which parents bring what stands above. */
class Look {
  shared: readonly Shared[] = [];
  verdict: Verdict | undefined;
  private holders: ReadonlyMap<number, readonly number[]> | undefined;
  /** The declarations {@link heldByOneParent} was asked about last, and its answer: most properties of a line are declared by the same few types. */
  private asked: readonly Declaration[] | undefined;
  private wasHeld = true;

  /** `isBare`: no type of the group declares a property that another type declares too. */
  constructor(readonly hierarchy: Hierarchy, private readonly number: number, readonly group: Group, readonly isBare: boolean) {}

  /** This look for another group below the same parents, both of them bare. */
  again(number: number, group: Group): Look {
    const next = new Look(this.hierarchy, number, group, true);
    next.shared = this.shared;
    next.verdict = this.verdict;
    next.holders = this.holders;
    return next;
  }

  isOurs(d: Declaration): boolean { return this.hierarchy.groupOf[d.owner] === this.number; }

  /** Whether one parent's line holds all of `declarations`, which stand above the group. */
  heldByOneParent(declarations: readonly Declaration[]): boolean {
    if (this.group.parents.length <= 1) return true;
    const { asked } = this;
    if (asked?.length !== declarations.length || asked.some((d, i) => d.owner !== declarations[i]!.owner)) {
      this.wasHeld = this.isHeld(declarations);
      this.asked = declarations;
    }
    return this.wasHeld;
  }

  private isHeld(declarations: readonly Declaration[]): boolean {
    let left: readonly number[] | undefined;
    for (const d of declarations) {
      const theirs = this.holdersOf(this.hierarchy.groupOf[d.owner]!);
      if (left === undefined) left = theirs;
      else if (left !== theirs) left = inBoth(left, theirs);
      if (left.length === 0) return false;
    }
    return true;
  }

  /** For a group above: which parents (by their place in the list) are it or lie below it. Made once for a group with several parents. */
  private holdersOf(above: number): readonly number[] {
    if (!this.holders) {
      const holders = new Map<number, number[]>();
      const hold = (g: number, parent: number): void => { const held = holders.get(g); if (held) held.push(parent); else holders.set(g, [parent]); };
      this.group.parents.forEach((p, i) => { hold(p, i); for (const a of this.hierarchy.groups[p]!.above) hold(a, i); });
      this.holders = holders;
    }
    return this.holders.get(above) ?? NONE;
  }
}

/** The numbers that are in both of two lists in order. */
function inBoth(a: readonly number[], b: readonly number[]): readonly number[] {
  const out: number[] = [];
  let i = 0, j = 0;
  while (i < a.length && j < b.length) {
    const x = a[i]!, y = b[j]!;
    if (x === y) out.push(x);
    if (x <= y) i += 1;
    if (y <= x) j += 1;
  }
  return out;
}

const sameNumbers = (a: readonly number[], b: readonly number[]): boolean => a.length === b.length && a.every((n, i) => n === b[i]);

/** `declarations` in the order of the types that make them, sorted where they stand; most stand in order already. */
function inOrder(declarations: Declaration[]): readonly Declaration[] {
  const isInOrder = declarations.every((d, i) => i === 0 || declarations[i - 1]!.owner < d.owner);
  return isInOrder ? declarations : declarations.sort((a, b) => a.owner - b.owner);
}

/** For every pair of `declarations` one step and one for each value of the shorter list. */
function pairSteps(declarations: readonly Declaration[]): number {
  // Most properties are declared by few types of a line, and most lists nothing.
  const isOnePair = declarations.length === 2;
  if (isOnePair) return 1 + Math.min(declarations[0]!.listed, declarations[1]!.listed);
  const lengths = Int32Array.from(declarations, d => d.listed).sort();
  let steps = 0;
  for (let i = 0; i < lengths.length; i++) steps += (lengths.length - 1 - i) * (1 + lengths[i]!);
  return steps;
}

/** The first place at which the lists up to it have no value in common; -1 when all of them share one. */
function emptyAt(lists: readonly Declaration[]): number {
  let left = [...lists[0]!.values!];
  for (let i = 1; i < lists.length; i++) {
    const theirs = lists[i]!.values!;
    left = left.filter(v => theirs.has(v));
    if (left.length === 0) return i;
  }
  return -1;
}

/** The definitions of one kind of types, as a hierarchy passes them on and judges them. */
export class PropertyConflicts implements Passing {
  readonly gives: Int32Array;
  /** The properties that two types or more declare, in the order of their names: a property only one type declares contradicts nothing. */
  private readonly properties: readonly string[];
  private readonly declared: ReadonlyArray<readonly Declaration[]>;
  /** For each group whose lists were compared: the properties of which two lists somewhere in its line share no value. */
  private readonly apart = new WeakMap<Group, Set<number>>();
  /** Marks for one look at a line, told apart by its number: the meaning each property had where the look met it first, and its place among the differing ones. */
  private readonly seen: Int32Array;
  private readonly meant: Int32Array;
  private readonly differs: Int32Array;
  private readonly place: Int32Array;
  private step = 0;
  private last: Look | undefined;

  /** `schemas`: the definition of each type, in the order of the types' names. */
  constructor(schemas: ReadonlyArray<Definition>) {
    this.gives = new Int32Array(schemas.length);
    const declarers = new Map<string, number>();
    schemas.forEach((schema, i) => {
      let gives = Object.keys(objectOf(schema['rules'])).length;
      for (const [name, definition] of Object.entries(objectOf(schema['propertySchemas']))) {
        declarers.set(name, (declarers.get(name) ?? 0) + 1);
        gives += 1 + (listIn(objectOf(definition))?.length ?? 0);
      }
      this.gives[i] = gives;
    });
    const shared: string[] = [];
    for (const [name, count] of declarers) if (count > 1) shared.push(name);
    this.properties = shared.sort();
    const ids = new Map(this.properties.map((name, i) => [name, i] as const)), meanings = new Map<string, number>();
    this.declared = schemas.map((schema, owner) => {
      const mine: Declaration[] = [];
      for (const [name, raw] of Object.entries(objectOf(schema['propertySchemas']))) {
        const property = ids.get(name);
        if (property === undefined) continue;
        const definition = objectOf(raw), carries = definition['carries'];
        const meaning = JSON.stringify([definition['type'] ?? null, carries ?? null, listIn(definition) ?? null]);
        if (!meanings.has(meaning)) meanings.set(meaning, meanings.size);
        mine.push(new Declaration(owner, property, definition, carries === undefined ? undefined : JSON.stringify(carries), meanings.get(meaning)!));
      }
      return mine.sort((a, b) => a.property - b.property);
    });
    this.seen = new Int32Array(this.properties.length);
    this.meant = new Int32Array(this.properties.length);
    this.differs = new Int32Array(this.properties.length);
    this.place = new Int32Array(this.properties.length);
  }

  judge(hierarchy: Hierarchy, group: number, add: (steps: number) => boolean): readonly number[] {
    const look = this.lookAt(hierarchy, group), { members, parents } = look.group;
    if (look.verdict) {
      if (!add(members.length * look.verdict.steps)) return NONE;
      if (look.verdict.apart) this.apart.set(look.group, look.verdict.apart);
      return look.verdict.isContradicted ? members : NONE;
    }
    let steps = 0;
    for (const one of look.shared) {
      const more = this.stepsOf(look, one);
      steps += more;
      if (!add(more)) return NONE;
    }
    let all = false;
    const some = new Set<number>(), apartAbove: Array<ReadonlySet<number>> = [];
    for (const p of parents) { const theirs = this.apart.get(hierarchy.groups[p]!); if (theirs) apartAbove.push(theirs); }
    for (const one of look.shared) {
      let apart = apartAbove.some(theirs => theirs.has(one.property));
      this.eachPair(look, one, (_x, _y, reason) => { all = true; if (reason === 'enum-empty') apart = true; });
      if (apart) this.noteApart(look.group, one.property);
      else if (this.withoutCommonValue(look, one)) all = true;
      // Between equivalents each answers for its own list: only the one that lists more contradicts.
      if (!all && one.ours.length > 1) for (const x of one.ours) if (one.ours.some(y => y !== x && widens(x, y))) some.add(x.owner);
    }
    // A bare group has no list of its own to widen, so all of its types contradict or none does.
    if (look.isBare) look.verdict = { steps: steps / members.length, isContradicted: all, apart: this.apart.get(look.group) };
    return all ? members : ascending([...some]);
  }

  /** Each contradiction of the type `type`, by property: of what it declares itself first, then between two it inherits, then of all lists together. */
  eachOf(hierarchy: Hierarchy, type: number, visit: (conflict: PropertyConflict) => void): void {
    const look = this.lookAt(hierarchy, hierarchy.groupOf[type]!), nameOf = (d: Declaration): string => hierarchy.names[d.owner]!;
    for (const one of look.shared) {
      const property = this.properties[one.property]!, mine = one.ours.find(d => d.owner === type);
      if (mine) {
        for (const other of one.by) {
          const reason = other === mine ? undefined : clash(mine, other) ?? (widens(mine, other) ? 'enum-widens' : undefined);
          if (reason) visit({ property, reason, name: nameOf(other), say: where =>
            `${where} declares property ${q(property)} ${saidBy(reason, mine.definition)}, and ${q(nameOf(other))}, which it inherits, declares it ${saidBy(reason, other.definition)}: `
            + 'a subtype may narrow a property, never redefine it' });
        }
      }
      this.eachPair(look, one, (x, y, reason) => {
        if (x === mine || y === mine) return;
        visit({ property, reason: 'parents-disagree', name: nameOf(x), among: () => [nameOf(x), nameOf(y)], say: where =>
          `${where} inherits property ${q(property)} ${saidBy(reason, x.definition)} from ${q(nameOf(x))} and ${saidBy(reason, y.definition)} from ${q(nameOf(y))}: declare it one way in both` });
      });
      const lists = this.apart.get(look.group)?.has(one.property) ? undefined : this.withoutCommonValue(look, one);
      if (!lists) continue;
      const inTurn = mine?.values ? [mine, ...lists.filter(d => d !== mine)] : lists;
      visit({ property, reason: 'enum-empty', name: nameOf(inTurn[emptyAt(inTurn)]!), among: () => inTurn.map(nameOf), say: where =>
        `${where} gives property ${q(property)} enums with no value in common: ${firstOf(inTurn.map(d => `${q(nameOf(d))} ${saidBy('enum-empty', d.definition)}`))}: `
        + 'every value would be refused, so declare them so that one value is in all of them' });
    }
  }

  private noteApart(group: Group, property: number): void {
    const held = this.apart.get(group);
    if (held) held.add(property); else this.apart.set(group, new Set([property]));
  }

  /**
   * The line of a group. The last look is kept: the types of one group are asked about one after another, and types below the same parents that declare
   * nothing others declare, as most types of a wide hierarchy do, inherit the same.
   */
  private lookAt(hierarchy: Hierarchy, number: number): Look {
    const group = hierarchy.groups[number]!, { last } = this;
    if (last?.group === group) return last;
    const isBare = group.members.every(m => this.declared[m]!.length === 0);
    const isTwin = isBare && last?.isBare === true && last.hierarchy === hierarchy && sameNumbers(last.group.parents, group.parents);
    return this.last = isTwin ? last.again(number, group) : this.lookAnew(new Look(hierarchy, number, group, isBare));
  }

  /** Fills `look` with the properties that the types of its line do not all say alike. */
  private lookAnew(look: Look): Look {
    const { hierarchy, group } = look, step = ++this.step, lines: Array<readonly Declaration[]> = [];
    // The group's own types first, so their declarations stand in front of those from above.
    for (const m of group.members) if (this.declared[m]!.length > 0) lines.push(this.declared[m]!);
    for (const a of group.above) for (const m of hierarchy.groups[a]!.members) if (this.declared[m]!.length > 0) lines.push(this.declared[m]!);
    const differing: number[] = [], by: Declaration[][] = [];
    for (const line of lines) for (const { property, meaning, empty } of line) {
      if (this.seen[property] !== step) { this.seen[property] = step; this.meant[property] = meaning; }
      else if ((this.meant[property] !== meaning || empty) && this.differs[property] !== step) {
        this.differs[property] = step;
        this.place[property] = differing.length;
        differing.push(property);
        by.push([]);
      }
    }
    if (differing.length === 0) return look;
    for (const line of lines) for (const d of line) if (this.differs[d.property] === step) by[this.place[d.property]!]!.push(d);
    look.shared = ascending(differing).map(property => {
      const all = by[this.place[property]!]!;
      let own = 0;
      while (own < all.length && look.isOurs(all[own]!)) own += 1;
      const oneParent = look.heldByOneParent(own === 0 ? inOrder(all) : all.slice(own));
      return { property, ours: own === 0 ? NO_DECLARATIONS : all.slice(0, own), by: inOrder(all), oneParent };
    });
    return look;
  }

  /**
   * What comparing `one` counts for all types of the group (the fourth thing the size counts): for each type every pair of the declarations it inherits,
   * unless they are all alike or one parent's line holds them all.
   */
  private stepsOf(look: Look, { by, ours, oneParent }: Shared): number {
    const every = pairSteps(by);
    // A type that declares nothing of it inherits every declaration.
    let steps = ours.length === 0 && oneParent ? 0 : (look.group.members.length - ours.length) * every;
    const isOnePair = by.length <= 2;
    if (isOnePair || (ours.length === 1 && oneParent)) return steps;
    const times = new Map<number, number>();
    for (const d of by) times.set(d.meaning, (times.get(d.meaning) ?? 0) + 1);
    for (const mine of ours) {
      const alike = times.size === 1 || (times.size === 2 && times.get(mine.meaning) === 1);
      if (alike && !by.find(d => d !== mine)!.empty) continue;
      steps += every;
      for (const d of by) if (d !== mine) steps -= 1 + Math.min(d.listed, mine.listed);
    }
    return steps;
  }

  /** Each pair of declarations of `one` that contradicts and that no parent's line holds: this group is the first to have both. */
  private eachPair(look: Look, { by, ours, oneParent }: Shared, visit: (x: Declaration, y: Declaration, reason: PropertyReason) => void): void {
    const isInherited = ours.length === 0;
    if (isInherited && oneParent) return;
    // What the types above declare is compared with one another only where a pair of it can contradict and no parent's line has compared it already:
    // declarations that all say one thing are not counted, so they are not walked either.
    const above = isInherited ? by : by.filter(d => !look.isOurs(d)), said = above[0];
    const isSettledAbove = oneParent || (said !== undefined && !said.empty && above.every(d => d.meaning === said.meaning));
    // The only pair there is was asked about already, for `oneParent`.
    const isOnePair = by.length === 2;
    for (const x of by) {
      const mine = !isInherited && look.isOurs(x);
      for (const y of mine || !isSettledAbove ? by : ours) {
        if (y.owner <= x.owner) continue;
        const theirs = !isInherited && look.isOurs(y);
        const reason = clash(x, y) ?? ((mine && !theirs && widens(x, y)) || (theirs && !mine && widens(y, x)) ? 'enum-widens' : undefined);
        if (reason && (mine || theirs || isOnePair || !look.heldByOneParent([x, y]))) visit(x, y, reason);
      }
    }
  }

  /**
   * The lists of `one`, when each two of them share a value (the caller knows that), all of them together share none, and no parent's line holds them all.
   */
  private withoutCommonValue(look: Look, { by, ours, oneParent }: Shared): readonly Declaration[] | undefined {
    if (by.length < THREE_LISTS) return undefined;
    const lists = by.filter(d => d.values);
    if (lists.length < THREE_LISTS || emptyAt(lists) === -1) return undefined;
    return ours.some(d => d.values) || !(oneParent || look.heldByOneParent(lists)) ? lists : undefined;
  }
}
