/**
 * Which usual units a network layer fixes (Q-1005, bundle-392 A8): the first layer, in precedence order, that declares a property decides its unit,
 * and a name a peer chose never reaches a prototype.
 *
 * ## Seen red
 *
 * Written with `schema-layer-units.ts`, which the editor's host needs for the "nothing changes" line: it was not seen failing on a base without it.
 * Each case below fails when the module reads a lower layer, reads a unit off a layer that declares the property with no quantity, or writes a
 * `__proto__` property name as a key.
 */
import { describe, expect, it } from 'vitest';
import type { SchemaLayersView } from '../../core/schema-api.service';
import { layerUnitsOf } from './schema-layer-units';

const layer = (networkLabel: string, propertySchemas: Record<string, unknown>) => ({
  networkId: networkLabel.toLowerCase(), networkLabel, meta: { typeSchemas: { entity: { Product: { propertySchemas } } } },
});
const view = (...layers: ReturnType<typeof layer>[]): SchemaLayersView => ({ spaceId: 'shop', own: {}, layers, precedence: layers.map(l => l.networkId), clashes: [] });
const kg = { type: 'number', carries: { kind: 'quantity', unit: 'kg' } };

describe('layerUnitsOf', () => {
  it('names the unit a layer fixes and the network that supplies it', () => {
    expect(layerUnitsOf(view(layer('Acme', { weight: kg })))).toEqual({ 'entity|Product': { weight: { unit: 'kg', networkLabel: 'Acme' } } });
  });

  it('reads the first layer that declares the property: a lower layer\'s unit is not the effective one', () => {
    const first = layer('Acme', { weight: { type: 'number', carries: { kind: 'quantity', unit: 'g' } } });
    const second = layer('Beta', { weight: kg });
    expect(layerUnitsOf(view(first, second))['entity|Product']).toEqual({ weight: { unit: 'g', networkLabel: 'Acme' } });
    // A first layer that declares the property with no quantity fixes no unit, and the lower layer's does not take over.
    expect(layerUnitsOf(view(layer('Acme', { weight: { type: 'number' } }), second))).toEqual({});
  });

  it('says nothing for no layers, no view, or a layer with no properties', () => {
    expect(layerUnitsOf(null)).toEqual({});
    expect(layerUnitsOf(view())).toEqual({});
    expect(layerUnitsOf(view(layer('Acme', {})))).toEqual({});
  });

  it('keeps a peer-chosen __proto__ property as an own key, and no prototype changes', () => {
    const rows = layerUnitsOf(view(layer('Acme', JSON.parse('{"__proto__": {"type":"number","carries":{"kind":"quantity","unit":"kg"}}}'))));
    const units = rows['entity|Product']!;
    expect(Object.hasOwn(units, '__proto__')).toBe(true);
    expect(Object.getPrototypeOf(units)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>)['unit']).toBeUndefined();
  });
});
