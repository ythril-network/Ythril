/**
 * The shard files of "a companion key is refused alike on every door" together run every door, mode and bad write once, and no case twice
 * (Q-1037, bundle-392).
 *
 * ## What it prevents
 *
 * The refusal test held 462 cases in one file and took 219 s in CI: the shard that ran it waited on it. It is cut into one file per
 * family of doors (`SHARDS` in `_companion-key-refusal-cases.mjs`), each calling `defineRefusalCases('<shard>', ...)` of the database
 * helper. A cut is where a case stops running without anything going red: a door in no shard file, a shard no file calls, one shard called
 * by two files (its cases run twice and the other shard's never), a door added to the builders that no shard takes, or the old whole file
 * left beside its shards.
 *
 * ## The rule
 *
 * Every file whose name starts `a-companion-key-is-refused-alike-on-every-door` and ends `-db.test.js` calls `defineRefusalCases` once, with
 * a shard that exists; every shard is called by exactly one file; and the cases of those shards are, as a set and with no title twice, every
 * builder door times every mode times (each bad write, and the valid companions), plus the schema dry run and the push per mode and bad
 * write. The expected set is written out here from the builder list, not taken from `refusalCases`. Every door the door table names as a
 * request builder is one of those builders.
 *
 * ## Seen red
 *
 * On the layout before the cut (one file, no shard call): "runs no shard", and no file for `rest` or `mcp`.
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
 * What is wrong with a set of family files, as sentences. `files` is `[{ path, source }]`; `builders` the builder names; `tableDoors` the
 * door table; `shards` the shard table.
 */
function shardProblems({ files, builders = BUILDER_NAMES, tableDoors = DOORS, shards = SHARDS }) {
  const problems = [];
  const callsOf = new Map();
  for (const f of files) {
    const calls = [...stripComments(f.source).matchAll(/defineRefusalCases\(\s*'([^']+)'/g)].map(m => m[1]);
    if (calls.length === 0) problems.push(`${f.path}: runs no shard (no defineRefusalCases call)`);
    if (calls.length > 1) problems.push(`${f.path}: calls defineRefusalCases ${calls.length} times`);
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

const shardFile = (shard, extra = '') => ({ path: `testing/standalone/a-companion-key-is-refused-alike-on-every-door-${shard}-db.test.js`, source: `await defineRefusalCases('${shard}', { suite: 'x' });${extra}` });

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
    const f = { path: shardFile('rest').path, source: "// await defineRefusalCases('rest', {})\nconst x = 1;" };
    assert.ok(shardProblems({ files: [f, shardFile('mcp')] }).some(p => p.includes('runs no shard')));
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
