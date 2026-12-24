/**
 * The four docs-surface flow-check probes decide from the repository, and a planted copy of each defect fails them.
 *
 * ## The failure this prevents (Q-876, YF-123)
 *
 * `check-i-docs-parameters-listed`, `check-i-docs-response-fields-listed`, `check-i-docs-userguide-half-present` and
 * `check-i-docs-pages-and-nav-complete` are named by the loop's planning and audit passes. Ythril had no probe for any of them, so
 * `project-check.mjs` answered "cannot answer" and each was judged by reading, every bundle. Writing them found fifteen places where an
 * integrator was told less than the code accepts or answers (`superseded` on edges and chrono, `skipTlsVerify`, `merkle`, the local-agent body,
 * `nliConfigured`, `mediaCeilings`, ...), each now written down.
 *
 * - parameters: every key a REST route accepts (the route reader the parity gates use) and every property of an MCP tool's input schema is a word
 *   on a page that names the route or the tool.
 * - response fields: every top-level key of a route's literal success answer is on a page that names the route.
 * - user guide: every parameter both doors take and the client sends is named, as a word or in words, in the user-guide section that documents its capability.
 * - pages and nav: every docs page is linked from its guide's index (or from the README or another page), every index link has a file, and every
 *   route and tool the changelog adds is documented.
 *
 * Each rule is proven on a planted copy of the defect taken from the repository's own text (a real docs word removed from the pages that held it,
 * a real route line given a field, a real link retargeted, a real changelog route renamed), and on the real repository, which must hold.
 * An exception is an entry in the probe's `.allow.json` with a reason and a reviewBy date; one without either, or past its date, fails the probe.
 *
 * Run: node --test testing/standalone/the-docs-flow-probes-decide-from-the-code.test.js   (after `npm run build:server`)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { testChildEnv } from '../_shared/test-child-env.mjs';
import { readTrackedSources, REPO_ROOT } from './_sources.mjs';
import { CannotAnswer } from '../../tools/flow-checks/_verdict.mjs';
import {
  guideParts, userguideParts, restSurface, toolSurface, routesWithSource, readAllowFile, allowProblem, printsName, pagesNamingRoutes, pagesNamingRoute,
} from '../../tools/flow-checks/_docs-surface.mjs';
import { decide as decideParameters } from '../../tools/flow-checks/check-i-docs-parameters-listed.mjs';
import { decide as decideResponse } from '../../tools/flow-checks/check-i-docs-response-fields-listed.mjs';
import {
  decide as decideUserguide, clientWords, spokenForms, pageNames, sectionText, readSectionMap,
} from '../../tools/flow-checks/check-i-docs-userguide-half-present.mjs';
import { decide as decidePages, linksOf, addedBullets, toolNamesOf } from '../../tools/flow-checks/check-i-docs-pages-and-nav-complete.mjs';
import { CAPABILITIES } from './_capability-map.mjs';
import { readWholeChangelog } from '../../scripts/_changelog-files.mjs';

const today = new Date().toISOString().slice(0, 10);
const probe = (name) => join(REPO_ROOT, 'tools', 'flow-checks', `${name}.mjs`);
const run = (name) => {
  const r = spawnSync(process.execPath, [probe(name)], { encoding: 'utf8', env: testChildEnv({}, process.env), timeout: 300_000 });
  const lines = (r.stdout ?? '').trim().split('\n');
  return { code: r.status, last: lines[lines.length - 1] };
};
const allowOf = (check) => readAllowFile(new URL(`../../tools/flow-checks/${check}.mjs`, import.meta.url).href, check);

/** The pages with `word` taken out of every one: a real documented parameter, no longer written down. */
const withoutWord = (parts, word) => parts.map(p => ({ ...p, text: p.text.replace(new RegExp(`(?<![A-Za-z0-9_$])${word}(?![A-Za-z0-9_$])`, 'g'), 'REMOVED') }));

