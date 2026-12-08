/**
 * The doors a type schema is stored by, driven through production's own handlers — answered once.
 *
 * ## The question it answers
 *
 * *"This schema, by this door: was it refused, with what status and words, and is what the instance holds unchanged?"* The
 * inline doors (the space PATCH, `schema_update`, `PUT .../schema`, the single-type PUT) and the library doors (`POST`, `PUT`,
 * `PATCH` on `/api/schema-library`) each answer in their own shape, and a test that compares them has to normalise the same way
 * for every door or it compares its own adapters. So the adapters are here, and every one returns `{ refused, status, text }`.
 *
 * ## The guards a hand-written copy drops
 *
 * - **The route's own handler** (`handlerFor`): what runs is the handler production runs, past auth and the rate limit, never a copy
 *   of its rule.
 * - **A reset between rows.** {@link SchemaInstance.reset} puts the space meta and the library back, so a row cannot pass because an
 *   earlier row stored something and cannot fail because one did.
 * - **"Nothing stored" is read from the instance**, not inferred from the status: {@link SchemaInstance.heldTypes} and
 *   {@link SchemaInstance.heldEntries} read what the config and library hold after the call.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { removeInstanceDir, bootInstance, callRoute } from './_vote-round-instance.mjs';
import { waitForValue } from '../_shared/wait-for.mjs';

const RIGHTS = { instanceAdmin: true, perSpace: {} };
const AUTH = { rights: RIGHTS };
/** The document beside the run's, in the space's run collection, that marks the unit stamps a change owes until their start has written the run (`owed-unit-stamps.ts`). */
const OWED_STAMPS_ID = 'owedStamps';
let tokens = 0;
/** A token id no other call of this process uses: each write door's call is priced on its own heavy-call rail. */
const ownToken = () => `schema-door-${++tokens}`;

/** Normalise a route answer. A refusal is any 4xx/5xx; `text` is everything the body says, for a reason to be matched in. */
const fromRoute = ({ code, body }) => ({ refused: code >= 400, status: code, text: JSON.stringify(body ?? null), body });

/** Normalise an MCP tool answer. The status is the `Error (NNN)` the tool prints, or 200. */
const fromTool = (r) => {
  const text = (r.content ?? []).map(c => c.text ?? '').join('\n');
  const m = /Error \((\d{3})\)/.exec(text);
  return { refused: r.isError === true, status: m ? Number(m[1]) : (r.isError ? 500 : 200), text, body: r.structuredContent };
};

/**
 * Boot an in-process instance with the given spaces and library, and return its doors.
 *
 * @param {string} dir  the temp instance directory, made by tempInstanceDir() BEFORE anything imports the server's loader
 * @param {{spaces?: object[], library?: object[], networks?: object[], instanceId?: string}} [opts]
 */
