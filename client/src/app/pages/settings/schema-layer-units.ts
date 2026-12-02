import { isPlainObject } from '../../core/plain-object';
import type { SchemaLayersView } from '../../core/schema-api.service';
import type { LayerUnit } from './schema-carries-field.component';

/**
 * The usual units the network layers fix, per `kind|type`, then per property (Q-1005, bundle-392 A8).
 *
 * ## What it prevents
 *
 * A space in a network runs on the layer's definition of a property, not on its own: the own usual unit is hidden under it, so a change of the own
 * unit changes nothing the space runs on and the save stamps nothing. An editor that counted records for that change would promise a rewrite that
 * does not happen. The layers are in precedence order (highest first, as the layers answer lists them) and a layer supplies a property whole, so
 * the first layer that declares the property decides its unit: a lower layer's unit under a higher layer's own declaration is not the effective one.
 * A property the first layer declares as no quantity fixes no unit.
 *
 * Type and property names are peer-chosen: they are keys of maps built by `Object.fromEntries` (own keys, never a prototype write), and a reader asks
 * `Object.hasOwn` before it reads one back (`constructor` is no property of every type).
 */
export function layerUnitsOf(view: SchemaLayersView | null): Record<string, Record<string, LayerUnit>> {
  const byType = new Map<string, Map<string, LayerUnit>>();
  const decided = new Set<string>();
  for (const layer of view?.layers ?? []) {
    const kinds = isPlainObject(layer.meta['typeSchemas']) ? layer.meta['typeSchemas'] : {};
    for (const [kind, types] of Object.entries(kinds)) {
      if (!isPlainObject(types)) continue;
      for (const [type, schema] of Object.entries(types)) {
        const properties = isPlainObject(schema) && isPlainObject(schema['propertySchemas']) ? schema['propertySchemas'] : {};
        for (const [property, declared] of Object.entries(properties)) {
          const place = JSON.stringify([kind, type, property]);
          if (decided.has(place)) continue;
          decided.add(place);
          const mark = isPlainObject(declared) ? declared['carries'] : undefined;
          if (!isPlainObject(mark) || mark['kind'] !== 'quantity' || typeof mark['unit'] !== 'string' || mark['unit'] === '') continue;
          const key = `${kind}|${type}`;
          const units = byType.get(key) ?? new Map<string, LayerUnit>();
          units.set(property, { unit: mark['unit'], networkLabel: layer.networkLabel });
          byType.set(key, units);
        }
      }
    }
  }
  return Object.fromEntries([...byType].map(([key, units]) => [key, Object.fromEntries(units)]));
}

/**
 * Does a layer fix the usual unit of this property? The question the conversion dialog asks before it counts the records a unit change stamps: a
 * property a layer fixes is stamped by nothing, so its records are not counted as rewritten.
 */
export function layerFixesUnit(view: SchemaLayersView | null): (kind: string, type: string, property: string) => boolean {
  const all = layerUnitsOf(view);
  return (kind, type, property) => {
    const key = `${kind}|${type}`;
    return Object.hasOwn(all, key) && Object.hasOwn(all[key]!, property);
  };
}
