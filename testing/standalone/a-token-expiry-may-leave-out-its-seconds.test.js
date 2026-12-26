/**
 * The expiry of a new token is an ISO 8601 date with a time zone, and its seconds may be left out.
 *
 * ## What it prevents
 *
 * The validation library follows RFC 3339, which asks for the seconds, from a later version on. A script that makes tokens with
 * `2099-06-30T00:00Z` would then be refused after an update that changes nothing it can see.
 *
 * Run: node --test testing/standalone/a-token-expiry-may-leave-out-its-seconds.test.js (requires a prior server build)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CreateTokenBody } from '../../server/dist/api/tokens.js';

const takes = (expiresAt) => CreateTokenBody.safeParse({ name: 'reader', expiresAt }).success;

describe('the expiry a new token is given', () => {
  for (const date of ['2099-06-30T00:00Z', '2099-06-30T00:00:00Z', '2099-06-30T00:00:00.000Z', null, undefined]) {
    it(`takes ${date === undefined ? 'none' : JSON.stringify(date)}`, () => assert.equal(takes(date), true));
  }
  for (const date of ['2099-06-30', '2099-06-30T00:00', '2099-06-31T00:00Z', 'tomorrow', '']) {
    it(`refuses ${JSON.stringify(date)}`, () => assert.equal(takes(date), false));
  }
});
