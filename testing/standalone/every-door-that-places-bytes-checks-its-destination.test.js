/**
 * Every door that places bytes or a directory checks its destination first — or says why it need not (bundle-44, Q-351).
 *
 * ## What this holds
 *
 * `a-destination-blocked-by-a-file-is-refused-alike-db.test.js` drives the doors that exist today. This is the half that keeps the
 * NEXT door honest: a route or tool handler that stores bytes, creates a directory, moves a path or stages a chunked upload must
 * ask `assertDestinationReachable` (`files/destination.ts`) BEFORE it does — or sit in {@link EXEMPT} with the reason its path is
 * not a caller's. A door written without the call answers a destination blocked by a file with the filesystem's own failure (REST
 * 500, MCP 400 with the server's data path), which is the defect the sibling test holds for the doors that existed.
 *
 * ## How the subjects are found — derived, not listed
 *
 * The placing callees are not named here. They are READ from the doors' own imports: every name a source under `server/src/`
 * outside `files/` imports from a placement module (`PLACEMENT_MODULES`) is a callee that places bytes unless
 * {@link NOT_PLACING} says, with a reason, that it does not. A new placing function exported from those modules is therefore a
 * finding in every door that imports it until someone decides — the default is the safe one, and an alias
 * (`import { writeFile as writeSpaceFile }`) is found under its local name. The modules themselves are checked against the tree:
 * a `files/` module that holds a byte-placing primitive and is not in `PLACEMENT_MODULES` fails.
 *
 * Every call of such a name must sit inside a route handler (`async (req, res) =>`) or a tool's `async handle(` with an
 * `assertDestinationReachable(` call EARLIER in that same handler — not in a comment, not in the next handler, not after the write.
 * `moveFileCascade` may instead be guarded inside its own body, before its first irreversible step (the one cascade both move doors
 * share is one place to hold, and the test below holds it).
 *
 * ## What it concludes, and what it does not
 *
 * About every call site, in the door layers and the other non-`files/` code that imports a placement module, of what those modules
 * export. Not about `files/` itself: the check is at the doors, not inside `writeFile`, so the pipeline's and the extractors' writers
 * keep their own failure handling (plan D5). Floors guard the scan; the self-tests at the end run the rule over source written in
 * the test, so a scanner that stopped seeing handlers, or read a comment as a call, fails here and not silently.
 *
 * Run: node --test testing/standalone/every-door-that-places-bytes-checks-its-destination.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { readTrackedSources, REPO_ROOT, SERVER_CODE_ROOTS, SERVER_SOURCE_ROOT } from './_sources.mjs';
import { blankComments } from './_strip-comments.mjs';
import { argumentsOf, enclosingBlockAround, enclosingBlockMatching } from './_structural-window.mjs';
import { MOVE_CASCADE_STEPS, guardPrecedesIrreversibleSteps, moveCascadeAsksDestinationFirst } from './_cascade-order.mjs';

const SRC = SERVER_SOURCE_ROOT;
const GUARD = 'assertDestinationReachable';
/** The second guard of the move cascade: something already stands at the destination (`files/destination.ts`). */
const FREE_GUARD = 'assertDestinationFree';
/**
 * The callers of `moveStored`, which REPLACES what stands at its destination, each with why. A move never replaces anything, so no
 * path of `moveFile` or the cascade is here; a caller that replaces on purpose names its reason.
 */
const REPLACING_MOVE_CALLERS = Object.freeze({
  [`${SRC}/review/conflict-acts.ts`]: 'conflict resolution, keep-incoming only: it replaces the local copy with the incoming one, which is its purpose; keep-both with a rename and save-to-space place through placeIfFree and never replace (held call by call below)',
});
const DESTINATION_MODULE = `${SRC}/files/destination.ts`;

/** The modules whose exports can put bytes or a directory somewhere. A module in `files/` holding a placing primitive and absent here fails. */
const PLACEMENT_MODULES = Object.freeze(['files', 'store-file', 'chunks', 'stored-bytes', 'move-cascade', 'remove-tree']
  .map(m => `${SRC}/files/${m}.ts`));

