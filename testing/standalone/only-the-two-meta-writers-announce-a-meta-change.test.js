/**
 * Only the two writers that hold a space's meta before and after a write announce the change (Q-1002, design-rev Q1, amendment A6):
 * `updateSpace` (`spaces/spaces.ts`), the one writer of `space.meta`, and the config reload (`app.ts`), which stores a meta read from the
 * file. The follower that starts a unit-stamp run (`spaces/unit-stamp-start.ts`) listens there, so a changed usual unit converts on every
 * door that changes it: a solo PUT, a layer pull, a refused round, leaving a network, a hand edit of the file.
 *
 * ## What it prevents
 *
 * - **A third announcer with a wrong before.** An announcement carries the meta before the write; a module that announced from a meta it
 *   read at another moment would hand the follower a pair that is not the write's, and the follower would stamp the wrong unit, or none.
 * - **A writer of `space.meta` that announces nothing.** Every assignment of `space.meta` (or `s.meta`) outside the two announcers is named
 *   here with why it changes no usual unit; `rdf-store.ts` sets the rdf setting alone (A6).
 * - **The follower never registered.** `api/spaces.ts`, which the server always loads, registers it beside the conversion run.
 *
 * Seen red on b8f864e95: `meta-change-listeners.ts` does not exist, nothing announces a meta change.
 *
 * Run: node --test testing/standalone/only-the-two-meta-writers-announce-a-meta-change.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const ANNOUNCE = 'announceSpaceMetaChanged';
const LISTENERS = 'server/src/spaces/meta-change-listeners.ts';
const ANNOUNCERS = ['server/src/app.ts', 'server/src/spaces/spaces.ts'];
/** Assignments of a space's meta outside the announcers, each with why it changes no usual unit. */
const META_WRITES_EXEMPT = {
  'server/src/config/loader.ts': 'the load moves a removed `description` into `purpose` before anything runs; no type schema, so no usual unit, moves',
  'server/src/spaces/rdf-store.ts': 'sets the rdf setting of the meta alone (amendment A6); no type schema, so no usual unit, moves',
};

const sources = () => execFileSync('git', ['ls-files', 'server/src'], { encoding: 'utf8' }).split('\n').filter(f => f.endsWith('.ts'));
/** The source with comments taken out, line breaks kept, so a gate never reads its own explanation (pitfall-gate-reads-its-own-comment). */
const code = (file) => readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
const callsAnnounce = (src) => new RegExp(`\\b${ANNOUNCE}\\s*\\(`).test(src);
/** Assigns a space's meta: `space.meta =` or `s.meta =` (not `==`), the shapes the writers use. */
const writesMeta = (src) => /\b(?:space|s|sp|target)\.meta\s*=(?!=)/.test(src);

describe('only the two meta writers announce a meta change', () => {
  it('the listeners module exists and exports the two calls', () => {
    assert.ok(existsSync(LISTENERS), `${LISTENERS} does not exist: no follower can learn of a changed usual unit`);
    const src = code(LISTENERS);
    assert.match(src, /export function onSpaceMetaChanged\s*\(/);
    assert.match(src, new RegExp(`export function ${ANNOUNCE}\\s*\\(`));
  });

  it('exactly the two writers call the announcement', () => {
    const callers = sources().filter(f => f !== LISTENERS && callsAnnounce(code(f))).sort();
    assert.deepEqual(callers, ANNOUNCERS);
  });

  it('every other writer of a space meta is named with why it moves no usual unit', () => {
    const writers = sources().filter(f => !ANNOUNCERS.includes(f) && writesMeta(code(f))).sort();
    assert.deepEqual(writers, Object.keys(META_WRITES_EXEMPT).sort(), 'a module assigns a space meta without announcing the change');
  });

  it('api/spaces.ts registers the unit-stamp follower', () => {
    assert.match(code('server/src/api/spaces.ts'), /\buseUnitStampStart\s*\(/, 'the follower that starts a unit-stamp run is never registered');
  });

  it('the gate sees a planted announcer and a planted writer', () => {
    assert.equal(callsAnnounce(`foo(); ${ANNOUNCE}(id, a, b);`), true);
    assert.equal(callsAnnounce(code(LISTENERS).replace(/export function \w+/g, '')), false);
    assert.equal(writesMeta('space.meta = next;'), true);
    assert.equal(writesMeta('if (space.meta === next) {}'), false);
  });
});
