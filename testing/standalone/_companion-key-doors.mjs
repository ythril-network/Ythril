/**
 * The fixture every companion-key door test shares (Q-993, Q-994, Q-995, plan D-92): three spaces that differ ONLY in `validationMode`,
 * one type per kind that marks `label` (text in several languages) and `weight` (a quantity in kg), and a request builder per door.
 *
 * ## What it prevents
 *
 * The rule is one sentence for every door: a companion key of a marked property that breaks the naming rule (a bad tag, a companion of the
 * wrong kind, two spellings of one language, an unknown unit, a unit that does not convert) is refused with the schema package's own
 * sentence in every mode, and a valid one is stored, in canonical case, in every mode. A file per door that built its own spaces would let
 * one door's fixture drift; here every door asks the same question of the same schema, and `_companion-key-door-table.mjs` holds the
 * builders' names to the doors the route table and the tool registry derive.
 *
 * Literal fixture values on purpose: a fixture that derived its expectations from the server would assert the server equals itself. The
 * expected sentences come from the schema package (`schema/dist`), which is the one wording both the server and the client render.
 */
import { randomUUID } from 'node:crypto';
import { build } from './_push-door.mjs';
import { openUndeclaredKeyDoors } from './_undeclared-key-doors.mjs';
import { MODES, KINDS } from './_companion-key-refusal-cases.mjs';

/** The three modes, and the one space each lives in; the modes and kinds are written once, in the pure module the shard gate reads. */
export { MODES, KINDS };
export const spaceOf = (mode) => `cmpkeys${mode}`;
export const SEGMENT = Object.freeze({ entity: 'entities', fact: 'facts', chrono: 'chrono', edge: 'edges' });
export const COLLECTION = Object.freeze({ entity: 'entities', edge: 'edges', fact: 'facts', chrono: 'chrono' });
/** The marking type (or edge label) per kind, and an open entity type the edge ends use. */
export const MARKED = Object.freeze({ entity: 'product', edge: 'ships', fact: 'spec', chrono: 'delivery' });
const OPEN_ENTITY = 'thing';
/** An entity type whose quantity `weight` has a default (1, in its usual unit kg). */
export const DEFAULTED = 'crate';
const T0 = '2026-10-01T00:00:00.000Z';

/** The marked properties, and a declared `note` so a type is a closed list (keys are judged in warn and strict). */
export const PROPERTY_SCHEMAS = Object.freeze({
  label: { type: 'string', carries: { kind: 'languages' } },
  weight: { type: 'number', carries: { kind: 'quantity', unit: 'kg' } },
  note: { type: 'string' },
});
/** The type as the naming module reads it (for the expected sentences). */
export const MARKED_TYPE = Object.freeze({ propertySchemas: PROPERTY_SCHEMAS });

const typeOf = () => ({ propertySchemas: structuredClone(PROPERTY_SCHEMAS) });
const meta = (validationMode) => ({
  validationMode,
  suppressEmbeddings: true,
  typeSchemas: {
    entity: { [MARKED.entity]: typeOf(), [OPEN_ENTITY]: {}, [DEFAULTED]: { propertySchemas: { weight: { type: 'number', carries: { kind: 'quantity', unit: 'kg' }, default: 1 } } } },
    edge: { [MARKED.edge]: typeOf() },
    fact: { [MARKED.fact]: typeOf() },
    chrono: { [MARKED.chrono]: typeOf() },
  },
});

/** The config `spaces` entries: one per mode. */
export const companionKeySpaces = () => MODES.map(mode => ({
  id: spaceOf(mode), label: spaceOf(mode), folders: [], completeLinkage: true, meta: meta(mode),
}));

/** The ids every case reads: two edge ends and one seeded record per kind (the update doors edit it). */
export const IDS = Object.freeze({
  A: randomUUID(), B: randomUUID(), C: randomUUID(),
  entity: randomUUID(), fact: randomUUID(), chrono: randomUUID(), edge: randomUUID(),
});

