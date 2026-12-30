/**
 * Every site that mints, finds or moves an edge by its identity says whether the edge it handles has been normalised to its declared form
 * (Q-767, D-75 row A3; bundle-274 design "Every door that writes or finds an edge", re-anchored at HEAD).
 *
 * ## The rule
 *
 * One stored edge per relationship (owner, D-75): an edge written under an inverse name (`Fluffy ownedBy Mia`) is stored as the declared
 * edge (`Mia owns Fluffy`), and a symmetric label written backwards lands on the stored edge. That holds only while every door that mints
 * an edge reaches a normaliser: the edge planner's four entries (`edgeWant`, `meantEdgesFor`, `edgeRefusal`, `planEdge`) and the relabel
 * (`updateEdgeById`). A door that derives an id or looks an edge up by its triplet AROUND them stores the same relationship twice under two
 * ids, and every later traversal reads it twice. The door that forgets is invisible from where the normalisation lives, so each identity
 * site states its word here:
 *
 *  - `planner` — it hands the edge to a normaliser (a planner entry, `upsertEdge`, `updateEdgeById`) and derives no identity itself;
 *  - `normalises-here` — it derives an identity from an edge it normalised itself: its body calls `edge-declared-form.ts`;
 *  - `stored-form` — it handles an identity as stored (a loaded row's key, a re-key of a stored row, a sync arrival kept as sent, a label
 *    the server reserves), with the reason.
 *
 * ## What is derived, and what is not
 *
 * The SITES are derived from the source (`_call-graph.mjs`'s index): every call of, or reference to, `planEdge`, `edgeWant`,
 * `edgeRefusal`, `meantEdgesFor`, `upsertEdge`, `updateEdgeById`, `edgeIdFor`, `tripletClause`, `findEdgeByTriplet`, `rekeyEdge` or
 * `rekeyEdges` outside its own module, resolved through the file's imports, keyed by the smallest indexed function that holds it (or
 * `<module>` for a route handler or a class). The MAP is the one hand-written thing: an unclaimed site fails, a stale entry fails, and a
 * floor holds the derivation to the sites it found when written. Beside the map, the four planner entries must each call `declaredEdge`,
 * and the one stored-edge lookup (`storedEdgeOf`) must call `convergedEdge`, so the era read, the refusal and the plan name one row.
 *
 * ## Seen red at 93b28802d
 *
 * `edge-declared-form.ts` does not exist: no planner entry calls `declaredEdge`, `storedEdgeOf` calls no `convergedEdge`, and the
 * `normalises-here` sites name nothing of it. Mutations proven here, on copies: `declaredEdge` taken out of `meantEdgesFor` (red: the entry
 * check), and a planted module minting an id around the planner (red: unclaimed).
 *
 * Run: node --test testing/standalone/every-edge-identity-site-says-whether-it-normalises.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { moduleIndex, indexSources, callsIn } from './_call-graph.mjs';
import { SERVER_CODE_ROOTS, REPO_ROOT } from './_sources.mjs';

const PLAN_EDGE = 'server/src/brain/write-plan/plan-edge.ts';
const DECLARED_FORM = 'server/src/brain/write-plan/edge-declared-form.ts';
/** The functions whose calls are identity sites. */
const IDENTITY_FUNCTIONS = Object.freeze([
  'planEdge', 'edgeWant', 'edgeRefusal', 'meantEdgesFor', 'upsertEdge', 'updateEdgeById',
  'edgeIdFor', 'tripletClause', 'findEdgeByTriplet', 'rekeyEdge', 'rekeyEdges',
  // A stored row named by its id and its own triplet (M12-1): a new caller that sets an edge id is a site to claim.
  'edgeNamedBy',
]);
/** What a `planner` site may hand an edge to: the functions that normalise it before any identity is derived. */
const NORMALISERS = new Set(['planEdge', 'edgeWant', 'edgeRefusal', 'meantEdgesFor', 'upsertEdge', 'updateEdgeById']);
/** The planner's four entries (R3 pick A): each normalises first. */
const PLANNER_ENTRIES = Object.freeze(['edgeWant', 'meantEdgesFor', 'edgeRefusal', 'planEdge']);
const WORDS = new Set(['planner', 'normalises-here', 'stored-form']);
/** Sites found when the gate was written (27): a derivation that finds fewer has stopped reading the code, not lost the sites. */
const SITE_FLOOR = 25;

