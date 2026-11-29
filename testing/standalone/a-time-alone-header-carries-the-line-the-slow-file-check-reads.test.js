/**
 * A test file whose header says how long it takes alone says it in the one line the slow-file check reads.
 *
 * ## The failure this prevents
 *
 * The post-merge slow-file check (`slow-test-files.mjs` in the harness) lets a test file stay over the 60 s per-file
 * budget when its leading comment has a section `## Its time alone` with the line
 * `Alone it takes <N> s (measured <YYYY-MM-DD>)`: the file is slow only because the database job runs it beside its
 * neighbours. The line is free text in a comment, so a header worded any other way ("about 40 s alone", a date
 * written 28.11.2026) passed review, and the check named the file as unexplained on the next post-merge run. The
 * section and the line are read here with the same patterns the check uses, so a header the check cannot read fails
 * in the standalone job instead.
 *
 * ## How it is exercised
 *
 * `timeAloneHeaderFault` (testing/_shared/time-alone-header.mjs) on a truth table of headers, on a real header of this
 * repository with its line taken out, then over every tracked test file of the checkout.
 *
 * Run: node --test testing/standalone/a-time-alone-header-carries-the-line-the-slow-file-check-reads.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT, trackedTestFiles } from './_sources.mjs';
import { timeAloneHeaderFault } from '../_shared/time-alone-header.mjs';

const header = (...lines) => `/**\n${lines.map((l) => ` * ${l}`).join('\n')}\n */\nimport test from 'node:test';\n`;
const LINE = /Alone it takes \d+(?:\.\d+)? s \(measured \d{4}-\d{2}-\d{2}\)/;

describe('the time-alone line of a test file header', () => {
  it('accepts a section with its line, and a header with no section', () => {
    assert.equal(timeAloneHeaderFault(header('A test.', '', '## Its time alone', '', 'Alone it takes 45 s (measured 2026-11-28). Beside its shard it reads more.')), null);
    assert.equal(timeAloneHeaderFault(header('A test.', '', 'Alone it takes 12.5 s (measured 2026-01-31).', '## Its time alone')), null);
    assert.equal(timeAloneHeaderFault(header('A test with no time section.')), null);
    assert.equal(timeAloneHeaderFault("import test from 'node:test';\n"), null);
  });

  it('refuses a section whose line is missing or worded otherwise', () => {
    assert.match(timeAloneHeaderFault(header('## Its time alone', '', 'About 40 s alone, measured last week.')), /Alone it takes <N> s \(measured <YYYY-MM-DD>\)/);
    assert.match(timeAloneHeaderFault(header('## Its time alone', '', 'Alone it takes 45 seconds (measured 2026-11-28).')), /Alone it takes <N> s/);
  });

  it('refuses a date the check cannot read, or one that is no calendar day', () => {
    assert.match(timeAloneHeaderFault(header('## Its time alone', '', 'Alone it takes 45 s (measured 28.11.2026).')), /Alone it takes <N> s/);
    assert.match(timeAloneHeaderFault(header('## Its time alone', '', 'Alone it takes 45 s (measured 2026-02-30).')), /2026-02-30 is no calendar day/);
  });

  it('reads only the leading comment, as the check does', () => {
    const later = "import test from 'node:test';\n/**\n * ## Its time alone\n */\n";
    assert.equal(timeAloneHeaderFault(later), null);
  });

  it('refuses a real header of this repository once its line is taken out', () => {
    const real = trackedTestFiles().map((f) => readFileSync(join(REPO_ROOT, f), 'utf8')).find((s) => /^[\s/*]*## Its time alone\s*$/m.test(s) && LINE.test(s));
    assert.ok(real, 'no tracked test file carries a time-alone section with its line to plant from');
    assert.equal(timeAloneHeaderFault(real), null);
    assert.match(timeAloneHeaderFault(real.replace(LINE, 'It is quick alone')), /Alone it takes <N> s/);
  });

  it('holds for every tracked test file', () => {
    const faults = [];
    let withSection = 0;
    for (const f of trackedTestFiles()) {
      const source = readFileSync(join(REPO_ROOT, f), 'utf8');
      if (/^[\s/*]*## Its time alone\s*$/m.test(source)) withSection++;
      const fault = timeAloneHeaderFault(source);
      if (fault) faults.push(`${f}: ${fault}`);
    }
    assert.ok(withSection >= 10, `only ${withSection} test files carry a time-alone section; the listing or the read is wrong`);
    assert.deepEqual(faults, []);
  });
});