/**
 * Open the doors: the undeclared-key fixture's harness (REST over HTTP, the MCP dispatch, the push door), with the companion spaces.
 * @returns the harness of `openUndeclaredKeyDoors` plus `fresh(mode, seededProperties?)`, `reset(mode, kind, seededProperties?)`,
 *   `stored(mode, kind, id?)`, `byMarker(...)`.
 */
export async function openCompanionKeyDoors({ suite }) {
  const doors = await openUndeclaredKeyDoors({ suite, extraSpaces: companionKeySpaces() });
  const { door } = doors;
  /** The seeded record of a kind, holding `seeded` (stored as given: a planted key stays). */
  const seededRecord = (space, kind, seeded) => {
    const id = IDS[kind], properties = { ...seeded };
    switch (kind) {
      case 'entity': return build.entity(space, id, 3, { name: 'Seeded product', type: MARKED.entity, properties });
      case 'fact': return build.fact(space, id, 3, { fact: 'Seeded spec', type: MARKED.fact, properties });
      case 'chrono': return build.chrono(space, id, 3, { title: 'Seeded delivery', type: MARKED.chrono, properties });
      case 'edge': return build.edge(space, id, 3, { from: IDS.B, to: IDS.C, label: MARKED.edge, properties });
    }
  };
  /** Empty the mode's space and seed the edge ends and one record per kind holding `seeded`. */
  async function fresh(mode, seeded = { note: 'n' }) {
    const space = spaceOf(mode);
    await door.wipe(space);
    await door.setCounter(space, 10);
    await door.coll(space, 'entities').insertMany([
      build.entity(space, IDS.A, 3, { name: 'End A', type: OPEN_ENTITY }),
      build.entity(space, IDS.B, 3, { name: 'End B', type: OPEN_ENTITY }),
      build.entity(space, IDS.C, 3, { name: 'End C', type: OPEN_ENTITY }),
    ]);
    for (const kind of KINDS) await door.coll(space, COLLECTION[kind]).insertOne(seededRecord(space, kind, seeded));
  }
  /**
   * Put the records of ONE kind back to what `fresh` leaves of it: the seeded record holding `seeded`, and the edge ends. For a case that writes
   * records of that kind only, through doors that answer after their write: two round trips, where `fresh` waits for every write of the
   * server and empties nine collections. The space's counter goes on from where it is.
   */
  async function reset(mode, kind, seeded = { note: 'n' }) {
    const records = door.coll(spaceOf(mode), COLLECTION[kind]);
    await records.deleteMany({ _id: { $nin: [IDS.A, IDS.B, IDS.C] } });
    await records.insertOne(seededRecord(spaceOf(mode), kind, seeded));
  }
  const stored = (mode, kind, id = IDS[kind]) => door.coll(spaceOf(mode), COLLECTION[kind]).findOne({ _id: id });
  const byMarker = (mode, kind, marker) => door.coll(spaceOf(mode), COLLECTION[kind]).find({ description: marker }).toArray();
  return { ...doors, fresh, reset, stored, byMarker };
}

/** The body a kind's create door (and a bulk item) takes; `marker` is the description a case finds the record by. */
export const CREATE = Object.freeze({
  entity: (m, properties) => ({ name: `name ${m}`, type: MARKED.entity, description: m, properties }),
  fact: (m, properties) => ({ fact: `fact ${m}`, type: MARKED.fact, description: m, properties }),
  chrono: (m, properties) => ({ title: `title ${m}`, type: MARKED.chrono, startsAt: T0, description: m, properties }),
  edge: (m, properties) => ({ from: IDS.A, to: IDS.B, label: MARKED.edge, description: m, properties }),
});
const saveArgs = (kind, space, m, properties) => {
  switch (kind) {
    case 'entity': return { space, name: `name ${m}`, type: MARKED.entity, description: m, properties, checkDuplicates: false };
    case 'fact': return { space, fact: `fact ${m}`, type: MARKED.fact, description: m, properties, checkDuplicates: false };
    case 'chrono': return { space, title: `title ${m}`, type: MARKED.chrono, startsAt: T0, description: m, properties, checkDuplicates: false };
    case 'edge': return { space, from: IDS.A, to: IDS.B, label: MARKED.edge, description: m, properties };
  }
};

