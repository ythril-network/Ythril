/**
 * The terms a space's own schema declares, by address, with every type or property that has the address: the reverse reading's index (`term-reverse.ts`).
 *
 * ## What it prevents
 *
 * An index that lists, under the address of each property, every type that inherits it is as large as everything all types inherit together, and it was made
 * anew for every request that reads an address. Here the index holds what the schema writes down: each type, each property under the type that names its
 * address, each inverse name. Which other types hold a property is worked out for the address somebody asks about, and kept for the next ask (Q-1256).
 *
 * ## The rule
 *
 * - An address answers each type that has it, each property that has it for each type that holds the property there (`holdersOfNamer`), and each inverse name:
 *   a statement under `ownedBy`, the declared inverse of `owns`, is the declared edge turned round, and the write path stores it as that edge.
 * - Each owner once, in the order the schema declares the types; of one type itself first, then its properties by name, then its inverse name.
 * - The empty name is no owner: no address the export writes names it.
 *
 * Pure: it reads only the meta it is handed, and what it keeps are answers about that meta.
 */
import { KNOWLEDGE_TYPES, type SpaceMeta } from '@ythril-network/schema';
import { byCodePoint, LruMap } from '@ythril-network/schema/internal';
import { holdersOfNamer, namesPropertyAddress, ownIriOfProperty } from './property-home.js';
import { resolveTermIri, type TermOwner } from './term-iri.js';

/** How many asked addresses are kept, the least recently asked dropped first, and how many owners they may have together. */
const KEPT_ADDRESSES_MAX = 4_096;
const KEPT_OWNERS_MAX = 100_000;

/** What a type stands for at an address, in the order its own owners are answered in. */
const ITSELF = 0, PROPERTY = 1, INVERSE = 2;

/** An owner with its place in the answer: of its type among all types, and of itself among what the type stands for. */
interface Placed { readonly owner: TermOwner; readonly type: number; readonly as: number }

const inPlace = (a: Placed, b: Placed): number => a.type - b.type || a.as - b.as || byCodePoint(a.owner.prop ?? '', b.owner.prop ?? '');
const nameOf = ({ kind, type, prop }: TermOwner): string => JSON.stringify([kind, type, prop]);
/** `placed` with each owner once, at the first place it is named. */
function eachOnce(placed: readonly Placed[]): Placed[] {
  const found = new Map<string, Placed>();
  for (const one of placed) { const name = nameOf(one.owner); if (!found.has(name)) found.set(name, one); }
  return [...found.values()];
}

type DeclaredType = { propertySchemas?: Record<string, unknown>; inverseOf?: unknown } | undefined;

export class DeclaredTerms {
  private readonly byAddress = new Map<string, Placed[]>();
  /** The place of each type, by kind. */
  private readonly places = new Map<string, Map<string, number>>();
  /** Private to the language, not to the type alone: a read changes nothing that a holder of the names can see. */
  readonly #answers = new LruMap<string, readonly TermOwner[]>(KEPT_ADDRESSES_MAX, undefined, { weigh: owners => owners.length, maxWeight: KEPT_OWNERS_MAX });

  constructor(private readonly meta: SpaceMeta) {
    const kinds = (meta.typeSchemas ?? {}) as Record<string, Record<string, DeclaredType> | undefined>;
    let place = 0;
    for (const kind of KNOWLEDGE_TYPES) {
      const types = Object.hasOwn(kinds, kind) ? kinds[kind] ?? {} : {}, places = new Map<string, number>();
      this.places.set(kind, places);
      for (const [type, def] of Object.entries(types)) {
        places.set(type, place);
        if (type !== '') this.add(resolveTermIri(meta, kind, type), { owner: { kind, type }, type: place, as: ITSELF });
        for (const prop of Object.keys(def?.propertySchemas ?? {})) {
          if (prop === '' || !namesPropertyAddress(meta, kind, type, prop)) continue;
          // The empty name derives no address, and a property under it can still set one that the types below hold.
          const address = type === '' ? ownIriOfProperty(meta, kind, type, prop) : resolveTermIri(meta, kind, type, prop);
          if (address !== undefined) this.add(address, { owner: { kind, type, prop }, type: place, as: PROPERTY });
        }
        const inverse = kind === 'edge' && type !== '' ? def?.inverseOf : undefined;
        if (typeof inverse === 'string' && inverse !== '' && !Object.hasOwn(types, inverse)) {
          this.add(resolveTermIri(meta, kind, inverse), { owner: { kind, type: inverse }, type: place, as: INVERSE });
        }
        place += 1;
      }
    }
  }

  /** Every type, property and inverse name that has `address`; `undefined` for an address the schema gives nothing. */
  ownersOf(address: string): readonly TermOwner[] | undefined {
    const held = this.#answers.get(address);
    if (held) return held;
    const declared = this.byAddress.get(address);
    if (!declared) return undefined;
    // Most addresses are named once, and one term gives each type one time: only several can say the same owner twice.
    const found = declared.length === 1 ? [...this.holding(declared[0]!)] : eachOnce(declared.flatMap(term => this.holding(term)));
    if (found.length === 0) return undefined;
    const owners = Object.freeze(found.sort(inPlace).map(({ owner }) => Object.freeze(owner)));
    this.#answers.set(address, owners);
    return owners;
  }

  private add(address: string, term: Placed): void {
    const held = this.byAddress.get(address);
    if (held) held.push(term); else this.byAddress.set(address, [term]);
  }

  /** `term` itself, or the property it is for every type that holds it. */
  private holding(term: Placed): readonly Placed[] {
    const { kind, type, prop } = term.owner;
    if (prop === undefined || type === null) return [term];
    const places = this.places.get(kind);
    return holdersOfNamer(this.meta, kind, type).filter(holder => holder !== '')
      .map(holder => ({ owner: { kind, type: holder, prop }, type: places?.get(holder) ?? term.type, as: PROPERTY }));
  }
}
