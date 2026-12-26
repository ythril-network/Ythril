/**
 * Which key belongs to a text field, and which key asks for search (bundle-441, Q-1082 and Q-1085; guard G5).
 *
 * ## What it answers
 *
 * - `isTextField(target)`: whether a key sent to `target` is that element's own: a text-like input, a textarea, a select or an editable element.
 * - `isSearchKey(event)`: "/" alone, from anything but a text field: the key that moves the focus to a tab's search.
 * - `isFindKey(event)`: Ctrl+F or Cmd+F, the find key a tab's search may take over.
 * - `keyIsFor(event, root)`: whether a key heard on the document is for one part of the page, which the focus stands in or which it left to nothing.
 *
 * ## What it prevents
 *
 * Two copies of the text-field test drifting apart: the Graph tab's selection reducer and the Data model scene both read this one (the scene's
 * inline copy counted a checkbox as a text field, so a focused checkbox swallowed the camera keys). And a "/" typed into a field jumping to
 * search: the field's character is the field's, so `isSearchKey` is false for a text-field target, and no caller can forget to ask.
 */

/** What a key went to: an element's tag name, whether its text is editable, and for an input its `type` (absent is `text`). */
export interface KeyTarget {
  readonly tagName: string;
  readonly isContentEditable?: boolean;
  readonly type?: string;
}

/** A key press as the search keys read it: the key, the modifiers that make it another key, and the element it went to. */
export interface SearchKeyEvent {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly target: KeyTarget | null;
}

/** The elements whose keys are their own (a typed value, an open list). */
const TEXT_FIELD_TAGS: ReadonlySet<string> = new Set(['TEXTAREA', 'SELECT']);
/** The input types that take typed text or a typed date or time; a checkbox, a radio, a button or a slider takes none. */
const TEXT_INPUT_TYPES: ReadonlySet<string> = new Set(['text', 'search', 'email', 'url', 'tel', 'password', 'number', 'date', 'datetime-local', 'month', 'week', 'time']);
/** The key that focuses search. */
const SEARCH_KEY = '/';
/** The letter that, with Ctrl or Cmd, is the find key. */
const FIND_LETTER = 'f';

/** Whether a key sent to `target` belongs to a text field: a text-like input, a textarea, a select or an editable element. */
export function isTextField(target: KeyTarget | null): boolean {
  if (!target) return false;
  const tag = target.tagName.toUpperCase();
  if (tag === 'INPUT') return TEXT_INPUT_TYPES.has((target.type || 'text').toLowerCase());
  return TEXT_FIELD_TAGS.has(tag) || target.isContentEditable === true;
}

/**
 * Whether `e`, heard on the document, is for the part of the page `root`: the focus stands in it, or on nothing, as after a click on plain text. A
 * key that a field took (a search's Escape that emptied it) or that was sent to a field is the field's, wherever the focus stands.
 */
export function keyIsFor(e: KeyboardEvent, root: Element): boolean {
  const focused = document.activeElement;
  if (focused && focused !== document.body && !root.contains(focused)) return false;
  return !isTextField(focused) && !e.defaultPrevented && !(e.target instanceof HTMLElement && isTextField(e.target));
}

/** Whether `e` asks for search: "/" with no Ctrl, Cmd or Alt, sent to anything but a text field. */
export function isSearchKey(e: SearchKeyEvent): boolean {
  return e.key === SEARCH_KEY && !e.ctrlKey && !e.metaKey && !e.altKey && !isTextField(e.target);
}

/** Whether `e` is the find key: Ctrl+F or Cmd+F, without Alt, in either case of the letter. */
export function isFindKey(e: SearchKeyEvent): boolean {
  return (e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === FIND_LETTER;
}
