/**
 * Which key belongs to a text field, and which key goes to search (bundle-441, Q-1082 and Q-1085; design 5.1, guard G5, vet g3 S10).
 *
 * `core/text-field.ts` holds the one text-field test the Graph tab's reducer and the Data model scene both read (it was written twice, and the
 * scene's copy counted a checkbox as a text field), plus the two search keys: "/" alone, which focuses search from the cloud, and Ctrl+F or
 * Cmd+F, which bundle-431's Data model search takes. "/" typed into a text field is that field's character, never a jump to search.
 */
import { describe, expect, it } from 'vitest';
import { isFindKey, isSearchKey, isTextField, keyIsFor, type KeyTarget } from './text-field';
import { isTextField as selectionIsTextField } from './graph-cloud/selection';

const CANVAS: KeyTarget = { tagName: 'CANVAS' };
const BUTTON: KeyTarget = { tagName: 'BUTTON' };
const NO_MODS = { ctrlKey: false, metaKey: false, altKey: false };

describe('isTextField', () => {
  const typed = ['text', 'search', 'email', 'url', 'tel', 'password', 'number', 'date', 'datetime-local', 'month', 'week', 'time'];
  const untyped = ['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file', 'image'];

  it.each(typed)('an input of type %s is a text field', (type) => {
    expect(isTextField({ tagName: 'INPUT', type })).toBe(true);
  });

  it.each(untyped)('an input of type %s is not a text field', (type) => {
    expect(isTextField({ tagName: 'INPUT', type })).toBe(false);
  });

  it('a textarea, a select, an editable element and an input with no type are text fields; a canvas, a button and nothing are not', () => {
    expect(isTextField({ tagName: 'TEXTAREA' })).toBe(true);
    expect(isTextField({ tagName: 'SELECT' })).toBe(true);
    expect(isTextField({ tagName: 'DIV', isContentEditable: true })).toBe(true);
    expect(isTextField({ tagName: 'input' })).toBe(true);
    expect(isTextField(CANVAS)).toBe(false);
    expect(isTextField(BUTTON)).toBe(false);
    expect(isTextField(null)).toBe(false);
  });

  it('a real checkbox element is not a text field and a real text input is', () => {
    const box = document.createElement('input');
    box.type = 'checkbox';
    expect(isTextField(box)).toBe(false);
    expect(isTextField(document.createElement('input'))).toBe(true);
  });

  it('the selection reducer reads the same function, so the two sites cannot drift apart again', () => {
    expect(selectionIsTextField).toBe(isTextField);
  });
});

describe('isSearchKey (G5)', () => {
  it('is true for "/" alone, from the canvas or a button', () => {
    expect(isSearchKey({ key: '/', ...NO_MODS, target: CANVAS })).toBe(true);
    expect(isSearchKey({ key: '/', ...NO_MODS, target: BUTTON })).toBe(true);
    expect(isSearchKey({ key: '/', ...NO_MODS, target: null })).toBe(true);
  });

  it('is false for "/" with a modifier', () => {
    expect(isSearchKey({ key: '/', ...NO_MODS, ctrlKey: true, target: CANVAS })).toBe(false);
    expect(isSearchKey({ key: '/', ...NO_MODS, metaKey: true, target: CANVAS })).toBe(false);
    expect(isSearchKey({ key: '/', ...NO_MODS, altKey: true, target: CANVAS })).toBe(false);
  });

  it('is false for "/" typed into a text field, where the same key from the canvas is true', () => {
    expect(isSearchKey({ key: '/', ...NO_MODS, target: { tagName: 'INPUT', type: 'search' } })).toBe(false);
    expect(isSearchKey({ key: '/', ...NO_MODS, target: { tagName: 'TEXTAREA' } })).toBe(false);
    expect(isSearchKey({ key: '/', ...NO_MODS, target: { tagName: 'DIV', isContentEditable: true } })).toBe(false);
    expect(isSearchKey({ key: '/', ...NO_MODS, target: CANVAS })).toBe(true);
  });

  it('is true from a checkbox, which takes no typed text', () => {
    expect(isSearchKey({ key: '/', ...NO_MODS, target: { tagName: 'INPUT', type: 'checkbox' } })).toBe(true);
  });

  it('is false for every other key', () => {
    for (const key of ['?', 'f', 'Enter', 'Escape', '0', 'Slash']) expect(isSearchKey({ key, ...NO_MODS, target: CANVAS }), key).toBe(false);
  });
});

describe('keyIsFor (Q-1121)', () => {
  /** Whether Escape is for a part of the page that has a button and a field, with a button beside it, sent to what holds the focus, as a browser does. */
  function asked(focus: string | null, taken = false): boolean | null {
    const page = document.createElement('main');
    page.innerHTML = '<section><button></button><input type="text"></section><button class="outside"></button>';
    document.body.appendChild(page);
    const root = page.querySelector('section')!;
    let answer: boolean | null = null;
    const listen = (e: KeyboardEvent): void => { answer = keyIsFor(e, root); };
    document.addEventListener('keydown', listen);
    if (taken) page.addEventListener('keydown', (e) => e.preventDefault());
    if (focus) page.querySelector<HTMLElement>(focus)!.focus();
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    document.removeEventListener('keydown', listen);
    page.remove();
    return answer;
  }

  it('is true for a key pressed in that part of the page, and for one pressed while nothing holds the focus', () => {
    expect([asked('section button'), asked(null)]).toEqual([true, true]);
  });

  it('is false for a key pressed elsewhere, one sent to a field of that part, and one an earlier listener took', () => {
    expect([asked('.outside'), asked('input'), asked('section button', true)]).toEqual([false, false, false]);
  });
});

describe('isFindKey (vet g3 S10)', () => {
  it('is true for Ctrl+F and Cmd+F, in either case of the letter', () => {
    expect(isFindKey({ key: 'f', ...NO_MODS, ctrlKey: true, target: CANVAS })).toBe(true);
    expect(isFindKey({ key: 'F', ...NO_MODS, metaKey: true, target: CANVAS })).toBe(true);
  });

  it('is false for F alone, for Alt+F, and for "/"', () => {
    expect(isFindKey({ key: 'f', ...NO_MODS, target: CANVAS })).toBe(false);
    expect(isFindKey({ key: 'f', ...NO_MODS, altKey: true, target: CANVAS })).toBe(false);
    expect(isFindKey({ key: '/', ...NO_MODS, target: CANVAS })).toBe(false);
  });
});
