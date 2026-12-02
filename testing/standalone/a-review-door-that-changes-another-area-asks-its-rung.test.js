/**
 * A review-queue door that changes another area asks that area's rung, and its rights row says so (Q-364, gate (e)).
 *
 * ## The defect
 *
 * The review queues (duplicates, contradictions, conflicts) are priced at `dataQuality`. Some of their doors change another area: a
 * duplicate merge deletes an entity, a contradiction resolve draws an edge and marks a record, a dismiss or reopen undoes a claim's edge
 * and mark, a conflict resolve deletes, moves and places files. A row names one area, so the second rung lived in the handler, and only
 * the merge asked it (Q-304); the other five doors let a token holding `dataQuality: write` and only `read` on knowledge or files change
 * them. Nothing saw it, because no check knew which doors write another area.
 *
 * ## The rule, derived rather than listed
 *
 * - The rows are every `ROUTE_RIGHTS` row at `dataQuality`, each matched to its registration (`mountedRoutes`) and walked through the call
 *   graph from its handler, closures included (`_call-graph.mjs`).
 * - The writers are derived: every function that asks the space write gate (`askingFunctions()`), its area read from the write family it
 *   names (`'files'`, or a knowledge family), plus the leaf writers that change an area without asking the gate themselves, each of which
 *   must resolve to an export (no rot). Only the first writer on a path counts: what a writer does inside it is that writer's own (a
 *   file's metadata edit reconciles its links, and is a files write on every door that makes it). The path is the walk's first one
 *   (breadth first), so a second route to a writer that does not pass another writer is not seen — stated, not implied.
 * - **Every area a door's walk reaches a writer of is named in the row's `alsoNeeds`, and nothing else is.** A declaration with no writer
 *   behind it is as wrong as a writer with no declaration.
 * - **Every `alsoNeeds` entry is asked with literals on the way:** `of: 'record'` by a two-rung lookup of `auth/find-where-token-may.ts`
 *   (its `actArea` and `actNeeds`); `of: 'target'` or `'claim'` by a rung predicate of `auth/reachable-spaces.ts`. A hand-written second
 *   rung is not accepted in place of the lookup: the lookup is where no door can drop it.
 * - **The bulk resolve computes its two-rung space list once** (M7): it reaches the list form of the lookup and never the per-record one.
 *
 * One exception, in {@link EXEMPT}, with its reason and its review date.
 *
 * Run: node --test testing/standalone/a-review-door-that-changes-another-area-asks-its-rung.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mountedRoutes } from './_routes.mjs';
import { moduleIndex, callSitesIn, walkFrom, routeHandlerRoots, pathTo } from './_call-graph.mjs';
import { argumentsOf } from './_structural-window.mjs';
import { SERVER_CODE_ROOTS } from './_sources.mjs';
import { askingFunctions } from './_space-write-askers.mjs';
import { ts } from '../_shared/syntax-tree.mjs';

const { ROUTE_RIGHTS } = await import('../../server/dist/auth/space-rights.js');

const LOOKUP_FILE = 'server/src/auth/find-where-token-may.ts';
const PRIMITIVES_FILE = 'server/src/auth/reachable-spaces.ts';
const QUEUE_AREA = 'dataQuality';

/** The write families of knowledge (`spaces/space-write-gate.ts`): a gate asked for one of them is a knowledge write. */
const KNOWLEDGE_FAMILIES = new Set(['facts', 'entities', 'edges', 'chrono', 'links']);
/** Writers that change an area without asking the write gate in their own body, by area. Each must resolve to an export. */
const LEAF_WRITERS = {
  knowledge: [['server/src/brain/edges.ts', 'upsertEdge'], ['server/src/brain/edges.ts', 'deleteEdge'],
    ['server/src/brain/retire-record.ts', 'retireRecord'], ['server/src/brain/retire-record.ts', 'reinstateRecord'],
    ['server/src/brain/merge.ts', 'mergeEntities']],
  files: [['server/src/files/files.ts', 'placeIfFree'], ['server/src/files/stored-bytes.ts', 'deleteStoredIfPresent'],
    ['server/src/files/stored-bytes.ts', 'moveStored'], ['server/src/files/file-meta.ts', 'updateFileMeta']],
};

/**
 * Doors whose writer is not this gate's question. Each entry: the route, why, and when to look again.
 */
const EXEMPT = [
  { route: 'POST /api/duplicates/scan', reviewBy: '2027-06-01',
    why: 'runs the space\'s configured dupeRules, whose automerge deletes entities; who may configure and start a merging scan waits on '
      + 'the owner (D-95), and the background sweep runs the same rule with no token at all' },
];

