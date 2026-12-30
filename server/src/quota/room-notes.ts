/**
 * What an answer says of the room that is left, collected while the request runs (Q-982).
 *
 * ## What it prevents
 *
 * A warning that five doors give and thirty do not. Each door asked for itself whether a soft limit was passed; most never did, and the ones that did
 * said it in three ways. Now the question for room notes it (`quota/space-room.ts`), and whoever answers a request puts it on: one middleware on REST
 * (`api/say-room-left.ts`) and the one entry of every tool call on MCP (`mcp/call-tool.ts`).
 *
 * A note has a key, one for each limit: an operation of many writes says a limit once, with the last figure. Work that a request started and did not
 * wait for may note something after the answer is out; nobody reads it.
 *
 * It imports nothing of the server, so every module may note.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

const collecting = new AsyncLocalStorage<Map<string, string>>();

/** Run `run` and collect what is noted while it does; the function it is handed gives the notes so far. */
export function collectRoomNotes<T>(run: (notes: () => Iterable<string>) => T): T {
  const notes = new Map<string, string>();
  return collecting.run(notes, () => run(() => notes.values()));
}

/** Does anybody collect? For a caller whose note would cost something. */
export const collectingRoomNotes = (): boolean => collecting.getStore() !== undefined;

/** Note `sentence` for the answer that is being made, in the place of an earlier one with this `key`. Without an answer it is nobody's. */
export function noteRoom(key: string, sentence: string): void { collecting.getStore()?.set(key, sentence); }

/** The fields an answer gets for its notes, the same on every door; none without a note. */
export function storageWarningFields(notes: Iterable<string>): { storageWarning?: true; storageWarningText?: string } {
  const text = [...notes].join(' ');
  return text === '' ? {} : { storageWarning: true, storageWarningText: text };
}
