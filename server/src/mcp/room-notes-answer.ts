/**
 * Put what the question for room noted (`quota/room-notes.ts`) on the outcome of a tool call: a text line for a caller that reads only the text, and in
 * `structuredContent` the two fields a REST answer carries (`api/say-room-left.ts`). `POST /api/<tool>` answers the same outcome.
 *
 * A refusal gets neither: it says its own limit. A success without `structuredContent` gets the line only, because the two fields alone would stand in
 * the place of its answer for a client that reads that half.
 */
import { storageWarningFields } from '../quota/room-notes.js';
import type { ToolResult } from './tools/types.js';

export function withRoomNotes<T extends { result: ToolResult }>(outcome: T, notes: Iterable<string>): T {
  const { result } = outcome;
  const fields = storageWarningFields(notes);
  if (fields.storageWarningText === undefined || !result || result.isError) return outcome;
  const line = `⚠️ Storage warning: ${fields.storageWarningText}`;
  const last = result.content.length - 1;
  const content = last < 0 ? [{ type: 'text' as const, text: line }] : result.content.map((c, i) => (i === last ? { ...c, text: `${c.text}\n${line}` } : c));
  return { ...outcome, result: { ...result, content, ...(result.structuredContent ? { structuredContent: { ...result.structuredContent, ...fields } } : {}) } };
}
