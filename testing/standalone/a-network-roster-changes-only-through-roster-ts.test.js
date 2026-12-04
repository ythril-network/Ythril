/**
 * A network's member list changes only in `server/src/networks/roster.ts`, so every join, departure and ejection raises its webhook (Q-147).
 *
 * ## What was true before
 *
 * Members were pushed onto and spliced out of `net.members` at nine sites across the invite, join, member, introduction, notice and
 * governance code. Nothing told anyone outside when the roster changed, and a tenth site would have been written the same way: a webhook
 * added at nine sites is a webhook the tenth forgets.
 *
 * ## What holds now
 *
 * Every `.members.push(`, `.members.splice(` (and `unshift`, `pop`, `shift`, or an assignment of `.members`) on a NETWORK in
 * `server/src` sits in `server/src/networks/roster.ts`, whose admit and take-off functions raise `network.member.*`. A network is told
 * from the other things that have `members` (a view, a cycle's tally, a type-history run) by its receiver's name, the convention every
 * site follows (`net`, `freshNet`, `netDep`, `network`): the matcher's own cases below hold that reading to the sites it must and must not
 * flag. Comments are stripped before matching, and reported lines are the original file's.
 *
 * ## Seen red
 *
 * On 2d9b14d72 `roster.ts` does not exist and the nine sites are found outside it.
 *
 * Run: node --test testing/standalone/a-network-roster-changes-only-through-roster-ts.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { trackedSources, REPO_ROOT, SERVER_CODE_ROOTS } from './_sources.mjs';

const ROSTER = 'server/src/networks/roster.ts';

/** Every roster change in `src`: a mutating call on, or an assignment to, `<network-ish receiver>.members`. Built fresh per call. */
function rosterChanges(src) {
  const re = /\b(\w*net\w*|\w*Net\w*|network\w*)(!)?\.members\s*(\.\s*(push|splice|unshift|pop|shift)\s*\(|=(?!=))/gi;
  return [...src.matchAll(re)].map(m => ({ at: m.index, text: m[0] }));
}

/**
 * The shared stripper's two rules (`_strip-comments.mjs`), blanking in place rather than removing, so an offset in the result is the same
 * offset in the original and a reported line is the file's own.
 */
function blankComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, c => c.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])(\/\/.*)/gm, (_m, a, c) => a + ' '.repeat(c.length));
}
const lineOf = (src, at) => src.slice(0, at).split('\n').length;

describe('a network roster changes only through roster.ts', () => {
  it('the matcher flags every network roster change and nothing that is not one', () => {
    for (const flagged of [
      'net.members.push(newMember);', 'netDep.members.splice(depIdx, 1);', 'freshNet.members.push(round.pendingMember);',
      'network.members = network.members.filter(m => m.instanceId !== id);', 'net!.members.unshift(m);',
    ]) assert.equal(rosterChanges(flagged).length, 1, `not flagged: ${flagged}`);
    for (const kept of [
      'this.members.push(result);', 'hit!.members.push(...run);', 'v.members = v.members.filter(m => m !== spaceId);',
      'members.push(literal);', 'if (net.members.length === 0) return;', 'net.members == other',
    ]) assert.equal(rosterChanges(kept).length, 0, `flagged though it is no network roster change: ${kept}`);
  });

  it('roster.ts exists and holds the admit and take-off functions', () => {
    assert.ok(existsSync(join(REPO_ROOT, ROSTER)), `${ROSTER} does not exist: the roster has no one place that changes it`);
    const src = blankComments(readFileSync(join(REPO_ROOT, ROSTER), 'utf8'));
    assert.match(src, /export function admitToRoster\s*\(/, 'roster.ts exports no admitToRoster');
    assert.match(src, /export function takeOffRoster\s*\(/, 'roster.ts exports no takeOffRoster');
    assert.ok(rosterChanges(src).length > 0, 'roster.ts changes no roster itself: the matcher or the module is wrong');
  });

  it('no server code file but roster.ts changes a network\'s members', () => {
    const outside = [];
    for (const f of trackedSources(SERVER_CODE_ROOTS, { untracked: true })) {
      if (f === ROSTER) continue;
      const original = readFileSync(join(REPO_ROOT, f), 'utf8');
      for (const hit of rosterChanges(blankComments(original))) outside.push(`${f}:${lineOf(original, hit.at)}  ${hit.text}`);
    }
    assert.deepEqual(outside, [], `network roster changes outside ${ROSTER}; admit with admitToRoster and remove with takeOffRoster:\n${outside.join('\n')}`);
  });
});
