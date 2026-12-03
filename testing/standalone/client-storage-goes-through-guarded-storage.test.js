/**
 * Every browser-storage access in the client goes through `client/src/app/core/guarded-storage.ts` (F-47).
 *
 * ## What it prevents
 *
 * A private window or a browser with site data blocked throws from `localStorage` itself or from each of its methods. Five
 * client sites each wrote their own try/catch around it, each a little differently, and two wrote none: the start-up language
 * read threw and the app never started, and the files sidebar threw on construction, for any reader who blocks site data.
 * F-47 moved them all onto one module whose guard no caller can drop. This gate refuses a new direct `localStorage` or
 * `sessionStorage` in the client's product code, so a sixth hand copy (or a second unguarded read) cannot come back.
 *
 * ## The rule
 *
 * Over the tracked non-spec `.ts` files under `client/src`, comments blanked (a docblock may name the storage), no
 * `localStorage` or `sessionStorage` outside `guarded-storage.ts`, except:
 * - files under `client/src/app/testing/`: spec harnesses, which arrange the browser's storage itself for a spec to read back;
 * - a file named in `client-storage-goes-through-guarded-storage.allow.json` with a reason, a `reviewBy` date not passed, and
 *   `uses`: how many direct uses it has. An allowlisted file is not scanned for offenders, so without a count a new use in it
 *   would pass unseen; the scan counts the uses and fails on any other number than the row's, in either direction (a new use
 *   is reviewed and the row's count raised with it; a removed one lowers it, or removes the row).
 *
 * A use is the word `localStorage` or `sessionStorage` (so `window.localStorage`, `globalThis['sessionStorage']` and a
 * destructured `{ localStorage }` all count) or `Storage.prototype` (patching the methods under every caller).
 *
 * ## What it cannot see
 *
 * A name built at run time (`window['local' + 'Storage']`) names no storage in the source and is out of reach of any scan of
 * text; the code review is what stops it. A regex literal holding `//` or `/*` is read as a comment by `blankComments` (see its
 * docblock), which blanks the rest of that line, so a use after such a literal on the same line is not seen.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readTrackedSources } from './_sources.mjs';
import { blankComments } from './_strip-comments.mjs';

const DOOR = 'client/src/app/core/guarded-storage.ts';
const SPEC_HARNESSES = 'client/src/app/testing/';
const ALLOW = JSON.parse(readFileSync(new URL('./client-storage-goes-through-guarded-storage.allow.json', import.meta.url), 'utf8')).entries;

/** One direct use of the browser's storage: either storage's name, or the prototype both share. */
const STORAGE_USE = /\b(?:localStorage|sessionStorage)\b|\bStorage\.prototype\b/g;

/**
 * The lines of `src` that touch the browser's storage directly, as `<line>: <text>`. Comments are blanked, not stripped, so
 * the line named is the file's own line (a stripped file is shorter, and the reader would look at the wrong line).
 */
export function directStorageLines(src) {
  return blankComments(src).split(/\r?\n/)
    .map((text, i) => ({ text, line: i + 1 }))
    .filter(({ text }) => text.match(STORAGE_USE))
    .map(({ text, line }) => `${line}: ${text.trim()}`);
}

/** How many direct uses `src` has, comments blanked: a line with two counts two (the allowlist's `uses` is this number). */
export function directStorageUses(src) {
  return (blankComments(src).match(STORAGE_USE) ?? []).length;
}

describe('client storage goes through guarded-storage', () => {
  const files = readTrackedSources('client/src', { specs: false, floor: 100 });
  const allowed = new Set(ALLOW.map(e => e.file));

  it('the scan reads the door itself, and the door touches the storage (positive control)', () => {
    const door = files.find(f => f.file === DOOR);
    assert.ok(door, `${DOOR} is not among the tracked client sources: re-anchor the gate`);
    assert.ok(directStorageLines(door.text).length > 0, `${DOOR} no longer names the storage: the scan is reading the wrong thing`);
  });

  it('no other product file touches localStorage or sessionStorage, unless allowlisted', () => {
    const offenders = files
      .filter(f => f.file !== DOOR && !f.file.startsWith(SPEC_HARNESSES) && !allowed.has(f.file))
      .flatMap(f => directStorageLines(f.text).map(l => `${f.file}:${l}`));
    assert.deepEqual(offenders, [],
      `use readStored / writeStored / removeStored from ${DOOR}; a file that must touch the storage itself goes in the allowlist with a reason and a reviewBy date`);
  });

  it('every allowlist row has a reason, a review date not passed, and still touches the storage', () => {
    const today = new Date().toISOString().slice(0, 10);
    for (const e of ALLOW) {
      assert.ok(typeof e.reason === 'string' && e.reason.length > 20, `[${e.file}]: no reason`);
      assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(e.reviewBy ?? '') && e.reviewBy >= today, `[${e.file}]: no reviewBy date, or it has passed (${e.reviewBy})`);
      const f = files.find(x => x.file === e.file);
      assert.ok(f && directStorageLines(f.text).length > 0, `[${e.file}] no longer touches the storage: remove its row`);
    }
  });

  it('every allowlist row counts its uses, and the file has exactly that many (a new use there is not unseen)', () => {
    for (const e of ALLOW) {
      assert.ok(Number.isInteger(e.uses) && e.uses > 0, `[${e.file}]: no "uses" count`);
      const f = files.find(x => x.file === e.file);
      const found = f ? directStorageUses(f.text) : 0;
      assert.equal(found, e.uses,
        `[${e.file}] has ${found} direct uses of the storage, its allowlist row says ${e.uses}: review each new use (can it go through guarded-storage?), then set the row's "uses" to the count`);
    }
  });

  it('the scan counts every use, including a second on one line, and sees Storage.prototype', () => {
    assert.equal(directStorageUses('a(localStorage.getItem(k), sessionStorage.getItem(k));\nlocalStorage.clear();'), 3);
    assert.equal(directStorageUses('// localStorage\n/* sessionStorage */\nconst x = 1;'), 0);
    assert.equal(directStorageUses('vi.spyOn(Storage.prototype, "getItem");'), 1);
    assert.deepEqual(directStorageLines('const a = 1;\nStorage.prototype.setItem = noop;').map(l => l.split(':')[0]), ['2']);
    assert.equal(directStorageUses('const s = window["localStorage"];'), 1, 'a literal name in brackets is still the name');
  });

  it('the scan finds a planted copy of a hand-guarded read, and not one in a comment', () => {
    // The date preference's read before F-47 (date-format.service.ts at 331876d5c).
    const planted = "  try { return parsePreference(localStorage.getItem(DATE_FORMAT_STORAGE_KEY)); } catch { return { ...DEFAULT_DATE_PREFERENCE }; }";
    assert.equal(directStorageLines(planted).length, 1);
    assert.deepEqual(directStorageLines(`/**\n * a docblock\n */\n${planted}`).map(l => l.split(':')[0]), ['4'], 'the line named is the file\'s own');
    assert.deepEqual(directStorageLines(`/** kept in localStorage */\n// sessionStorage too\nconst x = 1;`), []);
  });
});