const guide = guideParts();
const userguide = userguideParts();
const rest = await restSurface();
const tools = await toolSurface();
const routes = routesWithSource();

describe('the shared surface reader', () => {
  it('reads the surface from the code: routes with their accepted keys, and tools with their input properties', () => {
    assert.ok(rest.some(r => r.method === 'POST' && r.route === '/api/brain/spaces/:spaceId/facts' && r.keys?.includes('fact')), 'the facts route and its `fact` key');
    assert.ok(tools.find(t => t.name === 'save_fact')?.keys.includes('fact'), 'the save_fact tool and its `fact` property');
    assert.ok(tools.filter(t => t.keys.length).length >= tools.length * 0.6, 'most tools carry input properties');
  });

  it('names a route the way the guide writes it: whole, in a table row, and shortened', () => {
    const named = pagesNamingRoutes([
      { file: 'a.md', text: 'POST /api/brain/spaces/:id/facts' },
      { file: 'b.md', text: '| `POST` | `/api/contradictions/:id/dismiss` | x |' },
      { file: 'c.md', text: 'Available on `POST …/chrono`.' },
    ]);
    assert.deepEqual([...pagesNamingRoute(named, 'POST', '/api/brain/spaces/:spaceId/facts')], ['a.md']);
    assert.deepEqual([...pagesNamingRoute(named, 'POST', '/api/contradictions/:id/dismiss')], ['b.md']);
    assert.deepEqual([...pagesNamingRoute(named, 'POST', '/api/brain/spaces/:spaceId/chrono')], ['c.md']);
    assert.deepEqual([...pagesNamingRoute(named, 'GET', '/api/brain/spaces/:spaceId/chrono')], []);
  });

  it('prints a name only as a word of its own', () => {
    assert.equal(printsName('send `ttlDays` here', 'ttlDays'), true);
    assert.equal(printsName('send ttlDaysMax here', 'ttlDays'), false);
    assert.equal(printsName('send TTLDAYS here', 'ttlDays'), false);
  });

  it('refuses an allow entry without a reason, or past its review date, or without a date', () => {
    assert.equal(allowProblem([{ key: 'a', reason: 'r', reviewBy: '2999-01-01' }], today), null);
    assert.match(allowProblem([{ key: 'a', reviewBy: '2999-01-01' }], today), /needs its key, a reason and a reviewBy/);
    assert.match(allowProblem([{ key: 'a', reason: 'r' }], today), /needs its key, a reason and a reviewBy/);
    assert.match(allowProblem([{ key: 'a', reason: 'r', reviewBy: '2000-01-01' }], today), /past its reviewBy/);
  });
});