/** Keyed `path:function`. A stale entry fails, so this cannot outlive what it describes. */
const SITES = {
  // ── planner: the edge reaches a normaliser before any identity ────────────────────────────────────────────────────
  'server/src/api/brain/edges.ts:<module>': { word: 'planner', why: 'REST create through upsertEdge; REST PATCH through updateEdgeById' },
  'server/src/mcp/tools/edge.ts:save_edgeTool.handle': { word: 'planner', why: 'MCP save_edge through upsertEdge' },
  'server/src/mcp/tools/edge.ts:update_edgeTool.handle': { word: 'planner', why: 'MCP update_edge through updateEdgeById, which normalises a stated inverse name' },
  'server/src/brain/edges.ts:upsertEdge': { word: 'planner', why: 'the one-edge door: edgeWant and planEdge' },
  'server/src/brain/bulk.ts:batchRun': { word: 'planner', why: 'save_bulk edges and inline edges: edgeWant, meantEdgesFor, edgeRefusal, planEdge' },
  'server/src/brain/bulk.ts:prepareItems': { word: 'planner', why: 'the read want of an item\'s inline edges: edgeWant' },
  'server/src/brain/bulk.ts:topLevelEdgeWant': { word: 'planner', why: 'the read want of a top-level bulk edge: edgeWant' },
  'server/src/brain/write-connections.ts:assertConnections': { word: 'planner', why: 'the refusal of inline edges before the record: edgeWant, meantEdgesFor, edgeRefusal' },
  'server/src/brain/write-connections.ts:applyConnections': { word: 'planner', why: 'inline edges after the record: upsertEdge' },
  'server/src/rdf/import-plan.ts:opItem': { word: 'planner', why: 'RDF import: edgeWant and planEdge' },
  'server/src/rdf/sparql-update-plan.ts:itemOf': { word: 'planner', why: 'SPARQL update: edgeWant and planEdge' },
  'server/src/brain/schema-convert-record.ts:rewrite': { word: 'planner', why: 'the schema conversion relabel through updateEdgeById' },
  'server/src/brain/retire-record.ts:<module>': { word: 'planner', why: 'the retire flag through updateEdgeById (no label: nothing to normalise, and the normaliser is asked anyway)' },

  // ── normalises-here: an identity derived from an edge this body normalised ───────────────────────────────────────
  'server/src/brain/write-plan/plan-edge.ts:planEdge': { word: 'normalises-here', why: 'the insert id (edgeIdFor) of the declared, converged edge' },
  'server/src/brain/edges.ts:updateEdgeById': { word: 'normalises-here', why: 'a relabel onto an inverse name re-keys onto the declared ends and kinds (rekeyEdge)' },
  'server/src/quota/record-growth.ts:requestedEdge': { word: 'normalises-here', why: 'the stored edge whose room a requested one takes over, under any spelling of its relationship (tripletsToRead); it writes nothing' },

  // ── stored-form: an identity as it is stored ───────────────────────────────────────────────────────────────────────
  'server/src/brain/edge-rekey.ts:rekeyEdges': { word: 'stored-form', why: 'the id of a stored row moved onto the ends and label its caller states (the caller normalised them)' },
  'server/src/brain/write-plan/edge-declared-form.ts:<module>': { word: 'stored-form', why: 'the key of a triplet the read set holds (tripletKey, structurally), compared for a same-body reverse; the normaliser itself' },
  'server/src/brain/write-plan/read-set.ts:<module>': { word: 'stored-form', why: 'the key of a loaded or planned row (tripletKey) and the exact-triplet clause of a want the planner normalised' },
  'server/src/brain/functional-subject.ts:identityOf': { word: 'stored-form', why: 'the identity of a loaded row, for the functional count' },
  // Q-773: the read set's one count arithmetic, moved out of `otherEdgesFromSubject` so the object's count (rows mirrored) shares it.
  'server/src/brain/write-plan/read-set.ts:countHeld': { word: 'stored-form', why: 'the identity of a held or same-body edge (declared form, as loaded), subtracted for an edge this batch deletes; at the subject and, mirrored, at the object' },
  'server/src/rdf/import-plan.ts:convergesBefore': { word: 'stored-form', why: 'the stored row an import statement names by its id and its own triplet as sent (edgeNamedBy), judged as stored before the declared lookup' },
  'server/src/brain/link-id.ts:<module>': { word: 'stored-form', why: 'the id derivation of links, beside the edge one; never a write of an edge' },
  'server/src/brain/merge.ts:detectDuplicateEdges': { word: 'normalises-here', why: 'a relinked edge collides with the survivor\'s under any spelling of its relationship (spellingsOf)' },
  'server/src/brain/relink-references.ts:relinkEdgesOfRecord': { word: 'normalises-here', why: 'a relinked edge is a duplicate when the survivor holds its relationship under any spelling (spellingsOf); the rest are re-keyed as stored' },
  'server/src/brain/relink-references.ts:storedEdgeIdentities': { word: 'normalises-here', why: 'reads the rows of every spelling of each identity a relink produces (spellingsOf)' },
  'server/src/brain/forks.ts:resolveOrphan': { word: 'stored-form', why: 'an orphan fork edge kept under its own stored identity' },
  'server/src/db/rekey-memory-kind-to-fact.ts:rekeyMemoryKindToFact': { word: 'stored-form', why: 'boot migration of stored rows' },
  'server/src/sync/upsert-plan.ts:uniqueKey': { word: 'stored-form', why: 'a sync arrival is stored as the peer sent it (my instance is my data)' },
  'server/src/review/contradiction-acts.ts:resolveCandidate': { word: 'stored-form', why: 'the supersedes edge: a label the server reserves, never an inverse name' },
};

