/**
 * An ErModel built from the y-flows type model (`core/diagram-layout/yflows-model.fixture.json`), for the Data model tab's specs: every type with
 * as many declared properties as its card has rows, one relationship per type pair (a type joined to itself included), Memories linking to two
 * types, Files to one, Chrono to none (so Chrono is an empty kind), and one more type that holds no records and has no join (so the shelf holds it).
 * Types, pairs and counts only: no record content.
 */
import type { ErEntityType, ErModel, ErProperty } from '../../../core/er-model.types';
import { YFLOWS_MODEL } from '../../../core/diagram-layout/yflows-model.fixture';
import { BODY_PAD_BOTTOM, BODY_PAD_TOP, HEAD_H, ROW_H } from './look-defaults';

/** The type that has no records and no join. */
export const LONELY_TYPE = 'Lonely';
/** The types Memories and Files link to, with how many records link to each. */
export const FACT_LINKS: Readonly<Record<string, number>> = { Phase: 3, Gate: 2 };
export const FILE_LINKS: Readonly<Record<string, number>> = { Flow: 4 };

const rowsOf = (height: number): number => Math.max(0, Math.round((height - HEAD_H - BODY_PAD_TOP - BODY_PAD_BOTTOM) / ROW_H));
const propsOf = (rows: number): ErProperty[] => Array.from({ length: rows }, (_, i) => ({ name: `field${i}`, type: 'string', required: i === 0 }));

/** The y-flows model as the server would answer it, with `extra` relationships appended (an endpoint that is not an entity type, for one). */
export function yflowsErModel(extra: ErModel['relationships'] = []): ErModel {
  const entityTypes: ErEntityType[] = YFLOWS_MODEL.names.map((type, i) => ({
    type, count: i + 1, declared: true, properties: propsOf(rowsOf(YFLOWS_MODEL.heights[i]!)),
    linkedFrom: { facts: FACT_LINKS[type] ?? 0, chrono: 0, files: FILE_LINKS[type] ?? 0 },
  }));
  entityTypes.push({ type: LONELY_TYPE, count: 0, declared: true, properties: [], linkedFrom: { facts: 0, chrono: 0, files: 0 } });
  const relationships = [...YFLOWS_MODEL.pairs.map(([from, to]) => ({ from, to, label: 'joins', count: 1 })), ...extra];
  return { spaceId: 'y-flows', entityTypes, relationships, danglingEdges: 0, truncated: null, totals: { entities: 0, edges: 0 } };
}