describe('check-i-docs-parameters-listed', () => {
  const allow = allowOf('check-i-docs-parameters-listed');
  const input = { rest, tools, parts: guide, allow, today };

  it('holds on the repository', () => {
    const r = run('check-i-docs-parameters-listed');
    assert.equal(r.code, 0, r.last);
    assert.match(r.last, /^holds: /);
  });

  it('fails when a route parameter is taken off every page that names its route', () => {
    // A key only this surface takes, read from the code: the REST body of the member add, and the tools that share its act.
    const key = 'skipTlsVerify';
    assert.ok(rest.some(r => (r.keys ?? []).includes(key)), 'the key is one the code accepts');
    const v = decideParameters({ ...input, parts: withoutWord(guide, key) });
    assert.equal(v.holds, false);
    assert.match(v.reason, /skipTlsVerify/);
    assert.match(v.reason, /POST \/api\/networks\/:id\/members/);
  });

  it('fails when a tool parameter is taken off every page that names the tool', () => {
    const v = decideParameters({ ...input, parts: withoutWord(guide, 'inviteCode') });
    assert.equal(v.holds, false);
    assert.match(v.reason, /tool network_join_remote lacks inviteCode/);
  });

  it('fails when a route with parameters is named on no page', () => {
    const named = pagesNamingRoutes(guide);
    const row = rest.find(r => !r.unresolved && (r.keys ?? []).length && pagesNamingRoute(named, r.method, r.route).size);
    assert.ok(row, 'a real route with parameters that a page names');
    // The page that named it is gone: the real route row against a page of other text.
    const v = decideParameters({ ...input, rest: [row], parts: [{ file: 'docs/integration-guide/99-other.md', text: 'nothing about it\n' }] });
    assert.equal(v.holds, false);
    assert.match(v.reason, /is printed on no page/);
  });

  it('holds again when the gap is an allowed exception, and says it used one', () => {
    const v = decideParameters({
      ...input,
      rest: rest.filter(r => r.method === 'POST' && r.route === '/api/networks/:id/members'),
      tools: tools.filter(t => t.name === 'save_fact'),
      parts: withoutWord(guide, 'skipTlsVerify'),
      allow: [{ key: 'POST /api/networks/:id/members skipTlsVerify', reason: 'planted', reviewBy: '2999-01-01' }],
    });
    assert.equal(v.holds, true, v.reason);
    assert.match(v.reason, /1 of 1 exception\(s\) used/);
  });

  it('fails an allow entry past its review date, and answers "cannot answer" over a surface it could not read', () => {
    assert.equal(decideParameters({ ...input, allow: [{ key: 'x', reason: 'r', reviewBy: '2000-01-01' }] }).holds, false);
    assert.throws(() => decideParameters({ ...input, rest: [], tools: [] }), CannotAnswer);
  });
});

describe('check-i-docs-response-fields-listed', () => {
  const allow = allowOf('check-i-docs-response-fields-listed');
  const input = { routes, parts: guide, allow, today };

  it('holds on the repository', () => {
    const r = run('check-i-docs-response-fields-listed');
    assert.equal(r.code, 0, r.last);
    assert.match(r.last, /^holds: /);
  });

  it('fails when a real documented answer field is taken off the pages that held it', () => {
    const v = decideResponse({ ...input, parts: withoutWord(guide, 'nliConfigured') });
    assert.equal(v.holds, false);
    assert.match(v.reason, /GET \/api\/contradictions answers nliConfigured/);
  });

  it('fails when a real route line gains a field nobody documented', () => {
    const planted = routes.map(r => (r.method === 'GET' && r.path === '/api/spaces' && r.source.includes('res.json({ spaces,')
      ? { ...r, source: r.source.replace('res.json({ spaces,', 'res.json({ plantedField: 1, spaces,') }
      : r));
    assert.notDeepEqual(planted.map(r => r.source), routes.map(r => r.source), 'the real line was found and changed');
    const v = decideResponse({ ...input, routes: planted });
    assert.equal(v.holds, false);
    assert.match(v.reason, /GET \/api\/spaces answers plantedField/);
  });

  it('does not read a 4xx body as a success answer, and names an answer built elsewhere', () => {
    const v = decideResponse({
      ...input,
      routes: [
        { method: 'GET', path: '/api/spaces', source: "res.status(400).json({ error: 'x', plantedField: 1 }); res.json(result);" },
      ],
    });
    assert.equal(v.holds, true, v.reason);
    assert.match(v.reason, /1 route\(s\) with an answer built elsewhere/);
  });

  it('fails a literal answer on a route no page names, and an allow entry for it holds', () => {
    const lone = [{ method: 'GET', path: '/api/zz-planted', source: 'res.json({ a: 1 });' }];
    const bad = decideResponse({ ...input, routes: lone });
    assert.equal(bad.holds, false);
    assert.match(bad.reason, /GET \/api\/zz-planted is printed on no page/);
    const ok = decideResponse({ ...input, routes: lone, allow: [{ key: 'GET /api/zz-planted a', reason: 'planted', reviewBy: '2999-01-01' }] });
    assert.equal(ok.holds, true, ok.reason);
  });
});