/** Every identity site of `index`: `path:function` -> the identity functions it names outside their own module. */
function identitySites(index) {
  const spans = new Map();
  for (const [key, b] of index.bodies) {
    if (b.alias) continue;
    if (!spans.has(b.file)) spans.set(b.file, []);
    spans.get(b.file).push({ key, start: b.start, end: b.end });
  }
  const sites = new Map();
  for (const [file, src] of index.sources) {
    // The import and re-export statements, whole (from the keyword to the module string): a name there is not a use.
    const declarations = [...src.matchAll(/\b(?:import|export)\s+(?:type\s+)?\{[^}]*\}\s*from\s*['"][^'"]+['"]/g)]
      .map(m => [m.index, m.index + m[0].length]);
    for (const name of IDENTITY_FUNCTIONS) {
      const target = index.resolve(file, name);
      // Not imported here (or this is its own module): a local of the same name, or the definition.
      if (!target || target.split(':')[0] === file) continue;
      for (const m of src.matchAll(new RegExp(String.raw`(?<![\w$.])${name}(?![\w$])`, 'g'))) {
        if (declarations.some(([start, end]) => start <= m.index && m.index < end)) continue;
        const at = (spans.get(file) ?? []).filter(s => s.start <= m.index && m.index < s.end)
          .sort((a, b) => (a.end - a.start) - (b.end - b.start))[0];
        const key = at ? at.key : `${file}:<module>`;
        if (!sites.has(key)) sites.set(key, new Set());
        sites.get(key).add(name);
      }
    }
  }
  return sites;
}

/** Whether `body` calls anything `edge-declared-form.ts` exports (resolved through `file`'s imports). */
function callsTheDeclaredForm(index, file, body) {
  return [...callsIn(body, { closures: true })].some(n => index.resolve(file, n)?.startsWith(`${DECLARED_FORM}:`));
}

const INDEX = moduleIndex(SERVER_CODE_ROOTS);
const FOUND = identitySites(INDEX);
const KEYS = [...FOUND.keys()];

describe('the derivation works', () => {
  it(`found the identity sites (floor ${SITE_FLOOR}), the one-edge door among them`, () => {
    assert.ok(KEYS.length >= SITE_FLOOR, `only ${KEYS.length} sites found: ${KEYS.join(', ')}`);
    assert.ok(FOUND.get('server/src/brain/edges.ts:upsertEdge')?.has('planEdge'), 'the derivation lost upsertEdge\'s call of planEdge');
  });

  it('the map says one of the three words, with a reason, for each entry', () => {
    assert.deepEqual(Object.entries(SITES).filter(([, v]) => !WORDS.has(v.word) || !v.why).map(([k]) => k), []);
  });

  it('a module planted to mint an edge id around the planner is found unclaimed (mutation)', () => {
    const planted = 'server/src/brain/planted-edge-minter.ts';
    const sources = new Map([
      ['server/src/brain/edge-id.ts', readFileSync(join(REPO_ROOT, 'server/src/brain/edge-id.ts'), 'utf8')],
      [planted, "import { edgeIdFor } from './edge-id.js';\nexport function mintAround(a: string, b: string, l: string): string { return edgeIdFor(a, b, l); }\n"],
    ]);
    const sites = identitySites(indexSources(sources, { functionFloor: 1 }));
    assert.deepEqual([...sites.keys()].filter(k => !(k in SITES)), [`${planted}:mintAround`]);
  });
});

