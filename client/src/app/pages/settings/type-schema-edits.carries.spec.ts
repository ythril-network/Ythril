/**
 * The pure edits of a property's mark, "what a value carries" (Q-1005, F2).
 *
 * ## The rule
 *
 * - `setCarries(entry, kind)`: `value` removes the mark, `languages` sets `{ kind: 'languages' }`, `quantity` sets `{ kind: 'quantity', unit }`
 *   keeping a unit already drafted (empty until one is typed).
 * - `carriesAllowed(entry)`: per choice, `null` when it can be chosen, else the reason's key: languages need the type `string` or none;
 *   a quantity needs `number` (the save's own rule, `PropertySchemaZ`); on a mark already stored, the other two choices are `fixed` (the
 *   server refuses a removed or changed mark until the conversion that keeps values meaning what they meant).
 * - `carriesAfterTypeChange(entry)`: a drafted mark the new type cannot hold is cleared, as a merge function is.
 * - `markStored` keeps the stored mark as `_storedCarries`, a copy; the wire body carries the mark and never `_storedCarries`.
 */
import { describe, it, expect } from 'vitest';
import type { PropertySchema } from '../../core/api.types';
import { carriesAfterTypeChange, carriesAllowed, markStored, setCarries } from './type-schema-edits';
import { emptyTypeSchemaState, typeSchemaFromState, type TypeSchemaState } from './space-settings-state.service';

type Entry = TypeSchemaState['propertySchemas'][number];
const entry = (s: PropertySchema, more: Partial<Entry> = {}): Entry => ({ key: 'p', s, _enumInput: '', ...more });

describe('setCarries', () => {
  it('sets languages, a quantity keeping its unit, or no mark', () => {
    const e = entry({ type: 'string' });
    setCarries(e, 'languages');
    expect(e.s.carries).toEqual({ kind: 'languages' });
    const q = entry({ type: 'number' });
    setCarries(q, 'quantity');
    expect(q.s.carries).toEqual({ kind: 'quantity', unit: '' });
    q.s.carries = { kind: 'quantity', unit: 'kg' };
    setCarries(q, 'quantity');
    expect(q.s.carries).toEqual({ kind: 'quantity', unit: 'kg' });
    setCarries(q, 'value');
    expect('carries' in q.s).toBe(false);
  });
});

describe('carriesAllowed', () => {
  it('string: languages, not a quantity', () => {
    expect(carriesAllowed(entry({ type: 'string' }))).toEqual({ value: null, languages: null, quantity: 'quantityNeedsNumber' });
  });
  it('number: a quantity, not languages', () => {
    expect(carriesAllowed(entry({ type: 'number' }))).toEqual({ value: null, languages: 'languagesNeedsString', quantity: null });
  });
  it('no type: languages, not a quantity; boolean and date: neither', () => {
    expect(carriesAllowed(entry({}))).toEqual({ value: null, languages: null, quantity: 'quantityNeedsNumber' });
    expect(carriesAllowed(entry({ type: 'boolean' }))).toEqual({ value: null, languages: 'languagesNeedsString', quantity: 'quantityNeedsNumber' });
  });
  it('a stored mark fixes the other two choices', () => {
    expect(carriesAllowed(entry({ type: 'string', carries: { kind: 'languages' } }, { _storedCarries: { kind: 'languages' } })))
      .toEqual({ value: 'fixed', languages: null, quantity: 'fixed' });
    expect(carriesAllowed(entry({ type: 'number', carries: { kind: 'quantity', unit: 'kg' } }, { _storedCarries: { kind: 'quantity', unit: 'kg' } })))
      .toEqual({ value: 'fixed', languages: 'fixed', quantity: null });
  });
});

describe('carriesAfterTypeChange', () => {
  it('clears a drafted mark the new type cannot hold, keeps one it can', () => {
    const e = entry({ type: 'number', carries: { kind: 'languages' } });
    carriesAfterTypeChange(e);
    expect(e.s.carries).toBeUndefined();
    const q = entry({ type: 'number', carries: { kind: 'quantity', unit: 'kg' } });
    carriesAfterTypeChange(q);
    expect(q.s.carries).toEqual({ kind: 'quantity', unit: 'kg' });
    const l = entry({ carries: { kind: 'languages' } });
    carriesAfterTypeChange(l);
    expect(l.s.carries).toEqual({ kind: 'languages' });
  });
});

describe('the stored mark and the wire', () => {
  it('markStored keeps a copy of the stored mark; the wire body carries the mark and never _storedCarries', () => {
    const state = emptyTypeSchemaState({ propertySchemas: [entry({ type: 'number', carries: { kind: 'quantity', unit: 'kg' } }, { key: 'weight' }), entry({ type: 'string' }, { key: 'colour' })] });
    markStored(state);
    const weight = state.propertySchemas[0]!;
    expect(weight._storedCarries).toEqual({ kind: 'quantity', unit: 'kg' });
    expect(state.propertySchemas[1]!._storedCarries).toBeUndefined();
    weight.s.carries = { kind: 'quantity', unit: 'g' };
    expect(weight._storedCarries).toEqual({ kind: 'quantity', unit: 'kg' });
    const wire = typeSchemaFromState('entity', state);
    expect(wire.propertySchemas?.['weight']?.carries).toEqual({ kind: 'quantity', unit: 'g' });
    expect(JSON.stringify(wire)).not.toContain('_storedCarries');
  });

  it('a languages mark reaches the wire too', () => {
    const state = emptyTypeSchemaState({ propertySchemas: [entry({ type: 'string', carries: { kind: 'languages' } }, { key: 'label' })] });
    expect(typeSchemaFromState('entity', state).propertySchemas?.['label']?.carries).toEqual({ kind: 'languages' });
  });
});
