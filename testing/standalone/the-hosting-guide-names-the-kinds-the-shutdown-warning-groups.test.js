/**
 * The shutdown's account of what a close does to each kind of background work is one fact in four places, and a spec holds them together
 * (bundle-446 lens round, findings G3 and R4).
 *
 * ## What it prevents
 *
 * The kinds a restart does not pick up (`NOT_RESUMED_KINDS`) and the kinds the final webhook flush finishes (`FINAL_FLUSH_KINDS`) are named in
 * prose in the module docblock, in the shutdown's wait docblock and in the hosting guide's `SHUTDOWN_DRAIN_MS` row. Nothing tied the prose to the
 * constants: `webhook-emit` was named as lost in all three while the final flush resolves it, and the shutdown docblock named five of seven kinds.
 *
 * ## The rules
 *
 * 1. **The hosting guide names exactly the kinds of each group**, read from the constants: the kinds in the parentheses after "not resumed" are
 *    `NOT_RESUMED_KINDS`, the ones after "final webhook flush" are `FINAL_FLUSH_KINDS`, and no kind sits in both.
 * 2. **The constant's docblock lists exactly its kinds**, one bullet each.
 * 3. **The shutdown's wait docblock points at the two constants**, and where it spells a group's kinds out it spells all of them.
 * 4. **A kind in a group is a kind of background work**: a group cannot name a kind the list does not have.
 *
 * Run: node --test testing/standalone/the-hosting-guide-names-the-kinds-the-shutdown-warning-groups.test.js (after `npm run build:server`)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const GUIDE = readFileSync('docs/integration-guide/02-hosting.md', 'utf8');
const BACKGROUND = readFileSync('server/src/util/background-work.ts', 'utf8');
const SHUTDOWN = readFileSync('server/src/shutdown.ts', 'utf8');

/** The `SHUTDOWN_DRAIN_MS` row of the hosting guide. */
const ROW = GUIDE.split(/\r?\n/).find(l => l.startsWith('| `SHUTDOWN_DRAIN_MS`')) ?? '';
/** The backticked words of a parenthesis. */
const kindsIn = (text) => [...text.matchAll(/`([a-z][a-z-]*)`/g)].map(m => m[1]);
const same = (a, b) => JSON.stringify([...new Set(a)].sort()) === JSON.stringify([...new Set(b)].sort());
const sorted = (a) => [...a].sort().join(', ');
/** The docblock that ends right before `declaration`. */
const docblockOf = (source, declaration) => new RegExp(`/\\*\\*(?:(?!\\*/)[^])*\\*/\\s*${declaration}`).exec(source)?.[0] ?? '';

describe('the kinds the shutdown warning groups are one fact in the constants, the docblocks and the hosting guide', () => {
  let kinds;
  before(async () => { kinds = await import('../../server/dist/util/background-work.js'); });

  it('the module exports the group the final webhook flush finishes (G5), beside the kinds not resumed', () => {
    assert.ok(Array.isArray(kinds.FINAL_FLUSH_KINDS), 'util/background-work.ts exports no FINAL_FLUSH_KINDS: the kinds the final webhook flush finishes have no name');
    assert.ok(Array.isArray(kinds.NOT_RESUMED_KINDS));
  });

  it('a group names only kinds of background work, and no kind is in both (4)', () => {
    for (const kind of [...kinds.NOT_RESUMED_KINDS, ...(kinds.FINAL_FLUSH_KINDS ?? [])]) assert.ok(kinds.BACKGROUND_KINDS.includes(kind), `${kind} is in a group and is not a kind`);
    const both = kinds.NOT_RESUMED_KINDS.filter(k => (kinds.FINAL_FLUSH_KINDS ?? []).includes(k));
    assert.deepEqual(both, [], `kinds in both groups: ${both.join(', ')}`);
  });

  it('the hosting guide names exactly the kinds not resumed (G3)', () => {
    assert.ok(ROW !== '', 'the hosting guide has no SHUTDOWN_DRAIN_MS row');
    const named = /not resumed \(([^)]*)\)/.exec(ROW);
    assert.ok(named, 'the SHUTDOWN_DRAIN_MS row has no "not resumed (`kind`, ...)" list');
    assert.ok(same(kindsIn(named[1]), kinds.NOT_RESUMED_KINDS), `the guide names ${sorted(kindsIn(named[1]))}; the constant is ${sorted(kinds.NOT_RESUMED_KINDS)}`);
  });

  it('the hosting guide names exactly the kinds the final webhook flush finishes (G3, G5)', () => {
    const named = /final webhook flush \(([^)]*)\)/.exec(ROW);
    assert.ok(named, 'the SHUTDOWN_DRAIN_MS row has no "final webhook flush (`kind`, ...)" list');
    assert.ok(same(kindsIn(named[1]), kinds.FINAL_FLUSH_KINDS ?? []), `the guide names ${sorted(kindsIn(named[1]))}; the constant is ${sorted(kinds.FINAL_FLUSH_KINDS ?? [])}`);
    assert.match(ROW, /logs any (?:it|they) loses?/, 'the guide must say the final flush logs what it loses');
  });

  it('the NOT_RESUMED_KINDS docblock lists exactly its kinds, one bullet each (G3, R4)', () => {
    const doc = docblockOf(BACKGROUND, 'export const NOT_RESUMED_KINDS');
    assert.ok(doc !== '', 'the NOT_RESUMED_KINDS docblock is not found');
    const bullets = [...doc.matchAll(/^ \* - `([a-z][a-z-]*)`/gm)].map(m => m[1]);
    assert.ok(same(bullets, kinds.NOT_RESUMED_KINDS), `the docblock lists ${sorted(bullets)}; the constant is ${sorted(kinds.NOT_RESUMED_KINDS)}`);
  });

  it('the FINAL_FLUSH_KINDS docblock lists exactly its kinds, one bullet each (G5)', () => {
    const doc = docblockOf(BACKGROUND, 'export const FINAL_FLUSH_KINDS');
    assert.ok(doc !== '', 'the FINAL_FLUSH_KINDS docblock is not found');
    const bullets = [...doc.matchAll(/^ \* - `([a-z][a-z-]*)`/gm)].map(m => m[1]);
    assert.ok(same(bullets, kinds.FINAL_FLUSH_KINDS ?? []), `the docblock lists ${sorted(bullets)}; the constant is ${sorted(kinds.FINAL_FLUSH_KINDS ?? [])}`);
  });

  it('the wait docblock of the shutdown points at both constants, and spells out a whole group or none (R4)', () => {
    const doc = docblockOf(SHUTDOWN, 'const BACKGROUND_WAIT_MS');
    assert.ok(doc !== '', 'the BACKGROUND_WAIT_MS docblock is not found');
    assert.match(doc, /NOT_RESUMED_KINDS/, 'the wait docblock does not point at NOT_RESUMED_KINDS');
    assert.match(doc, /FINAL_FLUSH_KINDS/, 'the wait docblock does not point at FINAL_FLUSH_KINDS');
    for (const [name, group] of [['NOT_RESUMED_KINDS', kinds.NOT_RESUMED_KINDS], ['FINAL_FLUSH_KINDS', kinds.FINAL_FLUSH_KINDS ?? []]]) {
      const spelled = group.filter(k => new RegExp(`\`${k}\``).test(doc));
      assert.ok(spelled.length === 0 || spelled.length === group.length, `the wait docblock spells out ${spelled.length} of the ${group.length} kinds of ${name}: ${spelled.join(', ')}`);
    }
  });
});
