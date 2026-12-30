/**
 * The classes a schema file makes a class inherit from, read from its statements before any type is built.
 *
 * ## What it prevents
 *
 * - **An address taken for a type's own that is its ancestor's.** A shape of a sub-type whose path is the address a class above it holds a property at
 *   is the sub-type's redeclaration of it, and so is an `iri` of the sub-type's own at such an address (bundle-277 H2, design Q2). Both readers ask here.
 * - **A whole line of classes held for each class of it.** N classes in one line would be N squared entries. A walk takes in the nearest
 *   {@link INHERITED_FROM_MAX} classes and says when it left one out ({@link Inherited.cut}), and one walk is held at a time.
 * - **A walk where a number answers.** Most properties are held by one type alone, so the reader asks no more than whether a walk would be cut
 *   ({@link ClassLines.isCut}), which the classes directly above answer for most classes.
 *
 * Pure.
 */
import type { Node, Store } from './schema-from-rdf-store.js';
import { OWL, RDFS } from './schema-from-rdf-store.js';
import type { Items, Texts } from './schema-from-rdf-texts.js';

/**
 * How many classes one walk takes in: the nearest ones, a line read as far as this and no further. A class past the bound is read by the ancestors
 * within it. The bound is exact: no walk, nor the equivalents of one class, adds a class past it. The reader names every `iri` it could not place by the
 * ancestors it read as `too-large` (`dropInheritedIri`): the `iri` is left out, and the statement is named and not taken.
 */
export const INHERITED_FROM_MAX = 256;
/** In place of the number of classes a class inherits from, when they are more than a walk takes in. */
const PAST_THE_BOUND = Infinity;

/**
 * A class and the classes the file makes it equivalent to, either way, transitively, nearest first: at most {@link INHERITED_FROM_MAX}, `cut` when one
 * was left out. Held for each class of a group, so it is the list alone.
 */
interface Group { readonly members: Items<Node>; readonly cut: boolean }
/** The classes the file joins to one class: those above it, and its equivalents, stated by it and of it (an equivalence holds both ways), in file order. */
interface Links {
  readonly above: Items<Node>; readonly same: Items<Node>; readonly sameOf: Items<Node>;
  /** Its equivalents, once asked for. */
  group?: Group;
  /** The classes above it are asked before it is answered itself. */
  asked?: true;
  /** It inherits from at most so many classes, {@link PAST_THE_BOUND} when a walk leaves one out. */
  most?: number;
}

/** The classes one class inherits from, nearest first, walked no further than they are asked for. */
export class Inherited {
  readonly #classes: Items<Node>;
  readonly #set = new Set<Node>();
  readonly #walk: Generator<Node, boolean>;
  #cut: boolean | undefined;

  /** `walk` hands out the classes one after the other, reading those handed out already, and answers whether it left one out. */
  constructor(texts: Texts, walk: (classes: Items<Node>, set: ReadonlySet<Node>) => Generator<Node, boolean>) {
    this.#classes = texts.list();
    this.#walk = walk(this.#classes, this.#set);
  }

  #next(): Node | undefined {
    const { value, done } = this.#walk.next();
    if (done === true) { this.#cut = value; return undefined; }
    this.#classes.add(value);
    this.#set.add(value);
    return value;
  }
  #end(): void { while (!this.isWhole) this.#next(); }