/** A door's answer read one way: `refused`, the rows it names (`rows`, each `{ code, field, reason }`), and the text. */
const single = (status, body, text) => ({
  refused: status >= 400,
  rows: [...(Array.isArray(body?.introduced) ? body.introduced : []), ...(Array.isArray(body?.warnings) ? body.warnings : [])],
  status, body, text,
});
const bulkAnswer = (status, body, kind) => {
  const errors = Array.isArray(body?.errors) ? body.errors : [];
  const row = errors.find(e => e.index === 0 && e.type === kind);
  const refused = !!row && !(typeof row.reason === 'string' && row.reason.startsWith('schema_warning'));
  return { refused, rows: row ? [...(row.violation?.introduced ?? []), ...(row.warning ? [row.warning] : [])] : [], status, body, text: JSON.stringify(body) };
};

/**
 * Every request builder, by name: `send(doors, mode, properties, marker)` answers `{ refused, rows, status, body, text }`; `landed(doors, mode,
 * marker)` answers the record the door wrote (a create's by marker, an update's seeded record when its description is the marker), or null.
 * The names are what `_companion-key-door-table.mjs` lists against the derived doors.
 */
export const BUILDERS = Object.freeze(Object.fromEntries(KINDS.flatMap(kind => {
  const seg = SEGMENT[kind];
  const path = (mode, tail = '') => `/api/brain/spaces/${spaceOf(mode)}/${seg}${tail}`;
  const created = async (d, mode, m) => (await d.byMarker(mode, kind, m))[0] ?? null;
  const updated = async (d, mode, m) => { const r = await d.stored(mode, kind); return r?.description === m ? r : null; };
  return [
    [`rest-create-${kind}`, {
      kind, verb: 'create',
      send: async (d, mode, props, m) => { const a = await d.rest('POST', path(mode), CREATE[kind](m, props)); return single(a.status, a.body, a.text); },
      landed: created,
    }],
    [`rest-update-${kind}`, {
      kind, verb: 'update',
      send: async (d, mode, props, m) => { const a = await d.rest('PATCH', path(mode, `/${IDS[kind]}`), { description: m, properties: props }); return single(a.status, a.body, a.text); },
      landed: updated,
    }],
    [`mcp-save-${kind}`, {
      kind, verb: 'create',
      send: async (d, mode, props, m) => { const a = await d.mcp(`save_${kind}`, saveArgs(kind, spaceOf(mode), m, props)); return single(a.isError ? 422 : 200, a.body, a.text); },
      landed: created,
    }],
    [`mcp-update-${kind}`, {
      kind, verb: 'update',
      send: async (d, mode, props, m) => { const a = await d.mcp(`update_${kind}`, { space: spaceOf(mode), id: IDS[kind], description: m, properties: props }); return single(a.isError ? 422 : 200, a.body, a.text); },
      landed: updated,
    }],
    [`rest-bulk-${kind}`, {
      kind, verb: 'create',
      send: async (d, mode, props, m) => { const a = await d.rest('POST', `/api/brain/spaces/${spaceOf(mode)}/bulk`, { [seg]: [CREATE[kind](m, props)] }); return bulkAnswer(a.status, a.body, kind); },
      landed: created,
    }],
    [`mcp-bulk-${kind}`, {
      kind, verb: 'create',
      send: async (d, mode, props, m) => { const a = await d.mcp('save_bulk', { space: spaceOf(mode), [seg]: [CREATE[kind](m, props)] }); return bulkAnswer(a.status, a.body, kind); },
      landed: created,
    }],
  ];
})));
