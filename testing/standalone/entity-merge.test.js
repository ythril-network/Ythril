/**
 * Unit tests: entity merge logic
 *
 * Covers:
 *  - MergePlan computation: property conflicts, absorbed-only properties
 *  - Resolution validation: numeric fn, boolean fn, survivor/absorbed/custom
 *  - Resolution application: all merge functions (avg, min, max, sum, first, last, and, or, xor)
 *  - Custom values for string/other types
 *  - Edge cases: no conflicts, all conflicts resolved, invalid resolutions
 *  - mergeFn compatibility: numeric fns on numbers, boolean fns on booleans, reject mismatches
 *
 * These tests use pure in-process logic and do NOT require a MongoDB instance.
 * Run with:
 *   node --test testing/standalone/entity-merge.test.js
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MERGE_FNS } from '../../server/dist/config/types-knowledge.js';

// ── Replicated merge logic (matches server/src/brain/merge.ts) ──

const NUMERIC_FNS = {
  avg:   (a, b) => (a + b) / 2,
  min:   (a, b) => Math.min(a, b),
  max:   (a, b) => Math.max(a, b),
  sum:   (a, b) => a + b,
};

const BOOLEAN_FNS = {
  and: (a, b) => a && b,
  or:  (a, b) => a || b,
  xor: (a, b) => a !== b,
};

const VALID_NUMERIC_FNS = new Set(['avg', 'min', 'max', 'sum']);
const VALID_BOOLEAN_FNS = new Set(['and', 'or', 'xor']);

// The real implementations — imported, not re-implemented.
//
// `applyResolutions` was mirrored here WITHOUT production's prototype-pollution guard
// (`merge.ts`: `if (!isSafeKey(p.key)) continue`), so the copy happily wrote `__proto__` where the
// product refuses to. `validateResolution` was a byte-identical copy — no drift yet, but no way to
// notice one either, since asserting a copy against itself always passes.
//
// NOTE: `computeConflicts` below is deliberately NOT the product. The real `computeMergePlan` is
// async and reads the space's schemas from Mongo, so it cannot run here; this is a simplification
// used to build fixtures. It is therefore NOT evidence about `computeMergePlan`, which currently has
// no test that imports it at all — tracked in QA-TODO.
const { validateResolution, applyResolutions } = await import('../../server/dist/brain/merge.js');
const { languageKeyOf } = await import('../../server/dist/brain/merge-fields.js');

function resolvePropertyType(key, value, schemas) {
  const schema = schemas?.[key];
  if (schema?.type) return schema.type;
  const t = typeof value;
  if (t === 'number' || t === 'boolean' || t === 'string') return t;
  if (value !== null && typeof value === 'object') return 'object';
  return 'unknown';
}

function computeConflicts(survivorProps, absorbedProps, entitySchemas, resolutionMap = new Map()) {
  const propertyConflicts = [];
  const absorbedOnlyProperties = [];

  for (const key of Object.keys(absorbedProps)) {
    if (key in survivorProps) {
      if (survivorProps[key] !== absorbedProps[key]) {
        const type = resolvePropertyType(key, survivorProps[key], entitySchemas);
        const suggestedFn = entitySchemas?.[key]?.mergeFn;
        const res = resolutionMap.get(key);
        const resolved = !!res;

        propertyConflicts.push({
          key,
          type,
          survivorValue: survivorProps[key],
          absorbedValue: absorbedProps[key],
          ...(suggestedFn ? { suggestedFn } : {}),
          resolved,
          ...(resolved ? { resolution: res.resolution, ...(res.customValue !== undefined ? { customValue: res.customValue } : {}) } : {}),
        });
      }
    } else {
      absorbedOnlyProperties.push({ key, value: absorbedProps[key] });
    }
  }

  return { propertyConflicts, absorbedOnlyProperties };
}

// ── Tests ──────────────────────────────────────────────────────────────────

describe('Entity merge — conflict detection', () => {
  it('detects property conflicts between two entities', () => {
    const survivor = { score: 80, name: 'Alice' };
    const absorbed = { score: 95, name: 'Bob', extra: 'info' };
    const { propertyConflicts, absorbedOnlyProperties } = computeConflicts(survivor, absorbed, {});

    assert.equal(propertyConflicts.length, 2, 'Should have 2 conflicts (score and name)');
    assert.equal(absorbedOnlyProperties.length, 1, 'Should have 1 absorbed-only (extra)');
    assert.equal(absorbedOnlyProperties[0].key, 'extra');
    assert.equal(absorbedOnlyProperties[0].value, 'info');
  });

  it('no conflicts when properties are identical', () => {
    const survivor = { score: 80, active: true };
    const absorbed = { score: 80, active: true };
    const { propertyConflicts, absorbedOnlyProperties } = computeConflicts(survivor, absorbed, {});

    assert.equal(propertyConflicts.length, 0);
    assert.equal(absorbedOnlyProperties.length, 0);
  });

  it('absorbed-only properties are detected', () => {
    const survivor = { name: 'Alice' };
    const absorbed = { name: 'Alice', extra1: 'a', extra2: 42 };
    const { propertyConflicts, absorbedOnlyProperties } = computeConflicts(survivor, absorbed, {});

    assert.equal(propertyConflicts.length, 0);
    assert.equal(absorbedOnlyProperties.length, 2);
  });

  it('uses schema type over inferred type', () => {
    const schemas = { score: { type: 'number' } };
    const survivor = { score: 80 };
    const absorbed = { score: 95 };
    const { propertyConflicts } = computeConflicts(survivor, absorbed, schemas);

    assert.equal(propertyConflicts.length, 1);
    assert.equal(propertyConflicts[0].type, 'number');
  });

  it('infers type from value when schema has no type', () => {
    const survivor = { active: true };
    const absorbed = { active: false };
    const { propertyConflicts } = computeConflicts(survivor, absorbed, {});

    assert.equal(propertyConflicts.length, 1);
    assert.equal(propertyConflicts[0].type, 'boolean');
  });

  it('includes suggestedFn from schema', () => {
    const schemas = { score: { type: 'number', mergeFn: 'avg' } };
    const survivor = { score: 80 };
    const absorbed = { score: 100 };
    const { propertyConflicts } = computeConflicts(survivor, absorbed, schemas);

    assert.equal(propertyConflicts.length, 1);
    assert.equal(propertyConflicts[0].suggestedFn, 'avg');
  });

  it('marks conflicts as resolved when resolution is provided', () => {
    const survivor = { score: 80 };
    const absorbed = { score: 100 };
    const resMap = new Map([['score', { key: 'score', resolution: 'fn:avg' }]]);
    const { propertyConflicts } = computeConflicts(survivor, absorbed, {}, resMap);

    assert.equal(propertyConflicts.length, 1);
    assert.equal(propertyConflicts[0].resolved, true);
    assert.equal(propertyConflicts[0].resolution, 'fn:avg');
  });
});

describe('Entity merge — resolution validation', () => {
  it('accepts "survivor" for any type', () => {
    assert.equal(validateResolution('survivor', 'number', false), null);
    assert.equal(validateResolution('survivor', 'string', false), null);
    assert.equal(validateResolution('survivor', 'boolean', false), null);
  });

  it('accepts "absorbed" for any type', () => {
    assert.equal(validateResolution('absorbed', 'number', false), null);
    assert.equal(validateResolution('absorbed', 'string', false), null);
  });

  it('accepts "custom" when customValue is present', () => {
    assert.equal(validateResolution('custom', 'string', true), null);
  });

  it('rejects "custom" without customValue', () => {
    const err = validateResolution('custom', 'string', false);
    assert.ok(err);
    assert.ok(err.includes('customValue'));
  });

  it('accepts numeric fn for number type', () => {
    for (const fn of ['avg', 'min', 'max', 'sum']) {
      assert.equal(validateResolution(`fn:${fn}`, 'number', false), null, `fn:${fn} should be valid for number`);
    }
  });

  it('accepts boolean fn for boolean type', () => {
    for (const fn of ['and', 'or', 'xor']) {
      assert.equal(validateResolution(`fn:${fn}`, 'boolean', false), null, `fn:${fn} should be valid for boolean`);
    }
  });

  it('rejects numeric fn for boolean type', () => {
    const err = validateResolution('fn:avg', 'boolean', false);
    assert.ok(err);
  });

  it('rejects boolean fn for number type', () => {
    const err = validateResolution('fn:and', 'number', false);
    assert.ok(err);
  });

  it('rejects fn for string type', () => {
    const err = validateResolution('fn:avg', 'string', false);
    assert.ok(err);
  });

  it('rejects unknown resolution', () => {
    const err = validateResolution('bogus', 'string', false);
    assert.ok(err);
    assert.ok(err.includes('unknown resolution'));
  });

  it('rejects unknown fn name', () => {
    const err = validateResolution('fn:bogus', 'number', false);
    assert.ok(err);
    assert.ok(err.includes('unknown numeric'));
  });
});

describe('Entity merge — resolution application', () => {
  it('keeps survivor value for "survivor" resolution', () => {
    const conflicts = [{ key: 'name', type: 'string', survivorValue: 'Alice', absorbedValue: 'Bob', resolved: true, resolution: 'survivor' }];
    const result = applyResolutions({ name: 'Alice' }, { name: 'Bob' }, conflicts, []);
    assert.equal(result.name, 'Alice');
  });

  it('uses absorbed value for "absorbed" resolution', () => {
    const conflicts = [{ key: 'name', type: 'string', survivorValue: 'Alice', absorbedValue: 'Bob', resolved: true, resolution: 'absorbed' }];
    const result = applyResolutions({ name: 'Alice' }, { name: 'Bob' }, conflicts, []);
    assert.equal(result.name, 'Bob');
  });

  it('uses custom value for "custom" resolution', () => {
    const conflicts = [{ key: 'name', type: 'string', survivorValue: 'Alice', absorbedValue: 'Bob', resolved: true, resolution: 'custom', customValue: 'Carol' }];
    const result = applyResolutions({ name: 'Alice' }, { name: 'Bob' }, conflicts, []);
    assert.equal(result.name, 'Carol');
  });

  it('applies fn:avg correctly', () => {
    const conflicts = [{ key: 'score', type: 'number', survivorValue: 80, absorbedValue: 100, resolved: true, resolution: 'fn:avg' }];
    const result = applyResolutions({ score: 80 }, { score: 100 }, conflicts, []);
    assert.equal(result.score, 90);
  });

  it('applies fn:min correctly', () => {
    const conflicts = [{ key: 'score', type: 'number', survivorValue: 80, absorbedValue: 100, resolved: true, resolution: 'fn:min' }];
    const result = applyResolutions({ score: 80 }, { score: 100 }, conflicts, []);
    assert.equal(result.score, 80);
  });

  it('applies fn:max correctly', () => {
    const conflicts = [{ key: 'score', type: 'number', survivorValue: 80, absorbedValue: 100, resolved: true, resolution: 'fn:max' }];
    const result = applyResolutions({ score: 80 }, { score: 100 }, conflicts, []);
    assert.equal(result.score, 100);
  });

  it('applies fn:sum correctly', () => {
    const conflicts = [{ key: 'count', type: 'number', survivorValue: 5, absorbedValue: 3, resolved: true, resolution: 'fn:sum' }];
    const result = applyResolutions({ count: 5 }, { count: 3 }, conflicts, []);
    assert.equal(result.count, 8);
  });

  it('applies fn:and correctly', () => {
    const conflicts = [{ key: 'active', type: 'boolean', survivorValue: true, absorbedValue: false, resolved: true, resolution: 'fn:and' }];
    const result = applyResolutions({ active: true }, { active: false }, conflicts, []);
    assert.equal(result.active, false);
  });

  it('applies fn:or correctly', () => {
    const conflicts = [{ key: 'active', type: 'boolean', survivorValue: false, absorbedValue: true, resolved: true, resolution: 'fn:or' }];
    const result = applyResolutions({ active: false }, { active: true }, conflicts, []);
    assert.equal(result.active, true);
  });

  it('applies fn:xor correctly', () => {
    const conflicts = [{ key: 'active', type: 'boolean', survivorValue: true, absorbedValue: true, resolved: true, resolution: 'fn:xor' }];
    const result = applyResolutions({ active: true }, { active: true }, conflicts, []);
    assert.equal(result.active, false);
  });

  it('adds absorbed-only properties', () => {
    const absorbed = [{ key: 'extra', value: 'info' }, { key: 'count', value: 42 }];
    const result = applyResolutions({ name: 'Alice' }, {}, [], absorbed);
    assert.equal(result.name, 'Alice');
    assert.equal(result.extra, 'info');
    assert.equal(result.count, 42);
  });

  it('handles mixed conflicts and absorbed-only properties', () => {
    const conflicts = [
      { key: 'score', type: 'number', survivorValue: 80, absorbedValue: 100, resolved: true, resolution: 'fn:avg' },
      { key: 'name', type: 'string', survivorValue: 'Alice', absorbedValue: 'Bob', resolved: true, resolution: 'absorbed' },
    ];
    const absorbed = [{ key: 'extra', value: true }];
    const result = applyResolutions({ score: 80, name: 'Alice' }, { score: 100, name: 'Bob', extra: true }, conflicts, absorbed);

    assert.equal(result.score, 90);
    assert.equal(result.name, 'Bob');
    assert.equal(result.extra, true);
  });
});

describe('Entity merge — conflicts of languages', () => {
  /** A type whose `label` carries languages, and how often its declarations were asked for. */
  const countedType = () => ({ reads: 0, get propertySchemas() { this.reads += 1; return { label: { type: 'string', carries: { kind: 'languages' } } }; } });
  const absorb = (key) => ({ key, type: 'string', survivorValue: 'old', absorbedValue: 'new', resolved: true, resolution: 'absorbed' });

  it('a resolution replaces every spelling the survivor holds of its language, and no other language', () => {
    const survivor = { label: 'chair', 'label@DE': 'old', 'label@de--ltr': 'old', 'label@fr': 'kept', 'label@pl': 'kept' };
    const conflicts = [absorb('label@de'), { ...absorb('label@pl'), resolution: 'survivor' }];
    assert.deepEqual(applyResolutions(survivor, {}, conflicts, [], countedType()), { label: 'chair', 'label@de': 'new', 'label@fr': 'kept', 'label@pl': 'kept' });
  });

  // The language of each stored key is read once, however many conflicts the merge has (Q-1215). Counted, never timed.
  it('the language of a stored key is read once, however many conflicts there are', () => {
    const key = (i) => `label@de-x-l${i}`;
    const [conflicts, stored] = [20, 50];
    const one = countedType();
    assert.ok(languageKeyOf(one, key(0)), 'the key names no language here, so this case proves nothing');
    const survivor = Object.fromEntries(Array.from({ length: stored }, (_, i) => [key(i), 'old']));
    const type = countedType();
    const result = applyResolutions(survivor, {}, Array.from({ length: conflicts }, (_, i) => absorb(key(i))), [], type);
    assert.deepEqual(Object.values(result).filter(v => v === 'new').length, conflicts);
    // Once for each conflict and each stored key; the one more is the function's own look at the declarations.
    assert.ok(type.reads <= (conflicts + stored + 1) * one.reads, `${type.reads / one.reads} languages read for ${conflicts} conflicts and ${stored} stored keys`);
  });
});