export async function bootSchemaInstance(dir, { spaces, library = [], networks = [], instanceId = 'aaaaaaaa-0000-4000-8000-000000005e1f' } = {}) {
  process.env['DATA_ROOT'] = path.join(dir, 'data');
  fs.mkdirSync(process.env['DATA_ROOT'], { recursive: true });
  fs.writeFileSync(path.join(dir, 'schema-library.json'), JSON.stringify(library, null, 2), { mode: 0o600 });
  const seed = JSON.parse(JSON.stringify(spaces ?? [{ id: 'general', label: 'General', builtIn: true, folders: [] }]));
  const loader = await bootInstance(dir, { instanceId, spaces: seed, networks });
  const { spacesRouter } = await import('../../server/dist/api/spaces.js');
  const { schemaLibraryRouter } = await import('../../server/dist/api/schema-library.js');
  const spacesTools = await import('../../server/dist/mcp/tools/spaces.js');
  const { schema_validateTool } = await import('../../server/dist/mcp/tools/schema-validate.js');
  const librarySeed = JSON.parse(JSON.stringify(library));
  const metaSeed = new Map(seed.map(s => [s.id, JSON.parse(JSON.stringify(s.meta ?? {}))]));

  // `rights`: the caller of a write that is not the administrator (the third argument of a door that takes it).
  const mcpCtx = (spaceId, args, rights = RIGHTS) => ({
    callSpace: spaceId, callSpaces: [spaceId], accessibleSpaceIds: [spaceId], viewReads: new Map(), args: { space: spaceId, ...args }, rights,
  });

  const { col } = await import('../../server/dist/db/mongo.js');
  const { spaceCollection } = await import('../../server/dist/db/space-collection.js');
  const runDocOf = (spaceId) => col(spaceCollection(spaceId, 'schemaConvertRun')).findOne({ _id: 'run' });

  /** @type {SchemaInstance} */
  const instance = {
    dir, loader,
    doors: {
      // A write door's caller is a token of its own per call (`ownToken()`): a changed usual unit spends a heavy call (Q-1002), and the rail is per token.
      'space-patch': (spaceId, meta, rights = RIGHTS) => callRoute(spacesRouter, 'patch', '/:id', { params: { id: spaceId }, body: { meta }, authToken: { rights, id: ownToken() } }).then(fromRoute),
      // The settings dialog's save: the whole type map with `typeSchemasMode: 'replace'`, so a type left out is deleted (not an INLINE_DOORS row: it is the same door).
      'space-patch-replace': (spaceId, meta, rights = RIGHTS) => callRoute(spacesRouter, 'patch', '/:id', { params: { id: spaceId }, body: { meta, typeSchemasMode: 'replace' }, authToken: { rights, id: ownToken() } }).then(fromRoute),
      'mcp-schema-update': async (spaceId, meta, rights = RIGHTS) => fromTool(await spacesTools.schema_updateTool.handle(mcpCtx(spaceId, meta, rights))),
      'put-schema': (spaceId, meta) => callRoute(spacesRouter, 'put', '/:id/schema', { params: { id: spaceId }, body: { typeSchemas: meta.typeSchemas }, authToken: { ...AUTH, id: ownToken() } }).then(fromRoute),
      'put-single-type': (spaceId, meta) => {
        const [kind, types] = Object.entries(meta.typeSchemas)[0];
        const [type, schema] = Object.entries(types)[0];
        return callRoute(spacesRouter, 'put', '/:id/meta/typeSchemas/:knowledgeType/:typeName',
          { params: { id: spaceId, knowledgeType: kind, typeName: type }, body: schema, authToken: { ...AUTH, id: ownToken() } }).then(fromRoute);
      },
      // The create door: a NEW space whose meta arrives with it (`POST /`), id derived from the space the row is driven against.
      'space-create': (spaceId, meta, rights = RIGHTS) => callRoute(spacesRouter, 'post', '/',
        { body: { id: `${spaceId}-new`, label: 'New space', meta }, authToken: { rights } }).then(fromRoute),
      // The same create through the MCP tool (`save_space`); a test names it, the `$ref` tables do not list it.
      'mcp-save-space': async (spaceId, meta, rights = RIGHTS) => fromTool(await spacesTools.save_spaceTool.handle(mcpCtx(spaceId, { id: `${spaceId}-new`, label: 'New space', meta }, rights))),
      // The dry-run doors (F-46): a proposed meta checked over one sample record, so nothing stored is read and no rail is taken.
      'validate-rest': (spaceId, meta) => callRoute(spacesRouter, 'post', '/:id/validate-schema',
        { params: { id: spaceId }, body: { meta, sample: SAMPLE }, authToken: AUTH }).then(fromRoute),
      'validate-mcp': async (spaceId, meta) => {
        try {
          return fromTool(await schema_validateTool.handle({ ...mcpCtx(spaceId, { meta, sample: SAMPLE }), rateKey: 'schema-doors', transport: 'mcp' }));
        } catch (err) {
          // A tool refuses by throwing `ToolRefusal(status, message)`; the MCP layer prints it as `Error (NNN): message`.
          if (typeof err?.status !== 'number') throw err;
          return { refused: true, status: err.status, text: `Error (${err.status}): ${err.message}`, body: err.body };
        }
      },
    },
    library: {
      post: (body) => callRoute(schemaLibraryRouter, 'post', '/', { body, authToken: AUTH }).then(fromRoute),
      put: (name, body) => callRoute(schemaLibraryRouter, 'put', '/:name', { params: { name }, body, authToken: AUTH }).then(fromRoute),
      patch: (name, body) => callRoute(schemaLibraryRouter, 'patch', '/:name', { params: { name }, body, authToken: AUTH }).then(fromRoute),
      exportSpace: (body) => callRoute(schemaLibraryRouter, 'post', '/export-space', { body, authToken: AUTH }).then(fromRoute),
    },
    heldTypes: (spaceId) => structuredClone(loader.getConfig().spaces.find(s => s.id === spaceId)?.meta?.typeSchemas ?? {}),
    heldMeta: (spaceId) => structuredClone(loader.getConfig().spaces.find(s => s.id === spaceId)?.meta ?? {}),
    heldEntries: () => structuredClone(loader.getSchemaLibrary()),
    heldEntry: (name) => structuredClone(loader.getSchemaLibrary().find(e => e.name === name)),
    runGeneration: async (spaceId) => (await runDocOf(spaceId))?.generation ?? 0,
    async runOfChangeEnded(spaceId, generationBefore) {
      const { startSchemaConvertInTurn } = await import('../../server/dist/sync/governance.js');
      const ended = async () => {
        const run = await runDocOf(spaceId);
        if (!run || run.generation <= generationBefore || run.state === 'running') return null;
        return await col(spaceCollection(spaceId, 'schemaConvertRun')).findOne({ _id: OWED_STAMPS_ID }) ? null : run;
      };
      return waitForValue(async () => {
        if (!await ended()) return null;
        // A start the change queued takes its turn before this empty one (a turn per space, in the order asked), so none is still to write a run.
        await startSchemaConvertInTurn({ spaceId, types: [], steps: [], source: { kind: 'write' } });
        return ended();
      }, 15_000, 50, undefined, { what: `the run of the change made in '${spaceId}' (a run above generation ${generationBefore}) to be written and to end` });
    },
    reset() {
      for (const s of loader.getConfig().spaces) {
        s.meta = structuredClone(metaSeed.get(s.id) ?? {});
        delete s.ownMeta;
      }
      loader.saveSchemaLibrary(structuredClone(librarySeed));
    },
    close() { removeInstanceDir(dir); },
  };
  assert.ok(instance.heldEntries().length === library.length, 'the library seed did not load — the harness cannot tell "refused" from "never reached"');
  return instance;
}

