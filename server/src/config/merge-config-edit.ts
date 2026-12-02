/**
 * What config.json holds when the server and another hand both changed it since the version they started from (`Q-1044`).
 *
 * The server writes the whole file from the copy it holds. An operator's edit that landed after the server last read the file used to be
 * erased by that write, and the result was recorded as the server's own, so nothing reloaded it and nothing said so. The loader asks this
 * module at the moment it replaces the file: `base` is the file as the server last read or wrote it, `theirs` the file as it is now, `ours`
 * the copy being written.
 *
 * The rule, per value:
 * - one side left it as it was in `base`: the other side's value is taken (a removal included);
 * - both are objects: merged key by key;
 * - both are lists of records with a unique string `id` (spaces, tokens, networks, views): merged record by record, in their order and then
 *   the server's additions;
 * - otherwise both changed it differently: the server's value is kept and the path is returned in `conflicts`, so the caller can say so.
 *   The server's value wins because it is what the running instance acts on; the operator's edit is named, never dropped in silence.
 *
 * Pure: none of the three inputs is changed, and the result shares no object with them.
 */

/** A JSON value as config.json can hold it. */
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** The merged config and the paths both sides changed differently, where the server's value was kept. */
export interface ConfigEditMerge {
  merged: Record<string, unknown>;
  conflicts: string[];
}

const ABSENT = Symbol('absent');
type Slot = Json | typeof ABSENT;

function isObject(v: Slot): v is { [key: string]: Json } {
  return v !== ABSENT && v !== null && typeof v === 'object' && !Array.isArray(v);
}

function same(a: Slot, b: Slot): boolean {
  if (a === ABSENT || b === ABSENT) return a === b;
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i]!));
  if (isObject(a)) {
    if (!isObject(b)) return false;
    const ak = Object.keys(a);
    const bk = Object.keys(b);
    return ak.length === bk.length && ak.every(k => Object.prototype.hasOwnProperty.call(b, k) && same(a[k]!, b[k]!));
  }
  return false;
}

function copy<T extends Slot>(v: T): T {
  return v === ABSENT ? v : (structuredClone(v) as T);
}

/** The records of a list by their `id`, or `null` when the list is not a list of records with unique string ids. */
function byId(list: Slot): Map<string, Json> | null {
  if (list === ABSENT) return new Map();
  if (!Array.isArray(list)) return null;
  const map = new Map<string, Json>();
  for (const item of list) {
    if (!isObject(item) || typeof item['id'] !== 'string' || map.has(item['id'])) return null;
    map.set(item['id'], item);
  }
  return map;
}

function mergeValue(base: Slot, theirs: Slot, ours: Slot, at: string, conflicts: string[]): Slot {
  if (same(ours, base)) return copy(theirs);
  if (same(theirs, base) || same(theirs, ours)) return copy(ours);
  if (isObject(theirs) && isObject(ours)) {
    const b = isObject(base) ? base : {};
    const out: { [key: string]: Json } = {};
    const keys = new Set([...Object.keys(theirs), ...Object.keys(ours), ...Object.keys(b)]);
    for (const key of keys) {
      const v = mergeValue(Object.hasOwn(b, key) ? b[key]! : ABSENT, Object.hasOwn(theirs, key) ? theirs[key]! : ABSENT,
        Object.hasOwn(ours, key) ? ours[key]! : ABSENT, at ? `${at}.${key}` : key, conflicts);
      if (v !== ABSENT) out[key] = v;
    }
    return out;
  }
  if (Array.isArray(theirs) && Array.isArray(ours)) {
    const b = byId(base);
    const t = byId(theirs);
    const o = byId(ours);
    if (b && t && o) {
      const out: Json[] = [];
      // A record neither side still holds is gone; it needs no slot.
      const order = [...t.keys(), ...[...o.keys()].filter(id => !t.has(id))];
      for (const id of order) {
        const v = mergeRecord(b.get(id) ?? ABSENT, t.get(id) ?? ABSENT, o.get(id) ?? ABSENT, `${at}[id=${id}]`, conflicts);
        if (v !== ABSENT) out.push(v);
      }
      return out;
    }
  }
  conflicts.push(at);
  return copy(ours);
}

/** One record of an id-keyed list: like any value, except that a record one side removed and the other changed is a conflict by its id. */
function mergeRecord(base: Slot, theirs: Slot, ours: Slot, at: string, conflicts: string[]): Slot {
  if ((theirs === ABSENT || ours === ABSENT) && !same(theirs, ours) && !same(theirs, base) && !same(ours, base)) {
    conflicts.push(at);
    return copy(ours);
  }
  return mergeValue(base, theirs, ours, at, conflicts);
}

/**
 * Merge config.json three ways: `base` the file as the server last read or wrote it, `theirs` the file now, `ours` the copy being written.
 * Answers the merged config and every path both sides changed differently (the server's value kept there).
 */
export function mergeConfigEdit(base: unknown, theirs: unknown, ours: unknown): ConfigEditMerge {
  const conflicts: string[] = [];
  const merged = mergeValue(base as Json, theirs as Json, ours as Json, '', conflicts);
  return { merged: (isObject(merged) ? merged : copy(ours as Json)) as Record<string, unknown>, conflicts };
}
