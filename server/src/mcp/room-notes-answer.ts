/**
 * Put what the question for room noted (`quota/room-notes.ts`) on the outcome of a tool call: a text item for a caller that reads only the text, and in
 * `structuredContent` the two fields a REST answer carries (`api/say-room-left.ts`). `POST /api/<tool>` answers the same outcome.
 *
 * The text is an item of its own at the end. The one before it may be JSON that a caller parses, and a line behind it would spoil that.
 *
 * A refusal gets neither: it says its own limit. A success without `structuredContent` gets the line only, because the two fields alone would stand in
 * the place of its answer for a client that reads that half.
 *
 * It only adds: what the call answered, its status and its rows of unknown fields stay as they were.
 */
import { collectRoomNotes, storageWarningFields } from '../quota/room-notes.js';
import type { ToolResult } from './tools/types.js';

/** Run the call and answer what it answers, with what was noted while it ran. */
export function withRoomNotes<T extends { result: ToolResult }>(call: () => Promise<T>): Promise<T> {
  return collectRoomNotes(async (notes) => noted(await call(), notes()));
}

function noted<T extends { result: ToolResult }>(outcome: T, notes: Iterable<string>): T {
  const { result } = outcome;
  const fields = storageWarningFields(notes);
  if (fields.storageWarningText === undefined || !result || result.isError) return outcome;
  const content = [...result.content, { type: 'text' as const, text: `⚠️ Storage warning: ${fields.storageWarningText}` }];
  return { ...outcome, result: { ...result, content, ...(result.structuredContent ? { structuredContent: { ...result.structuredContent, ...fields } } : {}) } };
}