describe('Entity merge — the guard the mirrored copy omitted', () => {
  it('refuses to write a prototype-polluting key from absorbed-only properties', () => {
    const out = applyResolutions({ safe: 1 }, {}, [], [
      { key: '__proto__', value: 'polluted' },
      { key: 'constructor', value: 'polluted' },
      { key: 'legit', value: 'kept' },
    ]);
    // Own-property checks, not value checks: `out['__proto__']` reads Object.prototype through the
    // chain and `out['constructor']` reads Object, so both are non-undefined on any plain object.
    // Asserting on the value would pass whether or not the guard exists.
    const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
    assert.equal(own(out, '__proto__'), false, 'must not write __proto__ as an own property');
    assert.equal(own(out, 'constructor'), false, 'must not write constructor as an own property');
    assert.equal(out['legit'], 'kept', 'ordinary keys still apply');
    assert.equal(({}).polluted, undefined, 'the global prototype must be untouched');
  });
});

describe('Entity merge — mergeFn compatibility', () => {
  it('number type accepts numeric fns', () => {
    const numericFns = ['avg', 'min', 'max', 'sum'];
    for (const fn of numericFns) {
      assert.equal(validateResolution(`fn:${fn}`, 'number', false), null);
    }
  });

  it('boolean type accepts boolean fns', () => {
    const boolFns = ['and', 'or', 'xor'];
    for (const fn of boolFns) {
      assert.equal(validateResolution(`fn:${fn}`, 'boolean', false), null);
    }
  });

  it('number type rejects boolean fns', () => {
    for (const fn of ['and', 'or', 'xor']) {
      assert.ok(validateResolution(`fn:${fn}`, 'number', false), `fn:${fn} should be rejected for number`);
    }
  });

  it('boolean type rejects numeric fns', () => {
    for (const fn of ['avg', 'min', 'max', 'sum']) {
      assert.ok(validateResolution(`fn:${fn}`, 'boolean', false), `fn:${fn} should be rejected for boolean`);
    }
  });

  it('string type rejects all fns', () => {
    // `MERGE_FNS` is the list both the type and the space-schema enum are built from, so a function the UI
    // can offer cannot be one this case never tried.
    for (const fn of MERGE_FNS) {
      assert.ok(validateResolution(`fn:${fn}`, 'string', false), `fn:${fn} should be rejected for string`);
    }
  });
});

