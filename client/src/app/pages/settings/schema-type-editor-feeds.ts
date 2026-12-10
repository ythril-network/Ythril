import { computed } from '@angular/core';
import type { Observable } from 'rxjs';
import type { KnowledgeType } from '../../core/api.types';
import type { SchemaLayersView } from '../../core/schema-api.service';
import type { LayerMark } from './schema-type-editor.component';
import type { LayerUnit } from './schema-carries-field.component';
import { layerUnitsOf } from './schema-layer-units';
import { layerEdgesOf } from './type-declarations';

/**
 * The properties a network layer supplies, per `kind|type`, and which network applies: derived from the clashes the layers answer lists.
 */
export function layerMarksOf(view: SchemaLayersView | null): Record<string, Record<string, LayerMark>> {
  const out: Record<string, Record<string, LayerMark>> = {};
  if (!view) return out;
  const label = (id: string): string => view.layers.find(l => l.networkId === id)?.networkLabel ?? id;
  for (const c of view.clashes) {
    if (!c.kind || !c.type || !c.property || !c.values.length) continue;
    const [winner, ...rest] = c.values;
    (out[`${c.kind}|${c.type}`] ??= {})[c.property] = {
      networkId: winner!.networkId,
      networkLabel: label(winner!.networkId),
      others: rest.map(v => ({ networkId: v.networkId, networkLabel: label(v.networkId) })),
    };
  }
  return out;
}

const NO_MARKS: Record<string, LayerMark> = {};
const NO_UNITS: Record<string, LayerUnit> = {};

/**
 * What the Schema tab feeds the schema editor about one type, from the state it holds (Q-1005): the properties a layer supplies, the usual units a layer
 * fixes, and the editor's count of the records a changed usual unit keeps.
 *
 * ## What it prevents
 *
 * The editor is a view of one draft and asks its host for everything outside it. An input that is a fresh object or function on every check of the
 * view changes identity between two checks (Angular's dev-mode check fails on it, and an OnPush editor re-renders for nothing), so each answer here is
 * one value for as long as its source is: the maps are `computed` over the layers, and the counter of a type is made once. The counter reads the
 * space and the name the type's records are stored under at the moment it is asked, not when it was made: a type renamed in this sitting is still
 * stored under its old name, and a space opened later is another space.
 */
export class TypeEditorFeeds {
  private readonly marks = computed(() => layerMarksOf(this.layers()));
  private readonly units = computed(() => layerUnitsOf(this.layers()));
  /** The edge labels the layers declare (Q-778): a label an own sub-label may join, judged and offered as the save judges it. One value while the layers are. */
  readonly layerEdges = computed(() => layerEdgesOf(this.layers()));
  private readonly counters = new Map<string, (property: string) => Observable<number | null>>();

  /** `layers` is the Schema tab's one copy of the layers answer; `count` asks for the records of `name` (the tab resolves the space and the stored name). */
  constructor(
    private readonly layers: () => SchemaLayersView | null,
    private readonly count: (kt: KnowledgeType, name: string, property: string) => Observable<number | null>,
  ) {}

  marksFor(kt: KnowledgeType, name: string): Record<string, LayerMark> {
    return this.marks()[`${kt}|${name}`] ?? NO_MARKS;
  }

  unitsFor(kt: KnowledgeType, name: string): Record<string, LayerUnit> {
    const all = this.units();
    const key = `${kt}|${name}`;
    return Object.hasOwn(all, key) ? all[key] ?? NO_UNITS : NO_UNITS;
  }

  counterFor(kt: KnowledgeType, name: string): (property: string) => Observable<number | null> {
    const key = `${kt}|${name}`;
    let counter = this.counters.get(key);
    if (!counter) {
      counter = property => this.count(kt, name, property);
      this.counters.set(key, counter);
    }
    return counter;
  }
}
