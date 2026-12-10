/**
 * A script that writes to an instance runs only against a loopback scratch instance, never the owner's (bundle-442, Q-1087).
 *
 * ## What it prevents
 *
 * testing/graph-cloud-bench.mjs seeds three spaces of up to 100,000 records. Pointed by mistake at the owner's instance on port 3210, or at a
 * remote one, it would write them there. `unsafeBase` (testing/_shared/scratch-base.mjs) refuses both, unless the override names that exact
 * base, and the bench asks it before its first write.
 *
 * Run: node --test testing/standalone/a-script-that-writes-to-an-instance-refuses-the-owners.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { unsafeBase } from '../_shared/scratch-base.mjs';

describe('a script that writes to an instance refuses the owner\'s', () => {
  it('a loopback scratch port is allowed', () => {
    assert.equal(unsafeBase('http://127.0.0.1:3270'), null);
    assert.equal(unsafeBase('http://localhost:3260/'), null);
  });

  it('the owner\'s port and a remote host are refused, each saying why', () => {
    assert.match(String(unsafeBase('http://127.0.0.1:3210')), /owner's instance/);
    assert.match(String(unsafeBase('http://localhost:3210')), /owner's instance/);
    assert.match(String(unsafeBase('https://ythril.home.example')), /not loopback/);
    assert.match(String(unsafeBase('not a url')), /not a URL/);
  });

  it('the override admits only the base it names', () => {
    assert.equal(unsafeBase('http://127.0.0.1:3210', 'http://127.0.0.1:3210/'), null);
    assert.match(String(unsafeBase('http://127.0.0.1:3210', 'http://127.0.0.1:3270')), /owner's instance/);
  });

  it('the bench asks it before its first write', () => {
    const bench = readFileSync('testing/graph-cloud-bench.mjs', 'utf8');
    const ask = bench.indexOf('unsafeBase(base');
    const firstWrite = bench.indexOf('await ensureSpace(');
    assert.ok(ask > 0, 'the bench does not ask unsafeBase about its base');
    assert.ok(firstWrite > ask, 'the bench seeds before it asks whether the base is safe');
  });
});
