/**
 * A compressed bitmap of unsigned 32-bit integers, in the Roaring layout, written here (Q-961, slice S1; design pick b: no dependency, no
 * native addon).
 *
 * ## The question it answers
 *
 * "Which of these numbers are in the set, and what is left after this intersection?" The star engine keeps, per (predicate, object), the
 * dense numbers of the subjects that state it, and answers a star by intersecting those sets; this module is the set.
 *
 * ## The layout
 *
 * A value's high 16 bits pick a chunk; its low 16 bits are kept in the chunk's container. A container is an **array** (sorted `Uint16Array`)
 * while it holds at most {@link ARRAY_MAX} values, and a **bitset** (65 536 bits) above that, so a chunk never costs more than 8 KiB and a
 * sparse one costs two bytes a value. Every operation leaves each container in the shape its size calls for and drops empty ones: no
 * caller converts, so no caller can forget to.
 *
 * ## What it prevents
 *
 * - **A value outside the range stored as another.** `add` and the builders refuse anything that is not a whole number from 0 to 2^32 - 1;
 *   a negative or fractional number would otherwise be cut to a different value silently.
 * - **An unsorted build.** {@link Bitmap.fromSorted} refuses values that do not rise strictly, instead of building containers that answer
 *   wrongly.
 * - **An operand changed by an operation.** `and`, `or` and `andNot` answer a new bitmap and never share a container with an operand that
 *   a later `add` or `remove` could change.
 */

/** The most values an array container holds; one more and it is a bitset. */
export const ARRAY_MAX = 4_096;
/** The values one chunk spans: a value's chunk is its high 16 bits. */
const CHUNK = 65_536;
const LOW_MASK = 0xffff;
const BITSET_WORDS = 2_048;
const WORD_BITS = 32;
const WORD_SHIFT = 5;
const WORD_MASK = 31;
const MAX_VALUE = 0xffff_ffff;
/** Bytes of the serialised header (cookie and container count) and per container (key, cardinality, offset), as Roaring's format has them. */
const HEADER_BYTES = 8;
const PER_CONTAINER_BYTES = 8;
const ARRAY_VALUE_BYTES = 2;
const BITSET_BYTES = BITSET_WORDS * 4;
/** The bytes a container object and its slot cost in memory beyond its values (an estimate of V8's object and typed-array headers). */
const CONTAINER_OVERHEAD_BYTES = 96;
const BITMAP_OVERHEAD_BYTES = 64;
/** The bytes of one chunk key and its container slot in the two arrays. */
const KEY_SLOT_BYTES = 16;

interface ArrayContainer { kind: 'array'; values: Uint16Array; size: number }
interface BitsetContainer { kind: 'bitset'; words: Uint32Array; size: number }
type Container = ArrayContainer | BitsetContainer;

/** The shifts of the parallel bit count: pairs, nibbles, and the top byte that holds the sum. */
const PAIR_SHIFT = 2;
const NIBBLE_SHIFT = 4;
const TOP_BYTE_SHIFT = 24;
function popcount(x: number): number {
  let v = x - ((x >>> 1) & 0x5555_5555);
  v = (v & 0x3333_3333) + ((v >>> PAIR_SHIFT) & 0x3333_3333);
  return (Math.imul((v + (v >>> NIBBLE_SHIFT)) & 0x0f0f_0f0f, 0x0101_0101) >>> TOP_BYTE_SHIFT);
}

/** The first index of `values[0..size)` whose value is at least `x`. */
function lowerBound(values: Uint16Array, size: number, x: number): number {
  let lo = 0;
  let hi = size;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (values[mid]! < x) lo = mid + 1; else hi = mid;
  }
  return lo;
}

const arrayOf = (values: Uint16Array, size: number): ArrayContainer => ({ kind: 'array', values, size });

function toBitset(c: ArrayContainer): BitsetContainer {
  const words = new Uint32Array(BITSET_WORDS);
  for (let i = 0; i < c.size; i++) { const v = c.values[i]!; words[v >>> WORD_SHIFT]! |= 1 << (v & WORD_MASK); }
  return { kind: 'bitset', words, size: c.size };
}