const index = moduleIndex(SERVER_CODE_ROOTS);

/** The exports of `file` whose parameter list names `params`, with each parameter's position and whether it answers a list. */
function exportsTaking(file, params) {
  const src = index.sources.get(file);
  assert.ok(src, `${file} is not in the index — re-anchor this gate`);
  const out = new Map();
  for (const m of src.matchAll(/(?:^|\n)export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*(?:<[^>(]*>)?\s*\(/g)) {
    const paren = m.index + m[0].length - 1;
    const names = argumentsOf(src, paren, `${file}:${m[1]}`).map(p => (/^\s*([A-Za-z_$][\w$]*)/.exec(p) ?? [])[1]);
    if (!params.every(p => names.includes(p))) continue;
    const close = src.indexOf('{', src.indexOf(')', paren));
    out.set(m[1], { at: Object.fromEntries(params.map(p => [p, names.indexOf(p)])), list: /string\[\]\s*>?\s*$/.test(src.slice(paren, close).trim()) });
  }
  return out;
}

const LOOKUPS = exportsTaking(LOOKUP_FILE, ['actArea', 'actNeeds']);
const PREDICATES = new Map([...exportsTaking(PRIMITIVES_FILE, ['area', 'needs'])].filter(([, p]) => !p.list));

/** Every writer key the walk can reach, with the area it writes. */
function writers() {
  const out = new Map();
  const family = (call) => {
    const arg = call.arguments[1];
    if (!arg || !ts.isStringLiteralLike(arg)) return null;
    return arg.text === 'files' ? 'files' : KNOWLEDGE_FAMILIES.has(arg.text) ? 'knowledge' : null;
  };
  for (const a of askingFunctions()) {
    if (a.name === '(anonymous)') continue;
    for (const call of [...a.asks, ...a.wraps]) {
      const area = family(call);
      if (area) out.set(a.key, area);
    }
  }
  for (const [area, list] of Object.entries(LEAF_WRITERS)) {
    for (const [file, name] of list) {
      const src = index.sources.get(file) ?? '';
      assert.match(src, new RegExp(`(?:^|\\n)export\\s+(?:async\\s+)?function\\s+${name}\\b`), `${file} no longer exports ${name} — re-anchor LEAF_WRITERS`);
      out.set(`${file}:${name}`, area);
    }
  }
  return out;
}

const WRITERS = writers();

/** The literal string arguments of every call to one of `targets` (a Map of name -> parameter positions) in the reached bodies. */
function literalCalls(reached, targets, from) {
  const found = [];
  for (const key of reached) {
    const entry = index.bodies.get(key);
    if (!entry) continue;
    for (const s of callSitesIn(entry.body, { closures: true })) {
      if (!targets.has(s.name)) continue;
      const resolved = index.resolve(entry.file, s.name);
      if (resolved !== `${from}:${s.name}`) continue;
      let args;
      try { args = argumentsOf(entry.body, s.paren, `${key}: ${s.name}(`); } catch { continue; }
      const lit = (i) => (/^(['"])([^'"]*)\1$/.exec((args[i] ?? '').trim()) ?? [])[2] ?? null;
      found.push({ name: s.name, in: key, values: Object.fromEntries(Object.entries(targets.get(s.name).at).map(([p, i]) => [p, lit(i)])) });
    }
  }
  return found;
}

const regs = mountedRoutes();
const rows = ROUTE_RIGHTS.filter(r => r.area === QUEUE_AREA).map((row) => {
  const name = `${row.method} ${row.route}`;
  const reg = regs.find(r => r.method === row.method && r.path === row.route);
  if (!reg) return { row, name, reg: null };
  const { seen, parent } = walkFrom(index, routeHandlerRoots(index, reg), { closures: true });
  const areas = new Map();
  for (const key of seen) {
    const area = WRITERS.get(key);
    if (!area || area === QUEUE_AREA || areas.has(area)) continue;
    // The FIRST writer on the path is the door's act; what a writer does inside is that writer's own (a file's metadata edit reconciles the
    // file's links, and is a files write on every door that makes it), so a writer reached only through another writer is not counted.
    const chain = pathTo(parent, key);
    if (chain.slice(0, -1).some(k => WRITERS.has(k))) continue;
    areas.set(area, chain.join(' -> '));
  }
  return { row, name, reg, seen, areas };
});

describe('a review door that changes another area asks its rung', () => {
  it('derived the rows, the writers, the lookups and the predicates', () => {
    assert.ok(rows.length >= 15, `only ${rows.length} ${QUEUE_AREA} rows derived — the filter is wrong`);
    assert.deepEqual(rows.filter(r => !r.reg).map(r => r.name), [], 'these rows match no registration');
    assert.ok([...WRITERS.values()].filter(a => a === 'files').length >= 5, 'fewer than five files writers derived');
    assert.ok([...WRITERS.values()].filter(a => a === 'knowledge').length >= 5, 'fewer than five knowledge writers derived');
    assert.ok([...LOOKUPS.values()].some(l => !l.list), `${LOOKUP_FILE} exports no two-rung lookup of one record (actArea, actNeeds)`);
    assert.ok([...LOOKUPS.values()].some(l => l.list), `${LOOKUP_FILE} exports no two-rung space list (actArea, actNeeds)`);
    assert.ok(PREDICATES.has('holdsRung'), `no per-space rung predicate derived from ${PRIMITIVES_FILE}`);
  });

  it('each exemption names a row, gives its reason and is not past its review date', () => {
    const today = new Date().toISOString().slice(0, 10);
    for (const e of EXEMPT) {
      assert.ok(rows.some(r => r.name === e.route), `exemption ${e.route} names no ${QUEUE_AREA} row`);
      assert.ok(e.why && e.why.length > 20, `exemption ${e.route} has no reason`);
      assert.ok(e.reviewBy >= today, `exemption ${e.route} is past its review date ${e.reviewBy}`);
    }
    console.log(`# exemptions: ${EXEMPT.length}`);
  });

  const judged = rows.filter(r => r.reg && !EXEMPT.some(e => e.route === r.name));

  it('floor: at least six doors reach a writer of another area', () => {
    const writing = judged.filter(r => r.areas.size > 0).map(r => r.name);
    assert.ok(writing.length >= 6, `only ${writing.length} doors reach a writer of another area — the walk or the writers are wrong: ${writing.join(', ')}`);
  });

  it('every area a door writes is in its row\'s alsoNeeds at write, and nothing else is', () => {
    const offenders = [];
    for (const r of judged) {
      const declared = new Map((r.row.alsoNeeds ?? []).map(n => [n.area, n]));
      for (const [area, via] of r.areas) {
        const d = declared.get(area);
        if (!d) offenders.push(`${r.name}: writes ${area} and its row's alsoNeeds does not name it — ${via}`);
        else if (d.needs !== 'write') offenders.push(`${r.name}: writes ${area} and its row asks '${d.needs}' there`);
      }
      for (const area of declared.keys()) {
        if (!r.areas.has(area)) offenders.push(`${r.name}: its row's alsoNeeds names ${area}, and no writer of it is reached`);
      }
    }
    assert.deepEqual(offenders, [], offenders.join('\n'));
  });

  it('every alsoNeeds entry is asked with literals: a record\'s by the two-rung lookup, a target\'s or a claim\'s by a rung predicate', () => {
    const offenders = [];
    for (const r of judged) {
      for (const n of r.row.alsoNeeds ?? []) {
        if (n.of === 'record') {
          const asks = literalCalls(r.seen, LOOKUPS, LOOKUP_FILE);
          if (!asks.some(c => c.values.actArea === n.area && c.values.actNeeds === n.needs)) {
            offenders.push(`${r.name}: no two-rung lookup passes ${n.area}/${n.needs} as a literal (found: ${JSON.stringify(asks.map(c => c.values))})`);
          }
        } else {
          const asks = literalCalls(r.seen, PREDICATES, PRIMITIVES_FILE);
          if (!asks.some(c => c.values.area === n.area && c.values.needs === n.needs)) {
            offenders.push(`${r.name}: no rung predicate asks ${n.area}/${n.needs} for its ${n.of}`);
          }
        }
      }
    }
    assert.deepEqual(offenders, [], offenders.join('\n'));
  });

  it('the bulk resolve computes its two-rung space list once, never a lookup per id', () => {
    const bulk = judged.find(r => r.name === 'POST /api/conflicts/bulk-resolve');
    assert.ok(bulk, 'POST /api/conflicts/bulk-resolve has no row — re-anchor');
    const lists = new Map([...LOOKUPS].filter(([, l]) => l.list));
    const singles = new Map([...LOOKUPS].filter(([, l]) => !l.list));
    assert.ok(literalCalls(bulk.seen, lists, LOOKUP_FILE).some(c => c.values.actArea === 'files'), 'the bulk resolve does not compute its files-write space list');
    assert.deepEqual(literalCalls(bulk.seen, singles, LOOKUP_FILE).map(c => c.in), [], 'the bulk resolve looks each id up through the space walk');
  });
});