describe('every edge identity site says whether it normalises', () => {
  it('every site is claimed', () => {
    assert.deepEqual(KEYS.filter(k => !(k in SITES)).map(k => `${k} (${[...FOUND.get(k)].join(', ')})`), [],
      'these mint, find or move an edge by its identity with no word: hand the edge to the planner, normalise it here '
      + '(edge-declared-form.ts), or say stored-form and why');
  });

  it('every entry still names a site', () => {
    assert.deepEqual(Object.keys(SITES).filter(k => !FOUND.has(k)), [], 'entries for sites that no longer exist — delete them');
  });

  it('a planner site hands the edge only to a normaliser', () => {
    const around = Object.entries(SITES).filter(([, v]) => v.word === 'planner')
      .flatMap(([k]) => [...(FOUND.get(k) ?? [])].filter(n => !NORMALISERS.has(n)).map(n => `${k} (${n})`));
    assert.deepEqual(around, [], 'these say planner and derive or look up an identity themselves');
  });

  it('a normalises-here site calls edge-declared-form.ts', () => {
    const silent = Object.entries(SITES).filter(([, v]) => v.word === 'normalises-here')
      .filter(([k]) => { const b = INDEX.bodies.get(k); return !b || !callsTheDeclaredForm(INDEX, b.file, b.body); }).map(([k]) => k);
    assert.deepEqual(silent, [], 'these claim to normalise and call nothing of edge-declared-form.ts');
  });
});

/**
 * The finders of a stored edge by a triplet that are not the planner (pre-ship R1 to R5, A1): each asks THE one function that names the triplets a
 * relationship is stored under (`spellingsOf`, which `tripletsToRead` is made of), so a relationship stored under the inverse name, or as the
 * symmetric reverse, is the edge found, whichever door looks. A finder not listed here is found by `every edge identity site is claimed`.
 */
const FINDERS = [
  'server/src/brain/write-plan/guarded-relabel.ts:declareRelabel', 'server/src/brain/merge.ts:detectDuplicateEdges', 'server/src/brain/relink-references.ts:storedEdgeIdentities',
  'server/src/rdf/import-plan.ts:convergesBefore', 'server/src/rdf/sparql-update-plan.ts:storedNamed', 'server/src/brain/write-plan/guarded-relabel.ts:writeRelabel',
  'server/src/quota/record-growth.ts:requestedEdge',
];
describe('every finder of a stored edge asks for every spelling of its relationship', () => {
  it('each calls spellingsOf, tripletsToRead or convergedEdge of edge-declared-form.ts', () => {
    const asks = new Set(['spellingsOf', 'tripletsToRead', 'convergedEdge', 'findSpelledEdge']);
    const silent = FINDERS.filter(k => {
      const b = INDEX.bodies.get(k);
      return !b || ![...callsIn(b.body, { closures: true })].some(n => asks.has(n) && INDEX.resolve(b.file, n) !== undefined);
    });
    assert.deepEqual(silent, [], 'these find a stored edge by one spelling of its triplet (or are not found)');
  });
});

describe('the planner normalises at its waist (R3 pick A)', () => {
  const callsDeclared = (body) => callsTheDeclaredForm(INDEX, PLAN_EDGE, body) && callsIn(body, { closures: true }).has('declaredEdge');

  it('each of the four planner entries calls declaredEdge', () => {
    const missing = PLANNER_ENTRIES.filter(e => !callsDeclared(INDEX.bodies.get(`${PLAN_EDGE}:${e}`)?.body ?? ''));
    assert.deepEqual(missing, [], 'these planner entries look an edge up or derive its id from the triplet as sent');
  });

  it('the one stored-edge lookup (storedEdgeOf) calls convergedEdge', () => {
    const body = INDEX.bodies.get(`${PLAN_EDGE}:storedEdgeOf`)?.body ?? '';
    assert.ok(callsIn(body, { closures: true }).has('convergedEdge')
      && INDEX.resolve(PLAN_EDGE, 'convergedEdge')?.startsWith(`${DECLARED_FORM}:`), 'storedEdgeOf does not converge a symmetric reverse write');
  });

  it('meantEdgesFor without its declaredEdge call fails the entry check (mutation)', () => {
    const body = INDEX.bodies.get(`${PLAN_EDGE}:meantEdgesFor`)?.body ?? '';
    assert.ok(callsDeclared(body), 'meantEdgesFor does not call declaredEdge: the mutation has nothing to remove');
    const mutated = body.replace(/\bdeclaredEdge\s*\(/g, 'rawEdge(');
    assert.notEqual(mutated, body);
    assert.equal(callsDeclared(mutated), false);
  });
});