function toArray(c: BitsetContainer): ArrayContainer {
  const values = new Uint16Array(c.size);
  let n = 0;
  for (let w = 0; w < BITSET_WORDS; w++) {
    let word = c.words[w]!;
    while (word !== 0) {
      const t = word & -word;
      values[n++] = (w << WORD_SHIFT) + (WORD_BITS - 1 - Math.clz32(t));
      word ^= t;
    }
  }
  return arrayOf(values, n);
}

/** A container in the shape its size calls for, or null when it is empty. */
function settled(c: Container): Container | null {
  if (c.size === 0) return null;
  if (c.kind === 'bitset' && c.size <= ARRAY_MAX) return toArray(c);
  if (c.kind === 'array' && c.size > ARRAY_MAX) return toBitset(c);
  return c;
}

function containerHas(c: Container, low: number): boolean {
  if (c.kind === 'bitset') return (c.words[low >>> WORD_SHIFT]! & (1 << (low & WORD_MASK))) !== 0;
  const at = lowerBound(c.values, c.size, low);
  return at < c.size && c.values[at] === low;
}

/** Values of `c` at or below `low`. */
function containerRank(c: Container, low: number): number {
  if (c.kind === 'array') {
    const at = lowerBound(c.values, c.size, low);
    return at < c.size && c.values[at] === low ? at + 1 : at;
  }
  const word = low >>> WORD_SHIFT;
  let n = 0;
  for (let w = 0; w < word; w++) n += popcount(c.words[w]!);
  const bit = low & WORD_MASK;
  const mask = bit === WORD_MASK ? 0xffff_ffff : ((1 << (bit + 1)) - 1);
  return n + popcount(c.words[word]! & mask);
}

/** The `i`-th smallest low value of `c` (0-based, `i < c.size`). */
function containerSelect(c: Container, i: number): number {
  if (c.kind === 'array') return c.values[i]!;
  let left = i;
  for (let w = 0; w < BITSET_WORDS; w++) {
    const n = popcount(c.words[w]!);
    if (left < n) {
      let word = c.words[w]!;
      for (let k = 0; k < left; k++) word &= word - 1;
      return (w << WORD_SHIFT) + (WORD_BITS - 1 - Math.clz32(word & -word));
    }
    left -= n;
  }
  throw new RangeError('select past the end of a container');
}

function andContainers(a: Container, b: Container): Container | null {
  if (a.kind === 'array' && b.kind === 'array') {
    const out = new Uint16Array(Math.min(a.size, b.size));
    let i = 0, j = 0, n = 0;
    while (i < a.size && j < b.size) {
      const x = a.values[i]!, y = b.values[j]!;
      if (x === y) { out[n++] = x; i++; j++; } else if (x < y) i++; else j++;
    }
    return settled(arrayOf(out, n));
  }
  if (a.kind === 'array' || b.kind === 'array') {
    const arr = (a.kind === 'array' ? a : b) as ArrayContainer;
    const bits = (a.kind === 'array' ? b : a) as BitsetContainer;
    const out = new Uint16Array(arr.size);
    let n = 0;
    for (let i = 0; i < arr.size; i++) if (containerHas(bits, arr.values[i]!)) out[n++] = arr.values[i]!;
    return settled(arrayOf(out, n));
  }
  const words = new Uint32Array(BITSET_WORDS);
  let size = 0;
  for (let w = 0; w < BITSET_WORDS; w++) { const v = a.words[w]! & b.words[w]!; words[w] = v; size += popcount(v); }
  return settled({ kind: 'bitset', words, size });
}

