/**
 * Pure formatting helpers shared across the brain page — the shell, the record drawer, and the tab
 * components. No Angular, no `this`, no injection: extracted from BrainComponent (A17.9b) so every
 * owner can import them rather than reach back into the shell.
 */
import { chronoDateKind } from '../../core/chrono-date';

/** An ISO timestamp as a local `YYYY-MM-DDTHH:mm` string for a `datetime-local` input; '' if invalid. */
export function toLocalDatetime(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const pad = (n: number) => n.toString().padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * The stored date of a chrono entry as an editor's field holds it: a whole day as the day, a moment to the minute in the reader's zone, and '' for
 * no date and for a text without one clear meaning, which no date input can show.
 */
export function chronoFieldOf(stored: string | undefined): string {
  const kind = stored ? chronoDateKind(stored) : 'unclear';
  return !stored || kind === 'unclear' ? '' : kind === 'day' ? stored : toLocalDatetime(stored);
}

/** Whether such a field holds a whole day: a time has its clock behind a `T`. */
export function isWholeDayField(field: string): boolean {
  return field !== '' && !field.includes('T');
}

/** What a filled field sends: a whole day as that day, a time as the moment it names. */
export function chronoDateOf(field: string): string {
  return isWholeDayField(field) ? field : new Date(field).toISOString();
}

// `fmtApiError` lived here. A refusal is worded by ONE module now (`core/refusal-text.ts`: `describeRefusal` for a view with
// rows, `refusalText` for a string), in the viewer's language; nothing here builds an English sentence from an error body.
