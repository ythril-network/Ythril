/**
 * The shard files of "a companion key is refused alike on every door" together run every door, mode and bad write once, and no case twice
 * (Q-1037, bundle-392).
 *
 * ## What it prevents
 *
 * The refusal test held 462 cases in one file and took 219 s in CI: the shard that ran it waited on it. It is cut into one file per
 * family of doors (`SHARDS` in `_companion-key-refusal-cases.mjs`), each calling `refusalShard('<shard>', ...)` of the database
 * helper. A cut is where a case stops running without anything going red: a door in no shard file, a shard no file calls, one shard called
 * by two files (its cases run twice and the other shard's never), a door added to the builders that no shard takes, or the old whole file
 * left beside its shards.
 *
 * ## The rule
 *
 * Every file whose name starts `a-companion-key-is-refused-alike-on-every-door` and ends `-db.test.js` calls `refusalShard` once, with
 * a shard that exists, and declares in full what runs it (the hooks and the one loop over every group and every case, with nothing else reading
 * the groups or the cases): the counts below come from `refusalCases`, so a file that registered a slice of its shard would pass them;
 * every shard is called by exactly one file; and the cases of those shards are, as a set and with no title twice, every
 * builder door times every mode times (each bad write, and the valid companions), plus the schema dry run and the push per mode and bad
 * write. The expected set is written out here from the builder list, not taken from `refusalCases`. Every door the door table names as a
 * request builder is one of those builders.
 *
 * ## Seen red
 *
 * On the layout before the cut (one file, no shard call): "runs no shard", and no file for `rest` or `mcp`. On the gate that read only the call
 * (bundle-392 final review, N11): a file looping `shard.groups.slice(0, 1)` passed.
 *
 * Run: node --test testing/standalone/a-companion-key-refusal-shards-run-every-door-once.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { trackedSources, REPO_ROOT } from './_sources.mjs';
import { stripComments } from './_strip-comments.mjs';
import { DOORS } from './_companion-key-door-table.mjs';
import { BUILDER_NAMES, BAD, SHARDS, refusalCases } from './_companion-key-refusal-cases.mjs';

const FAMILY = /^testing\/standalone\/a-companion-key-is-refused-alike-on-every-door.*-db\.test\.js$/;

/** The titles every shard file together must run: written out from the builder names, with its own mode list. */
function expectedTitles(builders) {
  const titles = [];
  for (const door of builders) {
    for (const mode of ['strict', 'warn', 'off']) {
      for (const bad of BAD) titles.push(`${door} ${mode}: ${bad.name}`);
      titles.push(`${door} ${mode}: valid companions are stored`);
    }
  }
  for (const mode of ['strict', 'warn', 'off']) {
    for (const bad of BAD) {
      titles.push(`schema_validate ${mode}: ${bad.name}`);
      titles.push(`push ${mode}: ${bad.name} is stored and recorded`);
    }
  }
  return titles;
}

/**
 * What a shard file must declare itself (see the header of `_companion-key-refusal-run.mjs`): the hooks, and the one loop that registers every group and every
 * case of the shard and runs each one's own `run`. The counts above come from `refusalCases`, not from what a file registers, so a file that
 * calls its shard and then registers a slice of it, or none, or a case that runs nothing, would pass without this. Each pattern is built fresh per use.
 */