function orContainers(a: Container, b: Container): Container | null {
  if (a.kind === 'array' && b.kind === 'array') {
    const out = new Uint16Array(a.size + b.size);
    let i = 0, j = 0, n = 0;
    while (i < a.size || j < b.size) {
      if (j >= b.size || (i < a.size && a.values[i]! < b.values[j]!)) out[n++] = a.values[i++]!;
      else if (i >= a.size || b.values[j]! < a.values[i]!) out[n++] = b.values[j++]!;
      else { out[n++] = a.values[i]!; i++; j++; }
    }
    return settled(arrayOf(out, n));
  }
  const words = new Uint32Array(BITSET_WORDS);
  let size = 0;
  const put = (c: Container): void => {
    if (c.kind === 'bitset') { for (let w = 0; w < BITSET_WORDS; w++) words[w]! |= c.words[w]!; return; }
    for (let i = 0; i < c.size; i++) { const v = c.values[i]!; words[v >>> WORD_SHIFT]! |= 1 << (v & WORD_MASK); }
  };
  put(a); put(b);
  for (let w = 0; w < BITSET_WORDS; w++) size += popcount(words[w]!);
  return settled({ kind: 'bitset', words, size });
}

function andNotContainers(a: Container, b: Container): Container | null {
  if (a.kind === 'array') {
    const out = new Uint16Array(a.size);
    let n = 0;
    for (let i = 0; i < a.size; i++) if (!containerHas(b, a.values[i]!)) out[n++] = a.values[i]!;
    return settled(arrayOf(out, n));
  }
  const words = a.words.slice();
  if (b.kind === 'bitset') for (let w = 0; w < BITSET_WORDS; w++) words[w]! &= ~b.words[w]!;
  else for (let i = 0; i < b.size; i++) { const v = b.values[i]!; words[v >>> WORD_SHIFT]! &= ~(1 << (v & WORD_MASK)); }
  let size = 0;
  for (let w = 0; w < BITSET_WORDS; w++) size += popcount(words[w]!);
  return settled({ kind: 'bitset', words, size });
}

function copyOf(c: Container): Container {
  return c.kind === 'array' ? arrayOf(c.values.slice(0, c.size), c.size) : { kind: 'bitset', words: c.words.slice(), size: c.size };
}

function checkValue(x: number): void {
  if (!Number.isInteger(x) || x < 0 || x > MAX_VALUE) throw new RangeError(`a bitmap holds whole numbers from 0 to ${MAX_VALUE}, not ${String(x)}`);
}

/** A set of unsigned 32-bit integers (the module docblock gives the layout). */
export class Bitmap implements Iterable<number> {
  /** The high 16 bits of each chunk, ascending, and its container at the same index. */
  private keys: number[] = [];
  private containers: Container[] = [];
  private frozen = false;

  /** A bitmap of `values` (any order, repeats allowed). */
  static from(values: Iterable<number>): Bitmap {
    const all = [...values];
    for (const x of all) checkValue(x);
    all.sort((a, b) => a - b);
    const unique: number[] = [];
    for (const x of all) if (unique.length === 0 || unique[unique.length - 1] !== x) unique.push(x);
    return Bitmap.fromSorted(unique);
  }

  /** A bitmap of `values`, which must rise strictly; built a chunk at a time without a sort. */
  static fromSorted(values: ArrayLike<number>): Bitmap {
    const bm = new Bitmap();
    let at = 0;
    let prev = -1;
    while (at < values.length) {
      const first = values[at]!;
      checkValue(first);
      const key = Math.floor(first / CHUNK);
      let end = at;
      while (end < values.length && Math.floor(values[end]! / CHUNK) === key) {
        const x = values[end]!;
        checkValue(x);
        if (x <= prev) throw new RangeError('Bitmap.fromSorted: the values do not rise strictly');
        prev = x;
        end++;
      }
      const n = end - at;
      const low = new Uint16Array(n);
      for (let i = 0; i < n; i++) low[i] = values[at + i]! & LOW_MASK;
      const c = settled(arrayOf(low, n));
      if (c) { bm.keys.push(key); bm.containers.push(c); }
      at = end;
    }
    return bm;
  }