/** What a placement module's own code does that puts bytes or a directory on disk. Read from the tree, so a new module holding one is found. */
const PRIMITIVE = () => /\b(?:writeStored|pipeToStored|moveStored|commitStaged|mkdirPrivate)\s*\(|\bfsp?\.(?:rename|mkdir|writeFile|copyFile)\s*\(/;

/**
 * Exports of the placement modules that do NOT place bytes or a directory at a caller's path, each with why. A name not here is
 * a placing callee. The reasons are claims about the callee, so they are what a reviewer reads, not a list to be kept short.
 */
const NOT_PLACING = Object.freeze({
  readFileWindow: 'reads', openStoredRead: 'reads', statStored: 'reads', isMissingPath: 'classifies an error',
  StoredFileUnreadable: 'an error class', getUploadReceived: 'reads the staged byte count', parseContentRange: 'parses a header',
  hashStagedChunks: 'reads staged chunks, writes nothing', discardStagedChunks: 'removes staged chunks', UploadPartsDoNotFit: 'an error class',
  dropIdleUploads: 'removes staged uploads that nobody continues', stagedUploadsRoot: 'names the folder of a space\'s staged uploads, writes nothing',
  deleteStoredIfPresent: 'removes bytes; a delete places nothing', recordStoredFile: 'records the row of bytes already placed by the caller',
  recordOfAKeptCopy: 'the step a placing runs to record the file it placed; the placing itself is placeIfFree\'s',
  recordKeptWhereItLies: 'records a copy at the name it has already; no file moves',
  peerBytesShadowed: 'a question about a tombstone, writes nothing',
  ensureSpaceFilesDir: 'creates a space\'s own root, a path the instance names, never a caller\'s',
  removeTree: 'removes a tree; a delete places nothing',
  bytesPresent: 'asks whether a path is there and writes nothing (the rename asks it of the directories it is about to move)',
  moveTree: 'moves a space\'s own directory to its renamed id, a path the instance names (the new id is validated by the rename), never a caller\'s destination',
});

/**
 * Source files whose placing calls are not a caller's destination, each with why. Each entry must still match a real site (a stale
 * exemption fails), and an entry names a FILE: a second placing door added to an exempt file is not seen, which is the cost of the
 * granularity and why the reasons are about the whole file.
 */
const EXEMPT = Object.freeze({
  [`${SRC}/api/spaces.ts`]: 'writes `_schema-backup-<timestamp>.json` at the space root, a name the instance builds, never a caller path',
  [`${SRC}/sync/file-sync.ts`]: 'a pulled arrival: a destination blocked by a local file is a sync conflict (decided there), not a refusal to a caller',
  [`${SRC}/extractor/conversation/write-extraction.ts`]: 'writes the extraction\'s own transcript paths, derived by the instance',
});

/**
 * Source files whose placing calls are held CALL BY CALL, not by the handler rule above: they place bytes at paths a caller chose, from a
 * function that is not itself a handler (`executeResolve`, called by two handlers), so "the guard earlier in the same handler" is the wrong
 * question for them. Each is checked by {@link conflictPlacementFindings}, over the source and again over source written in this test.
 * (`api/conflicts.ts` was in {@link EXEMPT} until bundle-113: "nothing there is a caller-chosen destination" was false for `rename` and
 * `targetSpaceId`, and the exemption hid a `moveStored` that replaced whatever stood there.)
 */
const CALL_LEVEL = Object.freeze({
  [`${SRC}/review/conflict-acts.ts`]: 'conflict resolution places the incoming copy where the CALLER chose (`rename`, `targetSpaceId`); each placement is held call by call (the describe below)',
});

/** Where a call's destination is in its arguments: the second of a two-path placement, the first of a directory creation. */
const DESTINATION_ARG = Object.freeze({ moveStored: 1, placeIfFree: 1, mkdir: 0, mkdirPrivate: 0 });

/**
 * Every placing call in `blanked` (comments already blanked): `{ name, at, line, dest }` where `dest` is the destination argument's text.
 * `fs.mkdir(` and `fsp.mkdir(` are `mkdir`. A declaration of the same name is not a call, and `moveStoredIfFree(` is another function.
 */
function placementsIn(blanked) {
  const out = [];
  for (const m of blanked.matchAll(/(?<![\w$.])(?<!\bfunction\s+)(?:fsp?\.)?(moveStored|placeIfFree|mkdirPrivate|mkdir)\s*\(/g)) {
    const open = m.index + m[0].length - 1;
    const args = argumentsOf(blanked, open, `${m[1]} call`);
    out.push({ name: m[1], at: m.index, line: lineOf(blanked, m.index), dest: args[DESTINATION_ARG[m[1]]] ?? '' });
  }
  return out;
}

/** The innermost `case '…': {` block `at` is in: its name and its text up to `at`, or null when it is in none. */
function caseBefore(blanked, at) {
  const block = enclosingBlockMatching(blanked, at, /\bcase\s+'[^']+'\s*:\s*\{$/, 'the case block of a placement');
  if (block === null) return null;
  const start = blanked.lastIndexOf(block, at);
  return { name: /\bcase\s+'([^']+)'/.exec(block)?.[1], text: blanked.slice(start, at) };
}

/**
 * What a placement can rely on having been done before it: the text of its own `case` up to it, and what its function did before its
 * `switch` — never another case's, because every case names its paths alike (`dstAbs`) and a binding in the case above would vouch for it.
 */
function doneBefore(blanked, at) {
  const head = blanked.slice(0, at);
  let start = 0;
  for (const m of head.matchAll(/^(?:export\s+)?(?:async\s+)?function\s|^\w+Router\.\w+\(|^(?:export\s+)?const\s+\w+\s*=\s*(?:async\s*)?\(/gm)) start = m.index;
  const fn = head.slice(start);
  const sw = fn.search(/\bswitch\s*\(/);
  return `${sw === -1 ? fn : fn.slice(0, sw)}\n${caseBefore(blanked, at)?.text ?? (sw === -1 ? '' : fn.slice(sw))}`;
}

/**
 * What is wrong with the placements of a conflict-resolution source — one string per finding, none when it is right:
 *
 *  1. **every conflict path is the sandbox's, checked:** no bare `resolveSafePath(` anywhere (it is lexical: a link on the way out of the
 *     space is followed), and each placing call's destination is a name bound earlier by `resolveSafePathChecked(` (a directory creation
 *     may instead be of a `spaceRoot(`: the instance names that path);
 *  2. **exactly one placement replaces:** `moveStored(` is called once, in `case 'keep-incoming'` — the one resolution whose purpose is to
 *     replace the local file;
 *  3. **every other placement is `placeIfFree`,** and EARLIER in its own case the destination was asked about twice:
 *     `assertDestinationReachable(` (does a file stand where a directory is needed) and `assertNothingStandsAt(` (does anything stand AT it).
 */
function conflictPlacementFindings(src) {
  const blanked = code(src);
  const found = [];
  for (const m of blanked.matchAll(/(?<![\w$.])resolveSafePath\s*\(/g)) found.push(`line ${lineOf(blanked, m.index)}: resolveSafePath( is lexical — a conflict path must go through resolveSafePathChecked(`);
  const placements = placementsIn(blanked);
  for (const p of placements) {
    const before = doneBefore(blanked, p.at);
    const named = [...new Set(p.dest.match(/[A-Za-z_$][\w$]*/g) ?? [])];
    const checked = named.some(id => new RegExp(`\\b${id}\\s*=\\s*await\\s+resolveSafePathChecked\\s*\\(`).test(before)
      || (p.name.startsWith('mkdir') && new RegExp(`\\b${id}\\s*=\\s*spaceRoot\\s*\\(`).test(before)));
    if (!checked) found.push(`line ${p.line}: ${p.name}(${p.dest.slice(0, 40)}) — its destination is not a name bound earlier by resolveSafePathChecked(`);
    if (p.name === 'moveStored' && caseBefore(blanked, p.at)?.name !== 'keep-incoming') {
      found.push(`line ${p.line}: moveStored( replaces what stands at its destination, and is outside case 'keep-incoming'`);
    }
    if (p.name === 'placeIfFree') {
      for (const guard of ['assertDestinationReachable', 'assertNothingStandsAt']) {
        if (!new RegExp(`\\b${guard}\\s*\\(`).test(before)) found.push(`line ${p.line}: placeIfFree( with no ${guard}( earlier in its case`);
      }
    }
  }
  const replacing = placements.filter(p => p.name === 'moveStored').length;
  if (replacing !== 1) found.push(`${replacing} calls of moveStored( (which replaces): exactly one is allowed, in keep-incoming`);
  return found;
}

/** Strip comments keeping line numbers, so a reported line is the original's. */
const code = (text) => blankComments(text);
const lineOf = (text, at) => text.slice(0, at).split('\n').length;

/** `import { a, type B, c as d } from '<rel>'` statements: the module they resolve to, and each value name as `{ name, local }`. */
function importsOf(file, blanked) {
  const out = [];
  for (const m of blanked.matchAll(/import\s*\{([^}]*)\}\s*from\s*'(\.{1,2}\/[^']+)'/g)) {
    const target = path.posix.join(path.posix.dirname(file), m[2]).replace(/\.js$/, '.ts');
    const names = m[1].split(',').map(s => s.trim()).filter(s => s && !/^type\s/.test(s)).map(s => {
      const [name, local] = s.split(/\s+as\s+/).map(x => x.trim());
      return { name, local: local ?? name };
    });
    out.push({ target, names });
  }
  return out;
}

/** The innermost route handler or tool `handle` containing `at`, as `{ start, text }`, or null. */
function handlerAt(blanked, at) {
  const OPENER = /\basync\s+handle\s*\(|\basync\s*\(\s*(?:req|request)\b/;
  const block = enclosingBlockMatching(blanked, at, OPENER, 'handlerAt');
  return block === null ? null : { start: blanked.indexOf(block), text: block };
}

/** Every call of `local` in `blanked`: where it is, and whether the handler around it asked the guard first. */
function sitesOf(blanked, local) {
  const sites = [];
  // a declaration of the same name (`function storeFile(`) is not a call: refused by the pattern itself, not by a window behind it
  for (const m of blanked.matchAll(new RegExp(`(?<![.\\w$])(?<!\\bfunction\\s+)${local}\\s*\\(`, 'g'))) {
    const h = handlerAt(blanked, m.index);
    // A guard EARLIER in the handler whose own block still contains the site: one inside an `if` or a `try` that closed before the
    // site (the chunked branch of an upload handler, say) says nothing about a write the single-request branch makes after it.
    const guarded = h !== null && [...blanked.slice(h.start, m.index).matchAll(new RegExp(`\\b${GUARD}\\s*\\(`, 'g'))].some(g => {
      const guardAt = h.start + g.index;
      const block = enclosingBlockAround(blanked, guardAt, 'guard block');
      const from = blanked.indexOf(block, h.start);
      return from >= 0 && from <= guardAt && m.index < from + block.length;
    });
    sites.push({ at: m.index, line: lineOf(blanked, m.index), inHandler: h !== null, guarded });
  }
  return sites;
}

/**
 * Whether `moveFileCascade` asks the guard before the call that reaches its first irreversible step. The steps are followed into the
 * functions the cascade calls (`_cascade-order.mjs`, which the other gate that holds this order asks too): they are not in its own
 * body, and a step no call reaches is a failure.
 */
const cascadeGuardsItself = moveCascadeAsksDestinationFirst;

const all = readTrackedSources(SERVER_CODE_ROOTS, { floor: 300 });
const nonFiles = all.filter(f => !f.file.startsWith(`${SRC}/files/`));
const text = (file) => all.find(f => f.file === file)?.text ?? (existsSync(path.join(REPO_ROOT, file)) ? readFileSync(path.join(REPO_ROOT, file), 'utf8') : null);

/** Every placing call site in the non-`files/` code: `{ file, name, local, line, inHandler, guarded }`. */
function placingSites() {
  const found = [];
  for (const { file, text: src } of nonFiles) {
    const blanked = code(src);
    for (const imp of importsOf(file, blanked)) {
      if (!PLACEMENT_MODULES.includes(imp.target)) continue;
      for (const { name, local } of imp.names) {
        if (name in NOT_PLACING) continue;
        const sites = sitesOf(blanked, local);
        found.push({ file, name, local, imported: true, sites });
      }
    }
  }
  return found;
}

describe('every door that places bytes or a directory checks its destination first', () => {
  it('the module that answers "can this destination be created" exists and exports the guard', () => {
    const src = text(DESTINATION_MODULE);
    assert.ok(src !== null, `${DESTINATION_MODULE} does not exist: the destination check has no home, so every door would spell its own`);
    assert.match(code(src), new RegExp(`export\\s+(?:async\\s+)?function\\s+${GUARD}\\b`), `${DESTINATION_MODULE} does not export ${GUARD}`);
  });

  it('the placement modules are the ones the tree says hold a byte-placing primitive', () => {
    const holders = all.filter(f => /^server\/src\/files\/[\w-]+\.ts$/.test(f.file) && PRIMITIVE().test(code(f.text))).map(f => f.file);
    assert.ok(holders.length >= 3, `only ${holders.length} files/ module(s) hold a placing primitive — the derivation is broken, not the code`);
    const missing = holders.filter(h => !PLACEMENT_MODULES.includes(h) && h !== DESTINATION_MODULE);
    assert.deepEqual(missing, [], `these files/ modules place bytes or a directory and are not in PLACEMENT_MODULES, so their callers are not scanned: ${missing}`);
    for (const m of PLACEMENT_MODULES) assert.ok(text(m) !== null, `${m} is in PLACEMENT_MODULES and does not exist — re-anchor this gate`);
  });

  it('the scan finds the doors: a floor, and the three files that hold them by name', () => {
    const found = placingSites();
    const doorSites = found.filter(f => !(f.file in EXEMPT) && !(f.file in CALL_LEVEL)).flatMap(f => f.sites.map(s => ({ ...s, file: f.file })));
    assert.ok(doorSites.length >= 6, `only ${doorSites.length} placing call site(s) outside the exempt files — the scan has stopped seeing the doors`);
    const files = new Set(doorSites.map(s => s.file));
    for (const door of [`${SRC}/api/files.ts`, `${SRC}/api/files-upload.ts`, `${SRC}/mcp/tools/file.ts`]) {
      assert.ok(files.has(door), `${door} holds route or tool handlers that place bytes and the scan found no call in it`);
    }
  });

  it('a placing function imported by a door and never called in it is a finding (passed by reference is not a check)', () => {
    const unseen = placingSites().filter(f => !(f.file in EXEMPT) && !(f.file in CALL_LEVEL) && f.sites.length === 0).map(f => `${f.file}: ${f.local}`);
    assert.deepEqual(unseen, [], `imported from a placement module and never called here, so no handler can have guarded it: ${unseen}`);
  });

  it('every placing call in a door is inside a handler that asked the destination guard first, or its file is exempt with a reason', () => {
    const cascade = cascadeGuardsItself(readFileSync(path.join(REPO_ROOT, `${SRC}/files/move-cascade.ts`), 'utf8'));
    const unguarded = [];
    for (const f of placingSites()) {
      if (f.file in EXEMPT || f.file in CALL_LEVEL) continue;
      for (const s of f.sites) {
        if (s.guarded) continue;
        if (f.name === 'moveFileCascade' && s.inHandler && cascade.guards) continue;
        unguarded.push(`${f.file}:${s.line}  ${f.local}(…)  ${s.inHandler ? `no ${GUARD}( earlier in its handler` : 'not inside a route handler or tool handle'}`);
      }
    }
    assert.deepEqual(unguarded, [], `a destination blocked by a file reaches the filesystem from these call sites (REST 500, MCP 400 with the data path):\n  ${unguarded.join('\n  ')}`);
  });

  it('the move cascade, which both move doors share, asks the guard before its first irreversible step', () => {
    const r = cascadeGuardsItself(readFileSync(path.join(REPO_ROOT, `${SRC}/files/move-cascade.ts`), 'utf8'));
    assert.ok(r.guards, `files/move-cascade.ts: ${r.why} — a refused destination must not leave a tombstone or a held job behind it`);
  });

  it('the move cascade also asks assertDestinationFree before its first irreversible step: a destination something stands at is refused before a tombstone, a hold or a byte', () => {
    const r = guardPrecedesIrreversibleSteps(readFileSync(path.join(REPO_ROOT, `${SRC}/files/move-cascade.ts`), 'utf8'),
      { entry: 'moveFileCascade', guard: FREE_GUARD, steps: MOVE_CASCADE_STEPS });
    assert.ok(r.guards, `files/move-cascade.ts: ${r.why} — a move onto an occupied destination must be refused before it writes anything`);
  });

  it('the guard on an occupied destination is exported by the destination module, beside the one on an unreachable one', () => {
    assert.match(code(text(DESTINATION_MODULE) ?? ''), new RegExp(`export\\s+(?:async\\s+)?function\\s+${FREE_GUARD}\\b`), `${DESTINATION_MODULE} does not export ${FREE_GUARD}`);
  });

  describe('a move places bytes by the step that never replaces; the one that replaces has named callers', () => {
    /** Every call of `name` in the tracked sources, not its declaration and not a comment: `{ file, line }`. */
    const callersOf = (name) => all.flatMap(f => {
      const blanked = code(f.text);
      return [...blanked.matchAll(new RegExp(`(?<![.\\w$])(?<!\\bfunction\\s+)${name}\\s*\\(`, 'g'))].map(m => ({ file: f.file, line: lineOf(blanked, m.index) }));
    });

    it('every caller of moveStored (which REPLACES) is named with its reason, and none is a move\'s own path', () => {
      const callers = callersOf('moveStored');
      assert.ok(callers.length >= 1, 'no caller of moveStored found: the scan has stopped seeing it, or the function is dead');
      const unnamed = callers.filter(c => !(c.file in REPLACING_MOVE_CALLERS)).map(c => `${c.file}:${c.line}`);
      assert.deepEqual(unnamed, [], `these call moveStored, which replaces whatever is at the destination. A move never replaces: use moveFile (moveStoredIfFree), or name the caller and its reason in REPLACING_MOVE_CALLERS:\n  ${unnamed.join('\n  ')}`);
      for (const f of ['files/files.ts', 'files/move-cascade.ts']) {
        assert.equal(callers.some(c => c.file === `${SRC}/${f}`), false, `${f} calls moveStored: a move would replace its destination`);
      }
      for (const [file, why] of Object.entries(REPLACING_MOVE_CALLERS)) {
        assert.ok(callers.some(c => c.file === file), `${file} is named as a caller of moveStored and does not call it: delete the row`);
        assert.ok(why.length > 30, `${file}: a reason that is not one`);
      }
    });

    it('moveStoredIfFree is called from the one function that turns its refusal into the caller\'s answer', () => {
      const callers = callersOf('moveStoredIfFree').map(c => c.file);
      assert.ok(callers.length >= 1, 'no caller of moveStoredIfFree found: the move places its bytes some other way');
      assert.deepEqual([...new Set(callers)], [`${SRC}/files/files.ts`], 'moveStoredIfFree is called outside files/files.ts (moveFile): its refusal is not turned into destination_exists there');
    });
  });

  describe('conflict resolution places the incoming copy only after the destination was checked, and replaces only in keep-incoming (Q-466)', () => {
    const CONFLICTS = `${SRC}/review/conflict-acts.ts`;

    it('the conflict acts (review/conflict-acts.ts, the resolution both doors run) are held call by call, and no longer exempt as a file: its destinations are the caller\'s', () => {
      assert.ok(CONFLICTS in CALL_LEVEL, `${CONFLICTS} is not held call by call`);
      assert.equal(CONFLICTS in EXEMPT, false,
        `${CONFLICTS} is exempt as a whole file: "nothing there is a caller-chosen destination" is false (rename, targetSpaceId), and the exemption hid a placement that replaced what stood there`);
    });

    it('the scan finds the placements: moveStored for keep-incoming, and the others it makes', () => {
      const src = text(CONFLICTS);
      assert.ok(src !== null, `${CONFLICTS} does not exist — re-anchor this gate`);
      const names = placementsIn(code(src)).map(p => p.name);
      assert.ok(names.length >= 3, `only ${names.length} placing call(s) found in ${CONFLICTS}: the scan has stopped seeing them`);
      assert.ok(names.includes('moveStored'), 'keep-incoming no longer replaces through moveStored, or the scan cannot see it');
    });

    it('every placement\'s destination was resolved through the checked resolve and asked about first, and exactly one placement replaces', () => {
      assert.deepEqual(conflictPlacementFindings(text(CONFLICTS) ?? ''), [],
        'a conflict resolution places bytes at a path nobody checked, or replaces outside keep-incoming');
    });

    it('the one replacing caller is keep-incoming, and its row says so (the old row said keep-both and save-to-space could clobber a name)', () => {
      const why = REPLACING_MOVE_CALLERS[CONFLICTS] ?? '';
      assert.match(why, /keep-incoming/, 'the row for conflicts.ts does not name keep-incoming as the replacing resolution');
      assert.doesNotMatch(why, /can clobber|Q-466/, 'the row still says another resolution can replace a name: that is the defect this gate holds shut');
    });

    describe('the scanner itself, over source written here', () => {
      const INCOMING = [
        '      const srcAbs = await resolveSafePathChecked(spaceId, doc.conflictPath);',
        '      const dstAbs = await resolveSafePathChecked(spaceId, doc.originalPath);',
        '      await mkdirPrivate(path.dirname(dstAbs));',
        '      await moveStored(srcAbs, dstAbs);',
      ].join('\n');
      const BOTH = [
        '      const srcAbs = await resolveSafePathChecked(spaceId, doc.conflictPath);',
        '      const dstAbs = await resolveSafePathChecked(spaceId, rename);',
        '      await assertDestinationReachable(spaceId, rename);',
        '      await assertNothingStandsAt(spaceId, rename);',
        '      await placeIfFree(srcAbs, dstAbs);',
      ].join('\n');
      const source = (both, incoming = INCOMING, pre = '') => `async function executeResolve(doc, spaceId, action, rename) {\n${pre}\n  switch (action) {\n`
        + `    case 'keep-incoming': {\n${incoming}\n      break;\n    }\n    case 'keep-both': {\n${both}\n      break;\n    }\n  }\n}\n`;

      it('the shape the design asks for has no finding', () => {
        assert.deepEqual(conflictPlacementFindings(source(BOTH)), []);
      });
      it('a lexical resolve is a finding, wherever it is', () => {
        const f = conflictPlacementFindings(source(BOTH.replace('resolveSafePathChecked', 'resolveSafePath')));
        assert.ok(f.some(x => /lexical/.test(x)), f.join('\n'));
      });
      it('a placement whose destination is not a checked name is a finding', () => {
        const f = conflictPlacementFindings(source(BOTH.replace('await resolveSafePathChecked(spaceId, rename)', 'path.join(root, rename)')));
        assert.ok(f.some(x => /not a name bound earlier by resolveSafePathChecked/.test(x)), f.join('\n'));
      });
      it('a destination bound only in ANOTHER case does not vouch for this one (every case calls its paths alike)', () => {
        const f = conflictPlacementFindings(source(BOTH.replace('const dstAbs = await resolveSafePathChecked(spaceId, rename);', 'const dstAbs = join(root, rename);')));
        assert.ok(f.some(x => /not a name bound earlier by resolveSafePathChecked/.test(x)), `the binding in keep-incoming vouched for keep-both: ${f.join('\n')}`);
      });
      it('a binding made before the switch is read, by every case', () => {
        const hoisted = 'const dstAbs = await resolveSafePathChecked(spaceId, rename);';
        const f = conflictPlacementFindings(source(BOTH.replace(/.*const dstAbs = await resolveSafePathChecked\(spaceId, rename\);\n/, ''), INCOMING, `  ${hoisted}`));
        assert.deepEqual(f, []);
      });
      it('moveStored outside keep-incoming is a finding, and so is a second one', () => {
        const f = conflictPlacementFindings(source(BOTH.replace('placeIfFree(srcAbs, dstAbs)', 'moveStored(srcAbs, dstAbs)')));
        assert.ok(f.some(x => /outside case 'keep-incoming'/.test(x)), f.join('\n'));
        assert.ok(f.some(x => /exactly one is allowed/.test(x)), f.join('\n'));
      });
      it('placeIfFree without either question asked first is a finding, naming the one missing', () => {
        const noFree = conflictPlacementFindings(source(BOTH.replace(/.*assertNothingStandsAt.*\n/, '')));
        assert.ok(noFree.some(x => /no assertNothingStandsAt\(/.test(x)) && !noFree.some(x => /no assertDestinationReachable\(/.test(x)), noFree.join('\n'));
        const noReach = conflictPlacementFindings(source(BOTH.replace(/.*assertDestinationReachable.*\n/, '')));
        assert.ok(noReach.some(x => /no assertDestinationReachable\(/.test(x)), noReach.join('\n'));
      });
      it('a question asked in another case is not asked here', () => {
        const asked = INCOMING.replace('await mkdirPrivate', 'await assertNothingStandsAt(spaceId, x);\n      await assertDestinationReachable(spaceId, x);\n      await mkdirPrivate');
        const f = conflictPlacementFindings(source(BOTH.replace(/.*assert(?:NothingStandsAt|DestinationReachable).*\n/g, ''), asked));
        assert.ok(f.some(x => /placeIfFree\( with no assert/.test(x)), `a guard in keep-incoming vouched for keep-both: ${f.join('\n')}`);
      });
      it('a directory creation of a space root is the instance\'s own path', () => {
        const withRoot = INCOMING.replace('await mkdirPrivate(path.dirname(dstAbs));', 'const dstRoot = spaceRoot(spaceId);\n      await fs.mkdir(dstRoot, { recursive: true });\n      await mkdirPrivate(path.dirname(dstAbs));');
        assert.deepEqual(conflictPlacementFindings(source(BOTH, withRoot)), []);
      });
      it('a call that is only mentioned in a comment is not a call', () => {
        const commented = BOTH.replace('      await placeIfFree', '      // await moveStored(srcAbs, dstAbs) used to be here\n      /* resolveSafePath(a, b) */\n      await placeIfFree');
        assert.deepEqual(conflictPlacementFindings(source(commented)), []);
      });
    });
  });

  it('every NOT_PLACING row still names something a door imports (a stale row is a decision nobody re-reads)', () => {
    const imported = new Set();
    for (const { file, text: src } of nonFiles) {
      for (const imp of importsOf(file, code(src))) if (PLACEMENT_MODULES.includes(imp.target)) for (const n of imp.names) imported.add(n.name);
    }
    const stale = Object.keys(NOT_PLACING).filter(n => !imported.has(n));
    assert.deepEqual(stale, [], `NOT_PLACING names that no source imports from a placement module any more: ${stale}`);
  });

  it('every exemption states its reason and still matches a real placing call (a stale exemption hides the next door in that file)', () => {
    const live = new Set(placingSites().filter(f => f.sites.length > 0).map(f => f.file));
    for (const [file, why] of Object.entries(EXEMPT)) {
      assert.ok(why.length > 30, `${file}: an exemption without a real reason`);
      assert.ok(live.has(file), `${file} is exempt but holds no placing call any more — delete the row, or the exemption now covers a door nobody has seen`);
    }
  });

  describe('the scanner itself, over source written here', () => {
    const door = (body) => `import { storeFile as put } from '../files/store-file.js';\nrouter.post('/x', async (req, res) => {\n${body}\n});\nrouter.get('/y', async (req, res) => {\n  res.json({});\n});\n`;
    const verdict = (src) => sitesOf(code(src), 'put').map(s => s.guarded);

    it('a call after the guard, in the same handler, is guarded — through an alias', () => {
      assert.deepEqual(verdict(door(`  await ${GUARD}(spaceId, abs);\n  await put(spaceId, p, bytes);`)), [true]);
    });
    it('a call BEFORE the guard is not', () => {
      assert.deepEqual(verdict(door(`  await put(spaceId, p, bytes);\n  await ${GUARD}(spaceId, abs);`)), [false]);
    });
    it('a guard inside a branch that closed before the call does not cover a call after it (chunked branch, then the single write)', () => {
      const branch = `  if (range) {\n    await ${GUARD}(spaceId, abs);\n    await put(spaceId, p, chunk);\n  }\n  await put(spaceId, p, bytes);`;
      assert.deepEqual(verdict(door(branch)), [true, false]);
    });
    it('a guard at the top of the handler covers a call in a nested branch', () => {
      assert.deepEqual(verdict(door(`  await ${GUARD}(spaceId, abs);\n  if (range) {\n    try {\n      await put(spaceId, p, bytes);\n    } catch (e) { throw e; }\n  }`)), [true]);
    });
    it('a guard in ANOTHER handler does not cover it', () => {
      const src = door('  await put(spaceId, p, bytes);').replace("res.json({});", `await ${GUARD}(spaceId, abs); res.json({});`);
      assert.deepEqual(verdict(src), [false]);
    });
    it('a guard that is only mentioned in a comment is not a guard', () => {
      assert.deepEqual(verdict(door(`  // ${GUARD}(spaceId, abs) is called by the caller\n  /* ${GUARD}(x) */\n  await put(spaceId, p, bytes);`)), [false]);
    });
    it('a call outside any handler is reported as such', () => {
      const sites = sitesOf(code(`import { storeFile as put } from '../files/store-file.js';\nexport async function helper() { await put(a, b, c); }\n`), 'put');
      assert.deepEqual(sites.map(s => s.inHandler), [false]);
    });
    it('a tool handle counts as a handler', () => {
      const src = `export const t = {\n  name: 'x',\n  async handle(ctx) {\n    await ${GUARD}(a, b);\n    await put(a, b, c);\n  },\n};\n`;
      assert.deepEqual(verdict(src), [true]);
    });
    // The cascade as it is shaped: the steps are in a function it calls, and a branch that finishes a begun move reaches them unguarded.
    const STEPS = 'holdJobsForMove(a);\n  await withPendingTombstones(a);\n  await actUnderPendingTombstones(a, async () => { await moveFile(a, b, c); });';
    const cascade = (inside, helperBody = STEPS) => 'async function beginMove(a, b, c) {\n  await ' + helperBody + '\n}\n'
      + 'async function finishBegun(a) {\n  await holdJobsForMove(a);\n}\n'
      + 'export async function moveFileCascade(a, b, c) {\n  if (!present) {\n    await finishBegun(a);\n  } else {\n' + inside + '\n  }\n}\n';
    const guard = '    await ' + GUARD + '(a, b);\n';
    const begin = '    await beginMove(a, b, c);';

    it('the cascade check follows the call: the guard before the call that holds the steps passes, and the sibling finishing branch is another path', () => {
      const r = cascadeGuardsItself(cascade(guard + begin));
      assert.equal(r.guards, true, r.why);
      assert.deepEqual([...r.reached].sort(), [...MOVE_CASCADE_STEPS].sort(), 'it did not follow beginMove to the steps it holds');
    });
    it('the cascade check reads order: the guard AFTER the call that holds the steps fails, naming the call', () => {
      const r = cascadeGuardsItself(cascade(begin + '\n' + guard));
      assert.equal(r.guards, false);
      assert.match(r.why, /comes after beginMove/);
    });
    it('the cascade check reads order for a step called directly, as before', () => {
      const r = cascadeGuardsItself(cascade('    await moveFile(a, b, c);\n' + guard + begin));
      assert.equal(r.guards, false);
      assert.match(r.why, /comes after moveFile/);
    });
    it('a step that nothing after the guard reaches is a failure, not a pass', () => {
      const r = cascadeGuardsItself(cascade(guard + begin, 'moveFile(a, b, c);'));
      assert.equal(r.guards, false, 'a cascade whose callee no longer holds the tombstone steps was read as ordered');
      assert.match(r.why, /reaches .*withPendingTombstones/);
    });
    it('a cascade that never asks the guard fails', () => {
      assert.equal(cascadeGuardsItself(cascade(begin)).guards, false);
    });
    it('the second guard is held the same way: before the call that holds the steps it passes, after it or absent it fails', () => {
      const free = '    await ' + FREE_GUARD + '(a, b, c);\n';
      const ask = (src) => guardPrecedesIrreversibleSteps(src, { entry: 'moveFileCascade', guard: FREE_GUARD, steps: MOVE_CASCADE_STEPS });
      assert.equal(ask(cascade(guard + free + begin)).guards, true);
      assert.equal(ask(cascade(guard + begin + '\n' + free)).guards, false, 'assertDestinationFree after the call that holds the steps was read as ordered');
      assert.equal(ask(cascade(guard + begin)).guards, false, 'a cascade that never asks assertDestinationFree passed');
    });
  });
});
