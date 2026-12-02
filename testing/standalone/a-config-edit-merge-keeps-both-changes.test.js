/**
 * When the server and another hand both changed config.json since the version they started from, the file keeps both changes (Q-1044).
 *
 * ## What it prevents
 *
 * The server writes the whole of config.json from its own copy. An operator's edit that landed after the server last read the file was
 * erased by the next server write, and the result was recorded as the server's own, so the config watcher never reloaded it and nothing
 * said so (PR 1721's CI, `config-write-safety.test.js`: the relabelled space never reached the running server). The loader now merges three
 * ways at the moment it replaces the file: the version both sides started from (base), the file as it is now (theirs) and the copy the
 * server is writing (ours). This is the truth table of that merge (`mergeConfigEdit`), row by row.
 *
 * Run: node --test testing/standalone/a-config-edit-merge-keeps-both-changes.test.js   (requires a prior `npm run build` in server/)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';

let merge;

before(async () => {
  try {
    ({ mergeConfigEdit: merge } = await import('../../server/dist/config/merge-config-edit.js'));
  } catch {
    merge = undefined;
  }
});

/** The merge, refusing a tree that has none: every row then fails naming what is missing. */
function run(base, theirs, ours) {
  assert.equal(typeof merge, 'function',
    'the server has no mergeConfigEdit (server/src/config/merge-config-edit.ts): a write of its own replaces an edit another hand made since');
  return merge(base, theirs, ours);
}

const space = (id, extra = {}) => ({ id, label: id.toUpperCase(), ...extra });

describe('the three-way merge of config.json', () => {
  it('takes their change where the server changed nothing', () => {
    const { merged, conflicts } = run({ instanceLabel: 'a' }, { instanceLabel: 'hand' }, { instanceLabel: 'a' });
    assert.deepEqual(merged, { instanceLabel: 'hand' });
    assert.deepEqual(conflicts, []);
  });

  it('takes the server\'s change where they changed nothing', () => {
    const { merged, conflicts } = run({ instanceLabel: 'a' }, { instanceLabel: 'a' }, { instanceLabel: 'server' });
    assert.deepEqual(merged, { instanceLabel: 'server' });
    assert.deepEqual(conflicts, []);
  });

  it('keeps both where they changed different keys of one object', () => {
    const base = { brain: { hardLimitGiB: 10, softLimitGiB: 5 } };
    const { merged, conflicts } = run(base, { brain: { hardLimitGiB: 20, softLimitGiB: 5 } }, { brain: { hardLimitGiB: 10, softLimitGiB: 8 } });
    assert.deepEqual(merged, { brain: { hardLimitGiB: 20, softLimitGiB: 8 } });
    assert.deepEqual(conflicts, []);
  });

  it('keeps the server\'s value and names the path where both changed one value differently', () => {
    const { merged, conflicts } = run({ instanceLabel: 'a' }, { instanceLabel: 'hand' }, { instanceLabel: 'server' });
    assert.deepEqual(merged, { instanceLabel: 'server' });
    assert.deepEqual(conflicts, ['instanceLabel']);
  });

  it('is no conflict where both made the same change', () => {
    const { merged, conflicts } = run({ instanceLabel: 'a' }, { instanceLabel: 'same' }, { instanceLabel: 'same' });
    assert.deepEqual(merged, { instanceLabel: 'same' });
    assert.deepEqual(conflicts, []);
  });

  it('merges a list of records by id: their relabel and the server\'s status land on one space', () => {
    const base = { spaces: [space('a'), space('b')] };
    const theirs = { spaces: [space('a', { label: 'Relabelled' }), space('b')] };
    const ours = { spaces: [space('a', { indexStatus: 'ready' }), space('b')] };
    const { merged, conflicts } = run(base, theirs, ours);
    assert.deepEqual(merged, { spaces: [space('a', { label: 'Relabelled', indexStatus: 'ready' }), space('b')] });
    assert.deepEqual(conflicts, []);
  });

  it('keeps a record each side added, theirs first and then the server\'s', () => {
    const base = { spaces: [space('a')] };
    const { merged, conflicts } = run(base, { spaces: [space('a'), space('c')] }, { spaces: [space('a'), space('d')] });
    assert.deepEqual(merged.spaces.map(s => s.id), ['a', 'c', 'd']);
    assert.deepEqual(conflicts, []);
  });

  it('removes a key or a record one side removed and the other left as it was', () => {
    const base = { removeSpaces: ['x'], oidc: { issuer: 'i' }, spaces: [space('a'), space('b')] };
    const theirs = { oidc: { issuer: 'i' }, spaces: [space('a')] };
    const ours = { removeSpaces: ['x'], spaces: [space('a'), space('b')] };
    const { merged, conflicts } = run(base, theirs, ours);
    assert.deepEqual(merged, { spaces: [space('a')] });
    assert.deepEqual(conflicts, []);
  });

  it('keeps a record the server changed where they removed it, and names it', () => {
    const base = { spaces: [space('a'), space('b')] };
    const { merged, conflicts } = run(base, { spaces: [space('a')] }, { spaces: [space('a'), space('b', { indexStatus: 'ready' })] });
    assert.deepEqual(merged.spaces.map(s => s.id), ['a', 'b']);
    assert.equal(merged.spaces[1].indexStatus, 'ready');
    assert.deepEqual(conflicts, ['spaces[id=b]']);
  });

  it('treats a list without ids as one value: one side\'s change is taken, both changing it is a conflict', () => {
    const base = { retiredSpaceIds: ['r1'] };
    assert.deepEqual(run(base, { retiredSpaceIds: ['r1', 'r2'] }, { retiredSpaceIds: ['r1'] }).merged, { retiredSpaceIds: ['r1', 'r2'] });
    const both = run(base, { retiredSpaceIds: ['r1', 'r2'] }, { retiredSpaceIds: ['r1', 'r3'] });
    assert.deepEqual(both.merged, { retiredSpaceIds: ['r1', 'r3'] });
    assert.deepEqual(both.conflicts, ['retiredSpaceIds']);
  });

  it('treats a list whose ids repeat as one value', () => {
    const base = { spaces: [space('a'), space('a')] };
    const both = run(base, { spaces: [space('a', { label: 'X' }), space('a')] }, { spaces: [space('a', { label: 'Y' }), space('a')] });
    assert.deepEqual(both.merged.spaces.map(s => s.label), ['Y', 'A']);
    assert.deepEqual(both.conflicts, ['spaces']);
  });

  it('names a key both sides added with different values', () => {
    const { merged, conflicts } = run({}, { mfa: { enabled: true } }, { mfa: { enabled: false } });
    assert.deepEqual(merged, { mfa: { enabled: false } });
    assert.deepEqual(conflicts, ['mfa.enabled']);
  });

  it('changes none of its three inputs', () => {
    const base = { spaces: [space('a')], instanceLabel: 'a' };
    const theirs = { spaces: [space('a', { label: 'T' })], instanceLabel: 'a' };
    const ours = { spaces: [space('a')], instanceLabel: 'o' };
    const copies = JSON.stringify([base, theirs, ours]);
    const { merged } = run(base, theirs, ours);
    merged.spaces[0].label = 'mutated';
    assert.equal(JSON.stringify([base, theirs, ours]), copies);
  });
});