/** Every inline door's name, in the order the table reports them. */
export const INLINE_DOORS = Object.freeze(['space-patch', 'mcp-schema-update', 'put-schema', 'put-single-type']);

/** The doors a `$ref` reaches besides the inline ones: the create door, and the two dry-run doors that claim to refuse what a save refuses. */
export const CREATE_DOOR = 'space-create';
export const VALIDATE_DOORS = Object.freeze(['validate-rest', 'validate-mcp']);

/** The record a dry-run door checks a proposed meta over: one entity, so nothing stored is read. */
const SAMPLE = Object.freeze({ kind: 'entity', record: { name: 'sample', type: 'Sample' } });

/**
 * @typedef {object} SchemaInstance
 * @property {string} dir
 * @property {any} loader
 * @property {Record<string, (spaceId: string, meta: any, rights?: any) => Promise<{refused: boolean, status: number, text: string, body: any}>>} doors
 * @property {{post: Function, put: Function, patch: Function, exportSpace: Function}} library
 * @property {(spaceId: string) => any} heldTypes
 * @property {(spaceId: string) => any} heldMeta
 * @property {() => any[]} heldEntries
 * @property {(name: string) => any} heldEntry
 * @property {(spaceId: string) => Promise<number>} runGeneration  the generation of the space's run document (0 when it has none): read before a change, it names the run the change starts
 * @property {(spaceId: string, generationBefore: number) => Promise<object>} runOfChangeEnded  resolves with the run a change accepted in the space started (a generation above `generationBefore`), once it has ended
 * @property {() => void} reset
 * @property {() => void} close
 */