function declarationProblems(f) {
  const source = stripComments(f.source);
  const wrong = [];
  const once = (re) => (source.match(new RegExp(re, 'g')) ?? []).length === 1;
  if (!/const shard = await refusalShard\(/.test(source)) wrong.push('the call as `const shard = await refusalShard(...)`');
  if (!once('before\\(shard\\.before\\)')) wrong.push('`before(shard.before)` once');
  if (!once('after\\(shard\\.after\\)')) wrong.push('`after(shard.after)` once');
  const loop = /for \(const g of shard\.groups\) \{\s*describe\(g\.title, \{ skip: shard\.skip \}, \(\) => \{ for \(const c of g\.cases\) it\(c\.title, c\.run\); \}\);\s*\}/;
  if (!loop.test(source)) wrong.push('the loop `for (const g of shard.groups) { describe(g.title, { skip: shard.skip }, () => { for (const c of g.cases) it(c.title, c.run); }); }` whole');
  // Nothing else may read the groups or the cases: a slice, a filter, a length set or a break before the loop is a part of the shard left out.
  if (!once('shard\\.groups') || !once('g\\.cases') || /\b(break|continue|return)\b/.test(source)) wrong.push('no other use of `shard.groups` or `g.cases`, and no break, continue or return');
  return wrong.map(w => `${f.path}: does not run every group and case: it must declare ${w}`);
}

/**
 * What is wrong with a set of family files, as sentences. `files` is `[{ path, source }]`; `builders` the builder names; `tableDoors` the
 * door table; `shards` the shard table.
 */
function shardProblems({ files, builders = BUILDER_NAMES, tableDoors = DOORS, shards = SHARDS }) {
  const problems = [];
  const callsOf = new Map();
  for (const f of files) {
    const calls = [...stripComments(f.source).matchAll(/refusalShard\(\s*'([^']+)'/g)].map(m => m[1]);
    if (calls.length === 0) problems.push(`${f.path}: runs no shard (no refusalShard call)`);
    if (calls.length > 1) problems.push(`${f.path}: calls refusalShard ${calls.length} times`);
    if (calls.length > 0) problems.push(...declarationProblems(f));
    for (const shard of calls) {
      if (!Object.hasOwn(shards, shard)) { problems.push(`${f.path}: shard '${shard}' does not exist`); continue; }
      callsOf.set(shard, [...(callsOf.get(shard) ?? []), f.path]);
    }
  }
  for (const shard of Object.keys(shards)) {
    const by = callsOf.get(shard) ?? [];
    if (by.length === 0) problems.push(`shard '${shard}': no file runs it`);
    if (by.length > 1) problems.push(`shard '${shard}': run by ${by.length} files (${by.join(', ')})`);
  }
  for (const [label, name] of Object.entries(tableDoors)) {
    if (/^(rest|mcp)-/.test(name) && !builders.includes(name)) problems.push(`door table: '${label}' names the builder '${name}', which no shard can run`);
  }
  const have = new Map();
  for (const [shard, by] of callsOf) {
    for (const c of refusalCases(shard, builders, shards)) have.set(c.title, (have.get(c.title) ?? 0) + by.length);
  }
  const want = expectedTitles(builders);
  for (const title of want) if (!have.has(title)) problems.push(`no shard runs: ${title}`);
  for (const [title, n] of have) if (n > 1) problems.push(`run ${n} times: ${title}`);
  for (const title of have.keys()) if (!want.includes(title)) problems.push(`not an expected case: ${title}`);
  return problems;
}

const readFamily = () => trackedSources('testing/standalone', { ext: ['-db.test.js'], floor: 100 })
  .filter(p => FAMILY.test(p))
  .map(path => ({ path, source: readFileSync(join(REPO_ROOT, path), 'utf8') }));

/** The text of a shard file as the repository holds it: the call, the hooks, and the one loop over every group and every case. */
const SHARD_SOURCE = (shard, loop = 'for (const g of shard.groups) {\n  describe(g.title, { skip: shard.skip }, () => { for (const c of g.cases) it(c.title, c.run); });\n}') =>
  `const shard = await refusalShard('${shard}', { suite: 'x' });\nbefore(shard.before);\nafter(shard.after);\n${loop}\n`;

const shardFile = (shard, extra = '') => ({ path: `testing/standalone/a-companion-key-is-refused-alike-on-every-door-${shard}-db.test.js`, source: `${SHARD_SOURCE(shard)}${extra}` });

describe('the refusal shard files run every door once', () => {
  it('the repository holds one file per shard and runs every case once', () => {
    const files = readFamily();
    assert.ok(files.length > 0, 'no refusal test file found');
    assert.deepEqual(shardProblems({ files }), []);
  });

  it('no two expected cases share a title', () => {
    const titles = expectedTitles(BUILDER_NAMES);
    assert.equal(new Set(titles).size, titles.length);
  });

  it('a conforming pair of files has no problem', () => {
    assert.deepEqual(shardProblems({ files: [shardFile('rest'), shardFile('mcp')] }), []);
  });

  it('the old whole file, with no shard call, is refused (seen red on the layout before the cut)', () => {
    const old = { path: 'testing/standalone/a-companion-key-is-refused-alike-on-every-door-db.test.js', source: "const d = await openCompanionKeyDoors({ suite: 'cmpkeyrefused' });" };
    const problems = shardProblems({ files: [old] });
    assert.ok(problems.some(p => p.includes('runs no shard')), problems.join('\n'));
    assert.ok(problems.some(p => p.includes("shard 'rest': no file runs it")), problems.join('\n'));
  });

  it('a shard no file runs is refused, and its doors are named as not run', () => {
    const problems = shardProblems({ files: [shardFile('rest')] });
    assert.ok(problems.some(p => p.includes("shard 'mcp': no file runs it")), problems.join('\n'));
    assert.ok(problems.includes('no shard runs: mcp-save-entity strict: a bad tag'), problems.join('\n'));
  });

  it('one shard run by two files is refused, with its cases counted twice', () => {
    const problems = shardProblems({ files: [shardFile('rest'), shardFile('rest', '\n// copy'), shardFile('mcp')].map((f, i) => (i === 1 ? { ...f, path: f.path.replace('-db.test', '-2-db.test') } : f)) });
    assert.ok(problems.some(p => p.includes("shard 'rest': run by 2 files")), problems.join('\n'));
    assert.ok(problems.includes('run 2 times: rest-create-entity strict: a bad tag'), problems.join('\n'));
  });

  it('a shard named in a comment is not a call', () => {
    const f = { path: shardFile('rest').path, source: "// await refusalShard('rest', {})\nconst x = 1;" };
    assert.ok(shardProblems({ files: [f, shardFile('mcp')] }).some(p => p.includes('runs no shard')));
  });

  it('a file that calls its shard but runs only part of it is refused (the counts come from refusalCases, not from what runs)', () => {
    const only = (loop) => ({ path: shardFile('rest').path, source: SHARD_SOURCE('rest', loop) });
    const run = 'describe(g.title, { skip: shard.skip }, () => { for (const c of g.cases) it(c.title, c.run); });';
    const partial = {
      'a slice of the groups': `for (const g of shard.groups.slice(0, 1)) {\n  ${run}\n}`,
      'a filter of the groups': `for (const g of shard.groups.filter(x => x.title)) {\n  ${run}\n}`,
      'a slice of the cases': `for (const g of shard.groups) {\n  describe(g.title, { skip: shard.skip }, () => { for (const c of g.cases.slice(0, 1)) it(c.title, c.run); });\n}`,
      'a break after the first group': `for (const g of shard.groups) {\n  ${run}\n  break;\n}`,
      'no loop at all': '',
      'a case that is registered but never run': `for (const g of shard.groups) {\n  describe(g.title, { skip: shard.skip }, () => { for (const c of g.cases) it(c.title, () => {}); });\n}`,
    };
    for (const [what, loop] of Object.entries(partial)) {
      const problems = shardProblems({ files: [only(loop), shardFile('mcp')] });
      assert.ok(problems.some(p => p.includes('does not run every group and case')), `${what}: ${problems.join('\n')}`);
    }
    const hooks = { path: shardFile('rest').path, source: SHARD_SOURCE('rest').replace('before(shard.before);\n', '') };
    assert.ok(shardProblems({ files: [hooks, shardFile('mcp')] }).some(p => p.includes('does not run every group and case')));
    const trimmed = { path: shardFile('rest').path, source: `${SHARD_SOURCE('rest')}shard.groups.length = 1;\n` };
    assert.ok(shardProblems({ files: [trimmed, shardFile('mcp')] }).some(p => p.includes('does not run every group and case')));
  });

  it('a call naming a shard that does not exist is refused', () => {
    assert.ok(shardProblems({ files: [shardFile('rest'), shardFile('mcp'), shardFile('soap')] }).some(p => p.includes("shard 'soap' does not exist")));
  });

  it('a builder no shard prefix takes is refused', () => {
    const problems = shardProblems({ files: [shardFile('rest'), shardFile('mcp')], builders: [...BUILDER_NAMES, 'grpc-save-entity'] });
    assert.ok(problems.includes('no shard runs: grpc-save-entity strict: a bad tag'), problems.join('\n'));
  });

  it('a door the table names as a builder that does not exist is refused', () => {
    const problems = shardProblems({ files: [shardFile('rest'), shardFile('mcp')], tableDoors: { ...DOORS, 'POST /x': 'rest-create-widget' } });
    assert.ok(problems.some(p => p.includes("'rest-create-widget'")), problems.join('\n'));
  });

  it('a shard whose prefix matches nothing runs none of its doors', () => {
    const problems = shardProblems({ files: [shardFile('rest'), shardFile('mcp')], shards: { rest: { prefix: 'res-', dryRunAndPush: false }, mcp: SHARDS.mcp } });
    assert.ok(problems.includes('no shard runs: rest-bulk-chrono off: valid companions are stored'), problems.join('\n'));
  });

  it('a shard that runs the dry run and push as well as another is refused', () => {
    const problems = shardProblems({ files: [shardFile('rest'), shardFile('mcp')], shards: { rest: { ...SHARDS.rest, dryRunAndPush: true }, mcp: SHARDS.mcp } });
    assert.ok(problems.includes('run 2 times: push strict: a bad tag is stored and recorded'), problems.join('\n'));
  });
});
