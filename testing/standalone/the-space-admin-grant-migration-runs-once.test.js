/**
 * The 5.0 space-admin grant migration runs once per instance, so a token minted later with four admin data rungs does not
 * become a space administrator at the next restart (Q-1038).
 *
 * ## Why
 *
 * Until 5.0, holding `admin` on the four space-admin areas WAS administering a space. 5.0 made space admin its own grant,
 * and `migrateSpaceAdminGrant` wrote that grant for the tokens that already held the four rungs, so the upgrade took
 * nothing away. It ran on EVERY boot, though, so it also promoted every token minted since: an instance admin who gave a
 * token full data access on every space (the floor form) or on one space (the row form), and deliberately no space admin,
 * found it a space administrator after the next restart. With token-management authority read from `spaceAdmin`
 * (Q-1015), that restart made a token bounded to one space a manager of every space's tokens.
 *
 * The boot step now asks the config whether this one-time migration already ran here (`completedMigrations`), runs it only
 * if not, and records that it did.
 *
 * Run: node --test testing/standalone/the-space-admin-grant-migration-runs-once.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';

let runSpaceAdminGrantOnce;
before(async () => {
  ({ runSpaceAdminGrantOnce } = await import('../../server/dist/config/migrate-space-admin-grant.js'));
});

const ALL = (r) => ({ knowledge: r, files: r, schema: r, dataQuality: r, networks: 'none' });
const rights = (over = {}) => ({ instanceAdmin: false, createSpaces: false, floor: null, perSpace: {}, ...over });

// Minted after 5.0 by an instance admin: full data access, no space administration.
const fullDataOnFloor = () => ({ id: 'floor-data', name: 'floor-data', rights: rights({ floor: ALL('admin') }) });
const fullDataOnRow = () => ({ id: 'row-data', name: 'row-data', rights: rights({ perSpace: { x: ALL('admin') } }) });

describe('a config that already ran the grant migration', () => {
  it('leaves a token with four admin data rungs on the floor without space administration', () => {
    const config = { tokens: [fullDataOnFloor()], completedMigrations: ['space-admin-grant-5.0'] };
    runSpaceAdminGrantOnce(config);
    assert.equal(config.tokens[0].rights.spaceAdmin, undefined);
  });

  it('leaves a token with four admin data rungs on a row without space administration', () => {
    const config = { tokens: [fullDataOnRow()], completedMigrations: ['space-admin-grant-5.0'] };
    runSpaceAdminGrantOnce(config);
    assert.equal(config.tokens[0].rights.spaceAdmin, undefined);
  });
});

describe('a config upgrading from before 5.0', () => {
  it('still gets the grant, once, and records that it ran', () => {
    const config = { tokens: [fullDataOnRow()] };
    const first = runSpaceAdminGrantOnce(config);
    assert.deepEqual(config.tokens[0].rights.spaceAdmin, { floor: false, spaces: ['x'] });
    assert.equal(first.changed, true);
    assert.deepEqual(config.completedMigrations, ['space-admin-grant-5.0']);

    // A token minted after that boot keeps what it was given.
    config.tokens.push(fullDataOnFloor());
    const second = runSpaceAdminGrantOnce(config);
    assert.equal(config.tokens[1].rights.spaceAdmin, undefined);
    assert.equal(second.changed, false);
  });
});