  /** Has the walk ended? */
  get isWhole(): boolean { return this.#cut !== undefined; }
  /** Did the walk leave a class out because of {@link INHERITED_FROM_MAX}? */
  get cut(): boolean { this.#end(); return this.#cut === true; }
  get size(): number { this.#end(); return this.#set.size; }
  has(node: Node): boolean { this.#end(); return this.#set.has(node); }
  each(): Generator<Node, void, undefined> { this.#end(); return this.#classes.each(); }
  /** Does one of them fit? The walk ends at the first that does. */
  some(fits: (node: Node) => boolean): boolean {
    if (this.#classes.some(fits)) return true;
    while (!this.isWhole) {
      const node = this.#next();
      if (node !== undefined && fits(node)) return true;
    }
    return false;
  }
}

/** The lines of classes of one file. */
export class ClassLines {
  #links: ReadonlyMap<Node, Links> | undefined;
  /** The last answer of {@link above}: a type's properties are read one after the other. */
  #last: { readonly node: Node; readonly inherited: Inherited } | undefined;

  constructor(readonly store: Store) {}

  /** The links of the file's classes, made once, so a walk looks at the links of a class and not at all the file says about it. */
  #linksOf(node: Node): Links | undefined {
    if (this.#links === undefined) {
      const { texts } = this.store;
      const links = new Map<Node, Links>();
      const at = (of: Node): Links => {
        let held = links.get(of);
        if (held === undefined) { texts.keep(); held = { above: texts.list(), same: texts.list(), sameOf: texts.list() }; links.set(of, held); }
        return held;
      };
      const [above, same] = [RDFS('subClassOf'), OWL('equivalentClass')];
      for (const { subject, predicate, object } of this.store.all.each()) {
        if (subject.kind !== 'iri' || object.kind !== 'iri') continue;
        if (predicate.is(above)) at(subject).above.add(object);
        else if (predicate.is(same)) { at(subject).same.add(object); at(object).sameOf.add(subject); }
      }
      this.#links = links;
    }
    return this.#links.get(node);
  }

  /** The equivalents of `node` with itself, nearest first; `undefined` when the file makes it equivalent to none. */
  #groupOf(node: Node): Group | undefined {
    const links = this.#linksOf(node);
    if (links === undefined || links.same.size + links.sameOf.size === 0) return undefined;
    return links.group ??= this.#groupFrom(node);
  }
  #groupFrom(node: Node): Group {
    const members = this.store.texts.list<Node>();
    const set = new Set<Node>();
    const add = (c: Node): void => { set.add(c); members.add(c); };
    add(node);
    const stack = [node];
    for (let at = stack.pop(); at !== undefined; at = stack.pop()) {
      const links = this.#linksOf(at);
      if (links === undefined) continue;
      for (const list of [links.same, links.sameOf]) {
        for (const c of list.each()) {
          if (set.has(c)) continue;
          if (set.size >= INHERITED_FROM_MAX) return { members, cut: true };
          add(c);
          stack.push(c);
        }
      }
    }
    return { members, cut: false };
  }

  /**
   * The classes the file makes `node` inherit from: the classes its `rdfs:subClassOf` statements reach, and those of the classes it is equivalent to,
   * with every class they are equivalent to, transitively; never the class itself or its own equivalents (two equivalent types are no ancestors of one
   * another: both name a property both declare).
   */
  above(node: Node): Inherited {
    if (this.#last?.node !== node) this.#last = { node, inherited: new Inherited(this.store.texts, (classes, set) => this.#walk(node, classes, set)) };
    return this.#last.inherited;
  }
  *#walk(start: Node, classes: Items<Node>, set: ReadonlySet<Node>): Generator<Node, boolean> {
    const group = this.#groupOf(start);
    const own = new Set<Node>(group?.members.each() ?? [start]);
    const known = (c: Node): boolean => set.has(c) || own.has(c);
    let cut = group?.cut === true;
    for (const list of [own, classes]) {
      for (const at of list instanceof Set ? list : list.each()) {
        const links = this.#linksOf(at);
        if (links === undefined) continue;
        for (const parent of links.above.each()) {
          // A class was added with all it is equivalent to, unless the bound left one out.
          if (!cut && known(parent)) continue;
          const equals = this.#groupOf(parent);
          if (equals?.cut === true) cut = true;
          for (const c of equals?.members.each() ?? [parent]) {
            if (known(c)) continue;
            if (set.size >= INHERITED_FROM_MAX) return true;
            yield c;
          }
        }
      }
    }
    return cut;
  }

  /**
   * Would a walk from `node` leave a class out? What is known of the classes directly above it answers for most classes, each of them asked once:
   *
   * - A class inherits from no more classes than those above it do together, with their equivalents and themselves. When these are few, no walk is cut.
   * - A walk is cut when one from a class above it is, and that class has as many equivalents as this one: all it inherits from is inherited here too,
   *   but for the equivalents of this one where the two lie in a ring.
   *
   * Only a class neither of them answers for is walked.
   */
  isCut(node: Node): boolean {
    const todo = [node];
    for (let at = todo.at(-1); at !== undefined; at = todo.at(-1)) {
      const links = this.#linksOf(at);
      if (links === undefined || links.most !== undefined) { todo.pop(); continue; }
      if (links.asked === undefined) {
        links.asked = true;
        for (const parent of this.#parentsOf(at)) todo.push(parent);
        continue;
      }
      links.most = this.#mostAbove(at);
      todo.pop();
    }
    return this.#linksOf(node)?.most === PAST_THE_BOUND;
  }
  /** The classes directly above `node` and its equivalents, as often as the file says so. */
  *#parentsOf(node: Node): Generator<Node, void> {
    for (const member of this.#groupOf(node)?.members.each() ?? [node]) yield* this.#linksOf(member)?.above.each() ?? [];
  }
  #mostAbove(node: Node): number {
    const own = this.#groupOf(node);
    if (own?.cut === true) return PAST_THE_BOUND;
    let sum = 0;
    for (const parent of this.#parentsOf(node)) {
      const links = this.#linksOf(parent);
      const most = links === undefined ? 0 : links.most;
      const size = this.#groupOf(parent)?.members.size ?? 1;
      if (most === PAST_THE_BOUND && size >= (own?.members.size ?? 1)) return PAST_THE_BOUND;
      // A class of a ring is asked before the one above it is answered: nothing is known of that one.
      sum += (most ?? PAST_THE_BOUND) + size;
    }
    if (sum <= INHERITED_FROM_MAX) return sum;
    const inherited = this.above(node);
    return inherited.cut ? PAST_THE_BOUND : inherited.size;
  }
}
