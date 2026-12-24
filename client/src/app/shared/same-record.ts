/**
 * What the forms and the properties editor tell each other about an object of property values (Q-1209).
 *
 * A form hands the editor a new object when the record gets another type, and when a save's answer takes a property out. It also does so for
 * the next record a person opens. The editor has to tell them apart: what the person is typing belongs to the first record only, and two
 * records can hold equal values. The form in turn has to know which values the person typed: a typed 0 looks like the start value 0.
 */
const origins = new WeakMap<object, object>();
const typed = new WeakMap<object, ReadonlySet<string>>();
const stored = new WeakMap<object, ReadonlySet<string>>();

/** `result` holds the values of the record that `from` held. */
export function sameRecord<T extends object>(result: T, from: object): T {
  if (result !== from) {
    origins.set(result, from);
    typed.set(result, typedIn(from));
  }
  return result;
}

/** Whether `values` came from `from` for the same record, over however many steps: each one makes a new object. */
export function isSameRecord(values: object, from: object): boolean {
  for (let origin = origins.get(values); origin; origin = origins.get(origin)) if (origin === from) return true;
  return false;
}

/** The person typed or chose the values of `keys` in `values`. */
export function noteTyped(values: object, keys: Iterable<string>): void {
  typed.set(values, new Set(keys));
}

export function typedIn(values: object): ReadonlySet<string> {
  return typed.get(values) ?? new Set();
}

/** The record has the values of `keys` in `values` as they are, so a declared type no longer makes others of them: a save may have stored them. */
export function noteStored(values: object, keys: Iterable<string>): void {
  stored.set(values, new Set(keys));
}

export function storedIn(values: object): ReadonlySet<string> {
  return stored.get(values) ?? new Set();
}
