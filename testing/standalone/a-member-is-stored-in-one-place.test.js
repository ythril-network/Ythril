/**
 * Every member enters a network through `admitMember` (`server/src/networks/admit-member.ts`), which also ends the unfinished handshakes of an
 * instance that becomes a peer here. A door that puts a member on the list by itself would leave them open.
 *
 * The doors, by what they do: an invite is finished; the administrator adds a member; an instance presents the invite key; that instance asks again
 * after its vote passed; a vote admits; a pairing is confirmed; this instance joins a network; this instance takes a new parent.
 *
 * Run: node --test testing/standalone/a-member-is-stored-in-one-place.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { trackedSources, REPO_ROOT } from './_sources.mjs';
import { stripComments } from './_strip-comments.mjs';

const OWNER = 'server/src/networks/admit-member.ts';
/** How often each file stores a member. The doors above, and nothing else. */
const DOORS = {
  'server/src/api/invite.ts': ['an invite is finished'],
  'server/src/networks/join-remote-act.ts': ['this instance joins a network'],
  'server/src/networks/member-acts.ts': ['the administrator adds a member', 'that instance asks again after its vote passed', 'an instance presents the invite key'],
  'server/src/networks/member-introductions.ts': ['a vote admits', 'a pairing is confirmed'],
  'server/src/networks/topology-acts.ts': ['this instance takes a new parent'],
};
/** A member put on a network's list: pushed at either end, or the list replaced by one that has more. Networks are named `net` in this code base. */
const STORES = /\bnet\w*!?\.members\s*(?:\.\s*(?:push|unshift)\s*\(|=\s*\[\s*\.\.\.)|\b\w*Net!?\.members\s*(?:\.\s*(?:push|unshift)\s*\(|=\s*\[\s*\.\.\.)/;

const files = trackedSources('server/src', { untracked: true, floor: 100 }).filter(f => f.endsWith('.ts'));
const code = (f) => stripComments(readFileSync(`${REPO_ROOT}/${f}`, 'utf8'));

describe('a member of a network', () => {
  it('is put on the list in one place', () => {
    assert.deepEqual(files.filter(f => STORES.test(code(f))), [OWNER]);
  });

  it('comes through each door that stores one', () => {
    const found = Object.fromEntries(files.filter(f => f !== OWNER)
      .map(f => [f, (code(f).match(/(?<!function )\badmitMember\s*\(/g) ?? []).length]).filter(([, n]) => n > 0));
    assert.deepEqual(found, Object.fromEntries(Object.entries(DOORS).map(([f, doors]) => [f, doors.length])));
  });

  it('is recognised however the line is written', () => {
    for (const line of ['net.members.push(m)', 'freshNet.members.push(m)', 'net!.members.unshift(m)', 'network.members = [...network.members, m]']) assert.match(line, STORES);
    for (const line of ['progress.members.push(m)', 'net.members = net.members.filter(x => x)', 'net.members.some(m => m)']) assert.doesNotMatch(line, STORES);
  });
});
