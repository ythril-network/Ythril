/**
 * A caller that is not an instance administrator manages only the tokens inside the spaces it ADMINISTERS, whatever
 * data access it also holds (Q-1015).
 *
 * ## The hole this closes
 *
 * Security audit ythril-run-2, HIGH finding 1. The token guard read the caller's authority from `editorScopeFor`, which
 * answers REACH: a data floor reaches every space, so it answered "unrestricted". A token administering one space and
 * also holding `knowledge: read` on the floor therefore skipped every refusal and could rotate an instance-admin token
 * (getting its new plaintext), rotate a peer's sync credential, or revoke any token but the last admin.
 *
 * The design vet found three more doors on the same rule: a read row on another space widened the caller's authority to
 * that space; an edit could GRANT `spaceAdmin` (floor or foreign spaces), which the guard never looked at; and a target
 * with no rights matrix (a hand-edited legacy admin after a config reload) read as inside every scope.
 *
 * ## The rule, as a table
 *
 * Authority is `isInstanceAdmin` (everything), else `spaceAdmin.floor` (every space, but never an instance-wide or
 * peer-bound token), else exactly `spaceAdmin.spaces`. A data floor and plain rows are reach, never authority.
 *
 * Every case goes through `refusalsToManageToken`, the one guard mint, PATCH, rotate, revoke and the view copy call, so
 * each red on the old code is the old guard answering wrongly, not a missing name.
 *
 * Run: node --test testing/standalone/a-space-admin-manages-only-the-tokens-of-the-spaces-it-administers.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';

let refusalsToManageToken;
before(async () => {
  ({ refusalsToManageToken } = await import('../../server/dist/auth/editor-scope.js'));
});

const ALL = (r) => ({ knowledge: r, files: r, schema: r, dataQuality: r });
const rights = (over = {}) => ({ instanceAdmin: false, createSpaces: false, floor: null, perSpace: {}, ...over });
const admins = (...spaces) => ({ floor: false, spaces });

// The callers.
const READ_FLOOR_ADMIN_OF_X = { rights: rights({ spaceAdmin: admins('x'), floor: ALL('read') }) };
const ADMIN_OF_X = { rights: rights({ spaceAdmin: admins('x') }) };
const ADMIN_OF_X_READER_OF_Y = { rights: rights({ spaceAdmin: admins('x'), perSpace: { y: ALL('read') } }) };
const FLOOR_SPACE_ADMIN = { rights: rights({ spaceAdmin: { floor: true, spaces: [] } }) };
// An instance admin as a config reload leaves it: `instanceAdmin` without the space-admin floor the boot adds.
const RELOADED_INSTANCE_ADMIN = { rights: rights({ instanceAdmin: true }) };

// The targets.
const INSTANCE_ADMIN = { rights: rights({ instanceAdmin: true, spaceAdmin: { floor: true, spaces: [] }, floor: ALL('admin') }) };
const SPACE_CREATOR_IN_X = { rights: rights({ createSpaces: true, perSpace: { x: ALL('read') } }) };
const PEER_IN_X = { peerInstanceId: 'peer-instance-1', rights: rights({ perSpace: { x: ALL('write') } }) };
const WRITER_OF_Y = { rights: rights({ perSpace: { y: ALL('write') } }) };
const WRITER_OF_X = { rights: rights({ perSpace: { x: ALL('write') } }) };
const LEGACY_ADMIN_NO_MATRIX = { admin: true };

const refused = (caller, target, edit) => refusalsToManageToken(caller, target, edit).length > 0;

describe('a data floor beside spaceAdmin.spaces is reach, never authority (the audit finding)', () => {
  it('cannot rotate or revoke an instance-admin token', () => {
    assert.equal(refused(READ_FLOOR_ADMIN_OF_X, INSTANCE_ADMIN), true);
  });

  it('cannot rotate or revoke a peer-bound token, even one inside its own space', () => {
    assert.equal(refused(READ_FLOOR_ADMIN_OF_X, PEER_IN_X), true);
  });

  it('cannot manage a token that holds createSpaces', () => {
    assert.equal(refused(READ_FLOOR_ADMIN_OF_X, SPACE_CREATOR_IN_X), true);
  });

  it('cannot manage a token reaching a space it does not administer', () => {
    assert.equal(refused(READ_FLOOR_ADMIN_OF_X, WRITER_OF_Y), true);
  });

  it('still manages a token inside its own space', () => {
    assert.deepEqual(refusalsToManageToken(READ_FLOOR_ADMIN_OF_X, WRITER_OF_X), []);
  });
});

describe('a plain row on another space is reach, never authority', () => {
  it('reading y does not let the administrator of x manage a token of y', () => {
    assert.equal(refused(ADMIN_OF_X_READER_OF_Y, WRITER_OF_Y), true);
  });

  it('nor mint one with rights on y', () => {
    assert.equal(refused(ADMIN_OF_X_READER_OF_Y, { rights: WRITER_OF_Y.rights }, WRITER_OF_Y.rights), true);
  });
});

describe('an edit cannot grant space administration beyond the caller', () => {
  it('refuses granting the space-admin floor to a token inside its own space', () => {
    const edit = rights({ perSpace: { x: ALL('write') }, spaceAdmin: { floor: true, spaces: [] } });
    assert.equal(refused(ADMIN_OF_X, WRITER_OF_X, edit), true);
  });

  it('refuses granting administration of a space it does not administer', () => {
    const edit = rights({ perSpace: { x: ALL('write') }, spaceAdmin: admins('y') });
    assert.equal(refused(ADMIN_OF_X, WRITER_OF_X, edit), true);
  });

  it('allows granting administration of its own space', () => {
    const edit = rights({ perSpace: { x: ALL('write') }, spaceAdmin: admins('x') });
    assert.deepEqual(refusalsToManageToken(ADMIN_OF_X, WRITER_OF_X, edit), []);
  });
});

describe('a target with no rights matrix is outside every bounded authority', () => {
  it('a legacy admin record left by a config reload cannot be rotated by a space administrator', () => {
    assert.equal(refused(ADMIN_OF_X, LEGACY_ADMIN_NO_MATRIX), true);
  });
});

describe('the space-admin floor without instance admin: every space, never an instance-wide or peer token', () => {
  it('manages a token of any space', () => {
    assert.deepEqual(refusalsToManageToken(FLOOR_SPACE_ADMIN, WRITER_OF_Y), []);
  });

  it('cannot manage an instance-admin token', () => {
    assert.equal(refused(FLOOR_SPACE_ADMIN, INSTANCE_ADMIN), true);
  });

  it('cannot manage a peer-bound token', () => {
    assert.equal(refused(FLOOR_SPACE_ADMIN, PEER_IN_X), true);
  });

  it('cannot grant instanceAdmin', () => {
    assert.equal(refused(FLOOR_SPACE_ADMIN, WRITER_OF_Y, rights({ instanceAdmin: true })), true);
  });
});

describe('an instance administrator manages every token', () => {
  it('even as a config reload leaves it, without the space-admin floor', () => {
    assert.deepEqual(refusalsToManageToken(RELOADED_INSTANCE_ADMIN, WRITER_OF_Y), []);
    assert.deepEqual(refusalsToManageToken(RELOADED_INSTANCE_ADMIN, PEER_IN_X), []);
  });
});

describe('no caller is never a manager', () => {
  it('a missing caller record is refused, not read as unrestricted', () => {
    assert.equal(refused(undefined, WRITER_OF_X), true);
  });
});
