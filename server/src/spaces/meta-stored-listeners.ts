/**
 * "A space's meta was stored: whoever asked to follow that, now runs" - the one place a follower of a meta write registers, so the writer needs to import none.
 *
 * ## What it prevents
 *
 * `updateSpace` (`spaces/spaces.ts`) is the one writer of `space.meta`, and a follower of that write (the converted-quantity sweep, `brain/converted-sweep.ts`)
 * reads the config, the walk helpers and the write gate - every one of which imports back into the writer. A writer that imports its follower, statically or
 * by `import()`, puts the follower in the writer's import cycle (`check-i-architecture-dependency-direction` counts both), and the cycle ceiling, which only
 * goes down, would have to rise for a module that is not part of the cycle by nature. Here the writer announces and the follower registers from the wiring
 * (`bootstrap.ts`), so the edge runs from the wiring to the follower and to this leaf, and never from the writer to the follower.
 *
 * ## What is inside so no caller drops it
 *
 * A listener that throws is isolated from the writer and from the other listeners: a follower's failure never undoes a meta write that already landed.
 * A leaf: it imports nothing, so a module that announces pulls nothing in with it.
 */

/** What a follower is told: the space whose meta was just stored. */
export type MetaStoredListener = (spaceId: string) => void;

const listeners: MetaStoredListener[] = [];

/** Register `listener` to run after every stored meta write of any space. Registered once, at the wiring; never removed. */
export function onSpaceMetaStored(listener: MetaStoredListener): void {
  listeners.push(listener);
}

/** Tell every registered follower that `spaceId`'s meta was stored. Never throws: a follower's failure is its own. */
export function announceSpaceMetaStored(spaceId: string): void {
  for (const listener of listeners) {
    try { listener(spaceId); } catch { /* the follower reports its own failures; the write that announced is done */ }
  }
}
