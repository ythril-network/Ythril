/**
 * Hold a file act's own removal step at two moments: before it has removed anything, and after it has removed the first few files.
 *
 * What it prevents: a test that writes the act's notes by hand and removes files itself proves nothing about the act. Here the real delete runs,
 * and only the step that takes the tree (`fsp.rm` on one directory) is slowed down, as a large folder or a slow disk slows it. Used by the test
 * and by the child process that is ended in the middle of a delete, so both stop the act at the same place.
 *
 * `atStart` and `afterSome` resolve when the act has reached the moment; `goOn()` lets it leave the one it stands at. `restore()` puts the real
 * `rm` back and lets go of everything that is still held, so a failed case leaves no act hanging.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

const latch = () => { let open; const opened = new Promise(r => { open = r; }); return { opened, open }; };

export function holdRemovalOf(target, { unlinks }) {
  const real = fsp.rm;
  const start = latch(), some = latch(), leaveStart = latch(), leaveSome = latch();
  const gone = [];
  fsp.rm = async function heldRemoval(p, ...rest) {
    if (path.resolve(String(p)) !== path.resolve(target)) return real.call(fsp, p, ...rest);
    start.open();
    await leaveStart.opened;
    const files = fs.readdirSync(target, { recursive: true }).map(f => path.join(target, String(f))).filter(f => fs.statSync(f).isFile()).sort();
    for (const f of files.slice(0, unlinks)) { fs.unlinkSync(f); gone.push(f); }
    some.open();
    await leaveSome.opened;
    return real.call(fsp, p, ...rest);
  };
  return {
    atStart: start.opened, afterSome: some.opened, gone,
    goOn() { if (gone.length === 0) leaveStart.open(); else leaveSome.open(); },
    restore() { fsp.rm = real; leaveStart.open(); leaveSome.open(); },
  };
}