describe('check-i-docs-userguide-half-present', () => {
  const allow = allowOf('check-i-docs-userguide-half-present');
  const client = clientWords(readTrackedSources(['client/src'], { ext: ['.ts', '.html'], specs: false, floor: 100 }));
  const sections = readSectionMap();
  const input = { rest, tools, parts: userguide, client, allow, today, sections };

  /** A parameter both doors take, the client sends, and the guide names inside its capability's own section today: `{ key, section }`. */
  const documentedParameter = () => {
    const routeBy = new Map(rest.filter(r => !r.unresolved).map(r => [`${r.method} ${r.route}`, r]));
    for (const [section, tool, spec] of CAPABILITIES) {
      const t = tools.find(x => x.name === tool);
      const r = routeBy.get(spec);
      if (!t || !r || !sections[section]) continue;
      const accepted = new Set([...(r.keys ?? []), ...(r.queryKeys ?? [])]);
      const { text } = sectionText(userguide, sections[section]);
      const key = t.keys.find(k => k !== 'space' && accepted.has(k) && client.has(k) && printsName(text, k));
      if (key) return { key, section };
    }
    return null;
  };

  it('holds on the repository', () => {
    const r = run('check-i-docs-userguide-half-present');
    assert.equal(r.code, 0, r.last);
    assert.match(r.last, /^holds: /);
  });

  it('says a parameter in words as the guide would, from its name', () => {
    assert.deepEqual(spokenForms('votingDeadlineHours'), ['voting deadline hours', 'voting deadline']);
    assert.deepEqual(spokenForms('syncSchedule'), ['sync schedule']);
    assert.deepEqual(spokenForms('merkle'), []);
    assert.equal(pageNames('the **Voting deadline** field', 'votingDeadlineHours'), true);
    assert.equal(pageNames('the Sync-Schedule box', 'syncSchedule'), true);
    assert.equal(pageNames('nothing about it', 'syncSchedule'), false);
  });

  it('fails when a parameter the page names is taken off the page of its surface', () => {
    const planted = documentedParameter();
    assert.ok(planted, 'a parameter the guide names in its own section was found in the code');
    const v = decideUserguide({ ...input, parts: withoutWord(userguide, planted.key) });
    assert.equal(v.holds, false);
    assert.ok(v.reason.includes(`${planted.key} (`), v.reason);
  });

  // Q-1064: splitting the settings and brain guides (F-47) showed four parameters counted as documented because their word stood in
  // another section of the same big page. The planted mention is the parameter's real name, moved out of its section into a new
  // top-level section of the same file, which ends every section the map can name.
  it('fails when a parameter is named on its surface page only outside its capability\'s own section', () => {
    const planted = documentedParameter();
    assert.ok(planted, 'a parameter the guide names in its own section was found in the code');
    // Only the planted capability is decided, so the verdict names the key for the planted section and no other capability's.
    const capabilities = CAPABILITIES.filter(([s]) => s === planted.section);
    const named = `${planted.key} (`;
    const file = sections[planted.section][0].file;
    const moved = withoutWord(userguide, planted.key)
      .map(p => (p.file === file ? { ...p, text: `${p.text}\n\n# Planted elsewhere\n\nThe ${planted.key} field.\n` } : p));
    const v = decideUserguide({ ...input, parts: moved, capabilities });
    assert.equal(v.holds, false);
    assert.ok(v.reason.includes(named) && v.reason.includes(planted.section), v.reason);
    // The same sentence inside the section does document it: the key is no longer named, whatever else the section lacks.
    const { heading } = sections[planted.section][0];
    const inside = withoutWord(userguide, planted.key)
      .map(p => (p.file === file ? { ...p, text: p.text.replace(heading, `${heading}\n\nThe ${planted.key} field.\n`) } : p));
    const w = decideUserguide({ ...input, parts: inside, capabilities });
    assert.ok(!w.reason.includes(named), w.reason);
  });

  it('reads a section with its subsections, past a fenced # line, and up to the next heading of its level', () => {
    const parts = [{ file: 'docs/userguide/x.md', text: '# X\r\n\r\n## A\r\nalpha\r\n### A1\r\nbeta\r\n```sh\r\n# not a heading\r\ngamma\r\n```\r\n## B\r\ndelta\r\n' }];
    const { text, missing } = sectionText(parts, [{ file: 'docs/userguide/x.md', heading: '## A' }]);
    assert.deepEqual(missing, []);
    assert.ok(['alpha', 'beta', 'gamma'].every(w => text.includes(w)), text);
    assert.ok(!text.includes('delta'), text);
    assert.match(sectionText(parts, [{ file: 'docs/userguide/x.md', heading: '## C' }]).missing[0], /docs\/userguide\/x\.md has no heading "## C"/);
    assert.match(sectionText(parts, [{ file: 'docs/userguide/none.md', heading: '# X' }]).missing[0], /docs\/userguide\/none\.md is not a user-guide page/);
    const twice = [{ file: 'docs/userguide/x.md', text: '## A\none\n## A\ntwo\n' }];
    assert.match(sectionText(twice, [{ file: 'docs/userguide/x.md', heading: '## A' }]).missing[0], /"## A" stands 2 times/);
    // A copy of the heading inside a fenced example is not a second heading, and "```sh" inside an open fence does not close it.
    const fenced = [{ file: 'docs/userguide/x.md', text: '## A\none\n```\n## A\n```sh\n## B\n```\ntwo\n## B\nthree\n' }];
    const f = sectionText(fenced, [{ file: 'docs/userguide/x.md', heading: '## A' }]);
    assert.deepEqual(f.missing, []);
    assert.ok(f.text.includes('two') && !f.text.includes('three'), f.text);
  });

  it('fails when an exception is taken away, when the section map has no row for a capability, and when a row\'s heading is gone', () => {
    const first = decideUserguide({ ...input, allow: allow.slice(1) });
    assert.equal(first.holds, false);
    assert.ok(first.reason.includes(`${allow[0].key} (`), first.reason);
    // Every capability section of the capability map, whether or not its route can be read, is held to its row.
    for (const dropped of new Set(CAPABILITIES.map(([s]) => s))) {
      const fewer = Object.fromEntries(Object.entries(sections).filter(([name]) => name !== dropped));
      const v = decideUserguide({ ...input, sections: fewer });
      assert.equal(v.holds, false, dropped);
      assert.ok(v.reason.includes(`the section map has no row for ${dropped}`), v.reason);
    }
    const withRow = Object.keys(sections).find(s => sections[s].length);
    const renamed = { ...sections, [withRow]: [{ ...sections[withRow][0], heading: '### A heading no page has' }] };
    const u = decideUserguide({ ...input, sections: renamed });
    assert.equal(u.holds, false);
    assert.ok(u.reason.includes('has no heading "### A heading no page has"'), u.reason);
    const stray = decideUserguide({ ...input, sections: { ...sections, 'Brain — facs': sections[withRow] } });
    assert.equal(stray.holds, false);
    assert.ok(stray.reason.includes('a row for Brain — facs, which no capability names'), stray.reason);
  });

  it('reports every parameter the client sends for a capability the map gives no operator section', () => {
    const planted = documentedParameter();
    assert.ok(planted, 'a parameter the guide names in its own section was found in the code');
    const capabilities = CAPABILITIES.filter(([s]) => s === planted.section);
    const v = decideUserguide({ ...input, sections: { ...sections, [planted.section]: [] }, capabilities });
    assert.equal(v.holds, false);
    assert.ok(v.reason.includes(`${planted.key} (`), v.reason);
  });

  // The section map and the allow list are read by one reader, so a map that is gone or not JSON is "cannot answer", never a raw ENOENT or SyntaxError.
  it('answers "cannot answer" when the section map is missing or is not JSON, as the allow list does', () => {
    const dir = mkdtempSync(join(tmpdir(), 'b434-map-'));
    try {
      const probeUrl = pathToFileURL(join(dir, 'check-i-docs-userguide-half-present.mjs')).href;
      assert.throws(() => readSectionMap(probeUrl), CannotAnswer, 'a missing map');
      writeFileSync(join(dir, 'check-i-docs-userguide-half-present.sections.json'), '{ "Brain — facts": [ ');
      assert.throws(() => readSectionMap(probeUrl), CannotAnswer, 'an invalid map');
      writeFileSync(join(dir, 'check-i-docs-userguide-half-present.allow.json'), 'not json');
      assert.throws(() => readAllowFile(probeUrl, 'check-i-docs-userguide-half-present'), CannotAnswer, 'an invalid allow list');
      writeFileSync(join(dir, 'check-i-docs-userguide-half-present.sections.json'), '{ "Files": [] }');
      assert.deepEqual(readSectionMap(probeUrl), { Files: [] });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('reports a map row that is not { file, heading } as a map fault, never throws on it', () => {
    for (const row of [null, 'docs/userguide/02-brain.md', { file: 'docs/userguide/02-brain.md' }, { heading: '### Facts' }, { file: 7, heading: '### Facts' }]) {
      assert.match(sectionText(userguide, [row]).missing[0], /is not a \{ file, heading \} row/, JSON.stringify(row));
      const v = decideUserguide({ ...input, sections: { ...sections, 'Brain — facts': [row] } });
      assert.equal(v.holds, false, JSON.stringify(row));
      assert.ok(v.reason.includes("the section map's row for Brain — facts: "), v.reason);
    }
  });

  it('answers "cannot answer" over a surface it could not read, and fails an entry past its date', () => {
    assert.equal(decideUserguide({ ...input, allow: [{ key: 'x', reason: 'r', reviewBy: '2000-01-01' }] }).holds, false);
    assert.throws(() => decideUserguide({ ...input, rest: [], tools: [] }), CannotAnswer);
  });
});

describe('check-i-docs-pages-and-nav-complete', () => {
  const allow = allowOf('check-i-docs-pages-and-nav-complete');
  const docs = readTrackedSources(['docs'], { ext: ['.md'], floor: 30 });
  const readme = readTrackedSources(['README.md'], { ext: ['.md'], floor: 1 });
  const changelog = readWholeChangelog();
  const toolNames = toolNamesOf(readTrackedSources(['server/src/mcp/tools'], { ext: ['.ts'], floor: 20, specs: false }));
  const input = { docs, readme, changelog, toolNames, allow, today };

  it('holds on the repository', () => {
    const r = run('check-i-docs-pages-and-nav-complete');
    assert.equal(r.code, 0, r.last);
    assert.match(r.last, /^holds: /);
  });

  it('reads links and the changelog from their text', () => {
    assert.deepEqual(linksOf('docs/integration-guide/04-x.md', 'see [a](04a-y.md#frag) and [b](../userguide.md) and [c](https://e.com/x.md)').map(l => l.to),
      ['docs/integration-guide/04a-y.md', 'docs/userguide.md']);
    assert.ok(addedBullets(changelog).length >= 1, 'the newest section has Added bullets');
    assert.ok(toolNames.has('save_fact'), 'the tool files define save_fact');
  });

  it('fails on a page no navigation links: a real part copied under a new name', () => {
    const real = docs.find(d => d.file === 'docs/integration-guide/05-files-api.md');
    const v = decidePages({ ...input, docs: [...docs, { ...real, file: 'docs/integration-guide/99-planted.md' }] });
    assert.equal(v.holds, false);
    assert.match(v.reason, /docs\/integration-guide\/99-planted\.md is in no navigation/);
  });

  it('fails on an index link whose file does not exist: a real link retargeted', () => {
    const index = docs.find(d => d.file === 'docs/integration-guide.md');
    const target = 'integration-guide/01-getting-ythril.md';
    assert.ok(index.text.includes(target), 'the real index links the part');
    const v = decidePages({ ...input, docs: docs.map(d => (d === index ? { ...d, text: d.text.replace(target, 'integration-guide/01-getting-ythril-gone.md') } : d)) });
    assert.equal(v.holds, false);
    assert.match(v.reason, /links docs\/integration-guide\/01-getting-ythril-gone\.md, which git does not track/);
    assert.match(v.reason, /docs\/integration-guide\/01-getting-ythril\.md is in no navigation/);
  });

  it('reads the first section that has an Added bullet, so it has one to read right after a release', () => {
    const released = ['## [Unreleased]', '', '## [2.0.0] — 2026-01-02', '', '### Fixed', '', '- b', '', '## [1.0.0] — 2026-01-01', '', '### Added', '',
      '- **Sync:** a.', '', '### Fixed', '', '- c'];
    for (const eol of ['\n', '\r\n']) assert.deepEqual(addedBullets(released.join(eol)), ['- **Sync:** a.']);
  });

  /** A real Added bullet that `pick` accepts and the changelog it stands in; a release without one is stood in for by `small`. */
  const addedBulletOr = (pick, small) => {
    const real = addedBullets(changelog).find(pick);
    return real ? { bullet: real, text: changelog } : { bullet: small, text: ['## [9.9.9] — 2026-01-01', '', '### Added', '', small, ''].join('\n') };
  };

  it('fails on a route the changelog adds that no page prints: a real changelog route renamed', () => {
    const { bullet, text } = addedBulletOr(b => /\b(GET|POST|PUT|PATCH|DELETE)\s+\/api\/[a-z]/.test(b), '- **Sync:** `GET /api/spaces` lists them.');
    const planted = text.replace(bullet, bullet.replace(/(\b(?:GET|POST|PUT|PATCH|DELETE)\s+\/api\/)([a-z])/, '$1zz-$2'));
    const v = decidePages({ ...input, changelog: planted });
    assert.equal(v.holds, false);
    assert.match(v.reason, /the changelog adds (GET|POST|PUT|PATCH|DELETE) \/api\/zz-/);
  });

  it('fails on a tool the changelog adds that no page names, and an allow entry for it holds', () => {
    const { bullet: toolBullet, text } = addedBulletOr(b => [...b.matchAll(/`([a-z][a-z0-9_]+)`/g)].some(m => toolNames.has(m[1])),
      '- **Brain:** `save_fact` saves one.');
    const tool = [...toolBullet.matchAll(/`([a-z][a-z0-9_]+)`/g)].map(m => m[1]).find(n => toolNames.has(n));
    const planted = docs.map(d => ({ ...d, text: d.text.replace(new RegExp(`(?<![A-Za-z0-9_])${tool}(?![A-Za-z0-9_])`, 'g'), 'REMOVED') }));
    const bad = decidePages({ ...input, docs: planted, changelog: text });
    assert.equal(bad.holds, false);
    assert.ok(bad.reason.includes(`the changelog adds the tool ${tool}`), bad.reason);
    const ok = decidePages({ ...input, docs: planted, changelog: text, allow: [{ key: `changelog ${tool}`, reason: 'planted', reviewBy: '2999-01-01' }] });
    assert.ok(!ok.reason.includes(`the changelog adds the tool ${tool}`), ok.reason);
  });

  it('fails an allow entry past its review date', () => {
    assert.equal(decidePages({ ...input, allow: [{ key: 'orphan x', reason: 'r', reviewBy: '2000-01-01' }] }).holds, false);
  });
});

describe('the probes are written down', () => {
  it('each probe has an allow file and a header that names its rule, its exceptions file and the failure that bought it', () => {
    for (const c of ['parameters-listed', 'response-fields-listed', 'userguide-half-present', 'pages-and-nav-complete']) {
      const src = readFileSync(probe(`check-i-docs-${c}`), 'utf8');
      assert.match(src, /Rule \(the flow node's stated assertion\)/, c);
      assert.match(src, /\.allow\.json/, c);
      assert.match(src, /The failure that bought it/, c);
      assert.ok(Array.isArray(allowOf(`check-i-docs-${c}`)), c);
    }
  });
});
