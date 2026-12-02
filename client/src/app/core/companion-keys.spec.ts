/**
 * The client's hand-kept mirror of the naming rule agrees with the schema package's (Q-1004, review of the bundle).
 *
 * ## The rule
 *
 * `isCompanionOfMarked` (`companion-keys.ts`) answers the properties editor's first paint, before the lazy rules module has loaded; once it
 * has, the editor asks the package (`companionOf`). The two must say the same about every key, or the "not declared" mark of a key flickers
 * when the rules arrive. A key is a companion of a marked property exactly when the package reads it as anything but a plain value:
 * a language, a unit, or a companion that breaks the rule (a bad tag, a unit on text, a language on a quantity), each of which has a row of
 * its own and is never "not declared".
 *
 * The table runs every shape of key the naming rule distinguishes through both and asserts they agree, and that the answers are the ones
 * written out here (a change that moves both together still fails).
 */
import { describe, expect, it } from 'vitest';
import { companionOf } from '@ythril-network/schema';
import type { PropertySchema } from './api.types';
import { isUndeclared } from './companion-rules';
import { isCompanionOfMarked } from './companion-keys';

const SCHEMA: Record<string, PropertySchema> = {
  label: { type: 'string', carries: { kind: 'languages' } },
  weight: { type: 'number', carries: { kind: 'quantity', unit: 'kg' } },
  note: { type: 'string' },
  'a@b': { type: 'string' },
  'label@x': { type: 'string' },
};

/** Each key and whether it is a companion of a marked property. */
const TABLE: ReadonlyArray<readonly [string, boolean]> = [
  ['label', false], ['weight', false], ['note', false], ['colour', false], ['', false],
  ['label@de', true], ['label@DE', true], ['label@sr-latn', true], ['label@ar--rtl', true], ['label@zh-Hant', true],
  ['label@english', true], ['label@de@x', false], ['label@', true], ['@de', false], ['label@@de', false],
  ['label@unit', true], ['weight@unit', true], ['weight@g', true], ['weight@', true], ['weight@unit@x', false],
  ['note@de', false], ['note@unit', false], ['a@b', false], ['a@b@c', false], ['colour@de', false],
  ['label@x', false],
];

describe('isCompanionOfMarked agrees with the package\'s naming rule', () => {
  for (const [key, expected] of TABLE) {
    it(`${JSON.stringify(key)}: ${expected ? 'a companion' : 'not one'}`, () => {
      const type = { propertySchemas: SCHEMA };
      const package_ = !Object.hasOwn(SCHEMA, key) && companionOf(key, type).kind !== 'value';
      const mirror = !Object.hasOwn(SCHEMA, key) && isCompanionOfMarked(key, SCHEMA);
      expect(package_, 'the table disagrees with the package').toBe(expected && !Object.hasOwn(SCHEMA, key));
      expect(mirror, 'the client\'s mirror disagrees with the package').toBe(package_);
    });
  }
});

/**
 * The keys the schema declares: the package reads a declared key as the property itself, whatever its name looks like (`label@x`), while the
 * mirror, which answers only whether a key has the shape of a companion, says so for `label@x` and leaves the declared check to its caller (the
 * editor asks `!declared && !mirror`). Each side has its own written answer, so either one moving fails; and the one answer the editor acts on,
 * "not declared", is false for every one of them from the package's rules too.
 */
const DECLARED: ReadonlyArray<readonly [key: string, package_: boolean, mirror: boolean]> = [
  ['label', false, false], ['weight', false, false], ['note', false, false], ['a@b', false, false], ['label@x', false, true],
];

describe('a key the schema declares', () => {
  for (const [key, package_, mirror] of DECLARED) {
    it(`${JSON.stringify(key)}: the package reads ${package_ ? 'a companion' : 'a plain property'}, the mirror ${mirror ? 'the shape of one' : 'a plain key'}, and it is never "not declared"`, () => {
      expect(Object.hasOwn(SCHEMA, key), 'the row is not a declared key').toBe(true);
      expect(companionOf(key, { propertySchemas: SCHEMA }).kind !== 'value', 'the package').toBe(package_);
      expect(isCompanionOfMarked(key, SCHEMA), 'the client\'s mirror').toBe(mirror);
      expect(isUndeclared(key, SCHEMA), 'the rules\' answer for the editor').toBe(false);
    });
  }
});
