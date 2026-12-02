/**
 * A change made to the loaded config is persisted with `saveConfig`, never with `flushConfig` (bundle-402).
 *
 * ## Why
 *
 * `flushConfig` writes only what a save already marked as pending: it waits for the coalesced write and makes a final pass
 * when the write generation is ahead of what is on disk. A step that changes the loaded config IN PLACE marks nothing, so
 * the flush after it writes nothing. The boot migrations did exactly that: the 5.0 space-admin grant, the memory-to-fact
 * rename and the instance-admin floor each ended in `flushConfig()`, none of their changes ever reached `config.json`, and
 * each ran again on every boot. Found by bundle-402's drive, where the new once-only marker vanished at every restart.
 *
 * The one legitimate caller is graceful shutdown, which flushes what the coalesced saves already marked.
 *
 * Run: node --test testing/standalone/a-config-change-is-saved-not-flushed.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

/** Where a flush may be called: shutdown, and the loader that defines it. */
const MAY_FLUSH = new Set(['server/src/shutdown.ts', 'server/src/config/loader.ts']);

const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const callsFlush = (src) => /\bflushConfig\(\s*\)/.test(stripComments(src));

/** Every tracked server source file that calls flushConfig() outside the places allowed to. */
function offenders(read) {
  const files = execFileSync('git', ['ls-files', 'server/src'], { encoding: 'utf8' }).split('\n').filter(f => f.endsWith('.ts'));
  return files.filter(f => !MAY_FLUSH.has(f) && callsFlush(read(f)));
}

describe('a config change is saved, not flushed', () => {
  it('finds the bad shape: main before bundle-402 flushed its boot migrations', () => {
    // The check against a real copy of the defect, not a typed one: the boot file as it stood at the bundle's base.
    let old;
    try {
      old = execFileSync('git', ['show', '63b503174:server/src/index.ts'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return; // a shallow clone without that commit: the next case still runs on the tree
    }
    assert.equal(callsFlush(old), true, 'the check no longer recognises the flush the boot migrations used');
  });

  it('no server file but shutdown flushes the config', () => {
    assert.deepEqual(offenders(f => readFileSync(f, 'utf8')), [],
      'these files call flushConfig(), which writes nothing for a change made in place; call saveConfig(getConfig()) instead');
  });
});
