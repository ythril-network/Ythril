/**
 * Bundle-275's switch-off refusal and its hold are gone from the code and the docs, and the docs say what replaces them (Q-1069, design
 * specs 9 and 10).
 *
 * ## What it prevents
 *
 * The refusal (`422 rdf_switch_off_refused`), the reason a held layer switch gave (`refusedBecause`), the detached probe a layer's ask waited
 * on (`askFixedEdges`) and the settle's own hold (`arrivingSwitchRefusal`) were never released. A copy left in a door, a client branch, a
 * docs page or the CHANGELOG would promise a refusal no door makes, or keep a hold a member's peers do not share. And the user-facing pages
 * must say what a switch does now: the two warnings and the dry run that lists what was written while RDF was off.
 *
 * Scanned with `git ls-files` (and the files not yet committed, so the spec sees the change it guards). `server/src/rdf/star/` is not read.
 *
 * Run: node --test testing/standalone/switching-rdf-off-is-a-warning-in-the-source-and-the-docs.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { trackedSources, REPO_ROOT, SERVER_CODE_ROOTS } from './_sources.mjs';
import { CHANGELOG_FILE, UNRELEASED_FILE, readWholeChangelog } from '../../scripts/_changelog-files.mjs';

const RETIRED = Object.freeze(['rdf_switch_off_refused', 'refusedBecause', 'askFixedEdges', 'arrivingSwitchRefusal']);
const EMBARGOED = 'server/src/rdf/star/';
const read = (file) => readFileSync(join(REPO_ROOT, file), 'utf8');

describe('switching RDF off is a warning, in the source and the docs', () => {
  it('no retired name of the refusal or the hold is left in server/src, schema/src, client/src, docs or the changelog', () => {
    const files = trackedSources([...SERVER_CODE_ROOTS, 'client/src', 'client/public/assets/i18n', 'docs', CHANGELOG_FILE, UNRELEASED_FILE],
      { ext: ['.ts', '.json', '.md', '.html'], floor: 500, untracked: true }).filter(f => !f.startsWith(EMBARGOED));
    const hits = [];
    for (const file of files) {
      const text = read(file);
      for (const name of RETIRED) if (text.includes(name)) hits.push(`${file}: ${name}`);
    }
    assert.deepEqual(hits, [], 'a retired name of the switch-off refusal or its hold is still there');
  });

  it('the changelog has no "Changes on upgrade" row for the switch, and 02b-upgrading names none', () => {
    const changelog = readWholeChangelog();
    const upgradeRows = changelog.split('\n').filter(l => l.startsWith('|') && /Switching RDF off|rdf\.enabled: false/.test(l));
    assert.deepEqual(upgradeRows, [], 'a "Changes on upgrade" row still names the RDF switch');
    assert.doesNotMatch(read('docs/integration-guide/02b-upgrading.md'), /Switching RDF off/, '02b-upgrading still describes the switch-off');
  });

  it('06i\'s "Switching RDF off" section names both warning codes and the dry run', () => {
    const page = read('docs/integration-guide/06i-type-relations.md');
    const at = page.indexOf('Switching RDF off');
    assert.ok(at >= 0, '06i has no "Switching RDF off" section');
    const next = page.indexOf('\n## ', at + 1);
    const section = page.slice(at, next < 0 ? undefined : next);
    for (const word of ['rdf_switched_off', 'rdf_switched_on', 'validate-schema', 'schema_validate']) {
      assert.ok(section.includes(word), `06i's "Switching RDF off" section does not name ${word}`);
    }
  });
});
