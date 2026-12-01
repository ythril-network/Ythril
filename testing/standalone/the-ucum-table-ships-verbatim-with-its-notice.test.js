/**
 * The official UCUM table ships byte for byte, with the notice its licence asks for beside it, in the schema package and in the server
 * image, and no tracked file holds a copy of its unit list (Q-990, owner's decision D-93).
 *
 * ## The defect this prevents
 *
 * The owner chose to ship `ucum-essence.xml` under the UCUM Copyright Notice and License Version 1.1, which forbids modifying the file
 * (section 3(a)(iv)) and deriving works from it (section 3(a)(v)), and asks for a copyright notice, a notice referring to the licence,
 * one referring to its disclaimer, and the licence's URL with every copy (section 3(b)). The file itself holds no notice. An edited
 * file, a table generated into code, a package or image without the notice, or an image without the file (it cannot convert at all)
 * each breaks that. The npm NOTICE gates cannot see the file (it is not an npm package), so this test is the gate for it.
 *
 * ## What is held
 *
 * - The file's sha256 is the official one, the one the package pins, and both files are tracked by git (a `*.txt` ignore rule would
 *   otherwise leave the notice out of every clone).
 * - `schema/package.json` `files` holds `ucum`; the runtime stage of `Dockerfile` copies `schema/ucum`.
 * - `schema/ucum/UCUM-NOTICE.txt`, `schema/NOTICE`, the root `NOTICE` and `docs/dependencies.md` each name the file, the licence URL
 *   and the disclaimer; the notice beside the file carries the licence's copyright notice and says the file is not under Apache-2.0.
 * - Every licence `schema/NOTICE` names is a permissive one (or the CC0 data dedication), except exactly one named entry: the UCUM
 *   table, under the UCUM licence; `docs/dependencies.md` states that exception with the owner's decision, the licence's conditions
 *   and the pinned hash.
 * - No tracked file other than the XML (and this test, which names the probe) holds `[lb_av]`, `[mi_i]` and `[degRe]` together: a
 *   generated copy of the unit list would.
 *
 * Run: node --test testing/standalone/the-ucum-table-ships-verbatim-with-its-notice.test.js
 * (requires a prior `npm --prefix schema run build`)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as schema from '../../schema/dist/index.js';

/** The sha256 of the official ucum-essence.xml, version 2.2 of 2024-06-17, as downloaded from ucum.org. */
const OFFICIAL_SHA256 = 'dfccea1b5dc284245ebae97edd1dc03c45864da4e87df55bc9851797b4fd0b61';
const LICENCE_URL = 'https://ucum.org/license';
const THIS_FILE = `testing/standalone/${basename(fileURLToPath(import.meta.url))}`;
const NOTICES = ['schema/ucum/UCUM-NOTICE.txt', 'schema/NOTICE', 'NOTICE', 'docs/dependencies.md'];
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });

describe('the ucum table ships verbatim with its notice', () => {
  it('the file is the official one, the one the package pins, and git tracks it and its notice', () => {
    const hash = createHash('sha256').update(readFileSync('schema/ucum/ucum-essence.xml')).digest('hex');
    assert.equal(hash, OFFICIAL_SHA256);
    assert.equal(schema.UCUM_TABLE_SOURCE?.sha256, hash, 'the package pins another hash, or none');
    const tracked = git('ls-files', 'schema/ucum').split('\n').filter(Boolean).sort();
    assert.deepEqual(tracked, ['schema/ucum/UCUM-NOTICE.txt', 'schema/ucum/ucum-essence.xml']);
  });

  it('the main entry loads the shipped file as its default table', () => {
    assert.equal(typeof schema.defaultUcumTable, 'function', 'the package exports no defaultUcumTable');
    assert.equal(schema.defaultUcumTable().version, `${schema.UCUM_TABLE_SOURCE.version}/${schema.UCUM_TABLE_SOURCE.revisionDate}`);
  });

  it('the package ships the folder, and the image copies it in its runtime stage', () => {
    const pkg = JSON.parse(readFileSync('schema/package.json', 'utf8'));
    assert.ok(pkg.files.includes('ucum'), `schema/package.json files: ${pkg.files.join(', ')}`);
    const dockerfile = readFileSync('Dockerfile', 'utf8');
    const stages = [...dockerfile.matchAll(/^FROM\s/gm)];
    assert.ok(stages.length >= 2, 'the Dockerfile has no runtime stage after its builder');
    const runtime = dockerfile.slice(stages.at(-1).index);
    assert.match(runtime, /^COPY\s+schema\/ucum\s+\.\/schema\/ucum\/?\s*$/m, 'the runtime stage does not copy schema/ucum');
  });

  it('the client ships the file and its notice verbatim as assets, its image stage holds them, and the About page names them (Q-1004)', () => {
    const angular = JSON.parse(readFileSync('client/angular.json', 'utf8'));
    const assets = Object.values(angular.projects)[0].architect.build.options.assets;
    const entry = assets.find(a => typeof a === 'object' && a.input === '../schema/ucum');
    assert.ok(entry, 'client/angular.json copies nothing from ../schema/ucum');
    assert.equal(entry.output, 'assets/ucum');
    assert.equal(entry.glob, '{ucum-essence.xml,UCUM-NOTICE.txt}', 'the assets entry does not copy exactly the file and its notice');
    const dockerfile = readFileSync('Dockerfile', 'utf8');
    const stages = [...dockerfile.matchAll(/^FROM\s/gm)];
    const client = dockerfile.slice(stages[0].index, stages[1]?.index);
    assert.match(client, /^COPY\s+schema\/(?:ucum\/?)?\s+\.\/schema\/(?:ucum\/?)?\s*$/m, 'the client stage does not copy schema/ucum');
    const about = readFileSync('client/src/app/pages/settings/about.component.ts', 'utf8');
    for (const want of ['ucum-essence.xml', LICENCE_URL, 'assets/ucum/UCUM-NOTICE.txt']) assert.ok(about.includes(want), `the About page does not name ${want}`);
  });

  it('each notice names the file, the licence URL and the disclaimer', () => {
    for (const path of NOTICES) {
      // Read with its line breaks folded, so a notice wrapped at any column reads the same.
      const text = readFileSync(path, 'utf8').replace(/\s+/g, ' ');
      assert.ok(text.includes('ucum-essence.xml'), `${path} does not name ucum-essence.xml`);
      assert.ok(text.includes(LICENCE_URL), `${path} does not give ${LICENCE_URL}`);
      assert.match(text, /"?AS IS"? BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND/, `${path} does not refer to the disclaimer`);
      assert.match(text, /UCUM Copyright Notice and License,? Version 1\.1/, `${path} does not name the licence`);
    }
    const notice = readFileSync('schema/ucum/UCUM-NOTICE.txt', 'utf8').replace(/\s+/g, ' ');
    assert.match(notice, /is copyright \(c\) 1999-2024, Regenstrief Institute, Inc\. All rights reserved\./);
    assert.match(notice, /not under the Apache License/i);
    assert.match(notice, /unmodified/);
  });

  it('schema/NOTICE names permissive licences only, but for the one named UCUM entry, and the docs state the exception', () => {
    const notice = readFileSync('schema/NOTICE', 'utf8');
    // A Windows checkout writes CRLF: a heading and a licence are read without the line's end.
    const sections = notice.split(/^### /m).slice(1)
      .map(s => ({ heading: s.split(/\r?\n/)[0], licences: [...s.matchAll(/^License: ([^\r\n]+)/gm)].map(m => m[1]) }));
    const permissive = /^(MIT|Apache License 2\.0|Apache License 2\.0 AND BSD-3-Clause|BSD-3-Clause|ISC|CC0 1\.0\b.*)$/;
    assert.ok(sections.filter(s => s.licences.length).length >= 5, 'read too few licence entries from schema/NOTICE');
    const others = sections.filter(s => s.licences.some(l => !permissive.test(l)));
    assert.deepEqual(others.map(s => s.heading), ['UCUM unit table (data)'], 'the non-permissive entries of schema/NOTICE');
    assert.match(others[0].licences.join('\n'), /^UCUM Copyright Notice and License Version 1\.1/);
    const docs = readFileSync('docs/dependencies.md', 'utf8');
    const at = docs.indexOf('## Vendored data: the UCUM unit table');
    assert.ok(at >= 0, 'docs/dependencies.md has no section for the UCUM unit table');
    const section = docs.slice(at, docs.indexOf('\n---', at));
    for (const want of ['D-93', OFFICIAL_SHA256, 'exception', /modif/i, /derivative/i, /different standard/i, /revocable/i, /indemnif/i, /terminat/i]) {
      assert.ok(typeof want === 'string' ? section.includes(want) : want.test(section), `the section does not state ${want}`);
    }
  });

  it('no tracked file other than the XML holds a copy of the unit list', () => {
    // git grep exits 1 when nothing matches: that is an empty set, not a failure.
    const holding = (needle) => {
      try { return new Set(git('grep', '-l', '-F', needle).split('\n').filter(Boolean)); } catch (e) { if (e.status === 1) return new Set(); throw e; }
    };
    const probe = ['[lb_av]', '[mi_i]', '[degRe]'].map(holding);
    assert.ok(probe[2].has('schema/ucum/ucum-essence.xml'), 'git grep did not find the XML: the probe reads nothing');
    const copies = [...probe[0]].filter(f => probe[1].has(f) && probe[2].has(f) && f !== 'schema/ucum/ucum-essence.xml' && f !== THIS_FILE);
    assert.deepEqual(copies, []);
  });
});