describe('Entity merge — edge case handling', () => {
  it('empty survivor and absorbed properties produce no conflicts', () => {
    const { propertyConflicts, absorbedOnlyProperties } = computeConflicts({}, {}, {});
    assert.equal(propertyConflicts.length, 0);
    assert.equal(absorbedOnlyProperties.length, 0);
  });

  it('survivor-only properties are preserved (not listed as conflicts)', () => {
    const survivor = { name: 'Alice', extra: 'info' };
    const absorbed = { name: 'Bob' };
    const { propertyConflicts, absorbedOnlyProperties } = computeConflicts(survivor, absorbed, {});

    assert.equal(propertyConflicts.length, 1); // only 'name'
    assert.equal(absorbedOnlyProperties.length, 0);
  });

  it('all conflicts resolved means fullyResolved is true', () => {
    const survivor = { score: 80, name: 'Alice' };
    const absorbed = { score: 100, name: 'Bob' };
    const resMap = new Map([
      ['score', { key: 'score', resolution: 'fn:avg' }],
      ['name', { key: 'name', resolution: 'survivor' }],
    ]);
    const { propertyConflicts } = computeConflicts(survivor, absorbed, {}, resMap);

    const fullyResolved = propertyConflicts.every(c => c.resolved);
    assert.equal(fullyResolved, true);
  });

  it('partial resolution leaves some conflicts unresolved', () => {
    const survivor = { score: 80, name: 'Alice' };
    const absorbed = { score: 100, name: 'Bob' };
    const resMap = new Map([['score', { key: 'score', resolution: 'fn:avg' }]]);
    const { propertyConflicts } = computeConflicts(survivor, absorbed, {}, resMap);

    const fullyResolved = propertyConflicts.every(c => c.resolved);
    assert.equal(fullyResolved, false);
    assert.equal(propertyConflicts.find(c => c.key === 'score').resolved, true);
    assert.equal(propertyConflicts.find(c => c.key === 'name').resolved, false);
  });
});