  private indexOfKey(key: number): number {
    let lo = 0;
    let hi = this.keys.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.keys[mid]! < key) lo = mid + 1; else hi = mid;
    }
    return lo;
  }

  /**
   * Refuse every later `add` and `remove`: a bitmap the snapshot hands out is shared by every query, and one changed by a reader would
   * change every later answer. The set operations still answer new bitmaps.
   */
  freeze(): this {
    this.frozen = true;
    return this;
  }

  private refuseIfFrozen(): void {
    if (this.frozen) throw new TypeError('this bitmap is shared and frozen: build a new one with and, or or andNot');
  }

  add(x: number): void {
    this.refuseIfFrozen();
    checkValue(x);
    const key = Math.floor(x / CHUNK);
    const low = x & LOW_MASK;
    const at = this.indexOfKey(key);
    if (at === this.keys.length || this.keys[at] !== key) {
      this.keys.splice(at, 0, key);
      this.containers.splice(at, 0, arrayOf(Uint16Array.of(low), 1));
      return;
    }
    const c = this.containers[at]!;
    if (c.kind === 'bitset') {
      const w = low >>> WORD_SHIFT;
      const bit = 1 << (low & WORD_MASK);
      if ((c.words[w]! & bit) === 0) { c.words[w]! |= bit; c.size++; }
      return;
    }
    const pos = lowerBound(c.values, c.size, low);
    if (pos < c.size && c.values[pos] === low) return;
    if (c.size === c.values.length) {
      const grown = new Uint16Array(Math.min(ARRAY_MAX + 1, Math.max(4, c.size * 2)));
      grown.set(c.values.subarray(0, c.size));
      c.values = grown;
    }
    c.values.copyWithin(pos + 1, pos, c.size);
    c.values[pos] = low;
    c.size++;
    if (c.size > ARRAY_MAX) this.containers[at] = toBitset(c);
  }

  remove(x: number): void {
    this.refuseIfFrozen();
    if (!Number.isInteger(x) || x < 0 || x > MAX_VALUE) return;
    const key = Math.floor(x / CHUNK);
    const at = this.indexOfKey(key);
    if (at === this.keys.length || this.keys[at] !== key) return;
    const c = this.containers[at]!;
    const low = x & LOW_MASK;
    if (c.kind === 'bitset') {
      const w = low >>> WORD_SHIFT;
      const bit = 1 << (low & WORD_MASK);
      if ((c.words[w]! & bit) === 0) return;
      c.words[w]! &= ~bit;
      c.size--;
    } else {
      const pos = lowerBound(c.values, c.size, low);
      if (pos >= c.size || c.values[pos] !== low) return;
      c.values.copyWithin(pos, pos + 1, c.size);
      c.size--;
    }
    const s = settled(c);
    if (s === null) { this.keys.splice(at, 1); this.containers.splice(at, 1); } else this.containers[at] = s;
  }

  has(x: number): boolean {
    if (!Number.isInteger(x) || x < 0 || x > MAX_VALUE) return false;
    const key = Math.floor(x / CHUNK);
    const at = this.indexOfKey(key);
    return at < this.keys.length && this.keys[at] === key && containerHas(this.containers[at]!, x & LOW_MASK);
  }

  cardinality(): number {
    let n = 0;
    for (const c of this.containers) n += c.size;
    return n;
  }

  isEmpty(): boolean { return this.containers.length === 0; }

  /** The values in both. */
  and(other: Bitmap): Bitmap {
    const out = new Bitmap();
    let i = 0, j = 0;
    while (i < this.keys.length && j < other.keys.length) {
      const a = this.keys[i]!, b = other.keys[j]!;
      if (a === b) {
        const c = andContainers(this.containers[i]!, other.containers[j]!);
        if (c) { out.keys.push(a); out.containers.push(c); }
        i++; j++;
      } else if (a < b) i++; else j++;
    }
    return out;
  }

  /** The values in either. */
  or(other: Bitmap): Bitmap {
    const out = new Bitmap();
    let i = 0, j = 0;
    while (i < this.keys.length || j < other.keys.length) {
      const a = i < this.keys.length ? this.keys[i]! : Infinity;
      const b = j < other.keys.length ? other.keys[j]! : Infinity;
      if (a === b) {
        const c = orContainers(this.containers[i]!, other.containers[j]!);
        if (c) { out.keys.push(a); out.containers.push(c); }
        i++; j++;
      } else if (a < b) { out.keys.push(a); out.containers.push(copyOf(this.containers[i]!)); i++; }
      else { out.keys.push(b); out.containers.push(copyOf(other.containers[j]!)); j++; }
    }
    return out;
  }

  /** The values in this one and not in `other`. */
  andNot(other: Bitmap): Bitmap {
    const out = new Bitmap();
    let j = 0;
    for (let i = 0; i < this.keys.length; i++) {
      const key = this.keys[i]!;
      while (j < other.keys.length && other.keys[j]! < key) j++;
      const c = j < other.keys.length && other.keys[j] === key
        ? andNotContainers(this.containers[i]!, other.containers[j]!)
        : copyOf(this.containers[i]!);
      if (c) { out.keys.push(key); out.containers.push(c); }
    }
    return out;
  }

  /** How many values are at or below `x`. */
  rank(x: number): number {
    if (x < 0) return 0;
    const top = Math.min(Math.floor(x), MAX_VALUE);
    const key = Math.floor(top / CHUNK);
    let n = 0;
    for (let i = 0; i < this.keys.length; i++) {
      const k = this.keys[i]!;
      if (k < key) n += this.containers[i]!.size;
      else { if (k === key) n += containerRank(this.containers[i]!, top & LOW_MASK); break; }
    }
    return n;
  }

  /** The `i`-th smallest value (0-based), or `undefined` when `i` is not below the cardinality. */
  select(i: number): number | undefined {
    if (!Number.isInteger(i) || i < 0) return undefined;
    let left = i;
    for (let at = 0; at < this.keys.length; at++) {
      const c = this.containers[at]!;
      if (left < c.size) return this.keys[at]! * CHUNK + containerSelect(c, left);
      left -= c.size;
    }
    return undefined;
  }

  /** Call `fn` with every value, ascending. */
  forEach(fn: (x: number) => void): void {
    for (let at = 0; at < this.keys.length; at++) {
      const base = this.keys[at]! * CHUNK;
      const c = this.containers[at]!;
      if (c.kind === 'array') { for (let i = 0; i < c.size; i++) fn(base + c.values[i]!); continue; }
      for (let w = 0; w < BITSET_WORDS; w++) {
        let word = c.words[w]!;
        while (word !== 0) {
          const t = word & -word;
          fn(base + (w << WORD_SHIFT) + (WORD_BITS - 1 - Math.clz32(t)));
          word ^= t;
        }
      }
    }
  }

  /** Every value, ascending. */
  toArray(): number[] {
    const out: number[] = [];
    this.forEach((x) => { out.push(x); });
    return out;
  }

  *[Symbol.iterator](): Iterator<number> {
    for (let at = 0; at < this.keys.length; at++) {
      const base = this.keys[at]! * CHUNK;
      const c = this.containers[at]!;
      if (c.kind === 'array') { for (let i = 0; i < c.size; i++) yield base + c.values[i]!; continue; }
      for (let w = 0; w < BITSET_WORDS; w++) {
        let word = c.words[w]!;
        while (word !== 0) {
          const t = word & -word;
          yield base + (w << WORD_SHIFT) + (WORD_BITS - 1 - Math.clz32(t));
          word ^= t;
        }
      }
    }
  }

  /** The bytes of the bitmap in Roaring's portable form (header, per container its key, cardinality and offset, then its values). */
  serializedSizeInBytes(): number {
    let n = HEADER_BYTES + PER_CONTAINER_BYTES * this.containers.length;
    for (const c of this.containers) n += c.kind === 'array' ? ARRAY_VALUE_BYTES * c.size : BITSET_BYTES;
    return n;
  }

  /** The bytes the bitmap holds in memory: its typed arrays, and an estimate of the object headers around them. */
  memoryBytes(): number {
    let n = BITMAP_OVERHEAD_BYTES + this.keys.length * KEY_SLOT_BYTES;
    for (const c of this.containers) n += CONTAINER_OVERHEAD_BYTES + (c.kind === 'array' ? c.values.byteLength : c.words.byteLength);
    return n;
  }

  /** How many containers are arrays and how many bitsets. */
  containerCounts(): { array: number; bitset: number } {
    let array = 0;
    for (const c of this.containers) if (c.kind === 'array') array++;
    return { array, bitset: this.containers.length - array };
  }
}
