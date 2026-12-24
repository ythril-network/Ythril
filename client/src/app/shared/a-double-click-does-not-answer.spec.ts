/**
 * The second click of a double click never answers the dialog that the first one opened (Q-1156).
 *
 * ## What went wrong
 *
 * A dialog opens between the two clicks, so the second one lands on whatever has come under the pointer. On the dimmed background it closed
 * the question at once, so a person who double-clicks a file saw nothing happen; on "Discard changes" it would have dropped their text.
 *
 * ## The rule
 *
 * For every kind of dialog the app opens: a click that continues the opening one (its `detail`, the browser's count of clicks in a row, is
 * above 1) does nothing, on the background and on a button. The next click of its own is taken as always.
 */
import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ConfirmDialogService } from '../core/confirm-dialog.service';
import { RetypeConfirmService } from '../core/retype-confirm.service';
import { stripComments } from '../testing/strip-comments';
import { CLIENT_ROOT, trackedAppSources } from '../testing/tracked-sources';
import { getTranslocoModule } from '../testing/transloco-testing';
import { ModalDirective } from './modal.directive';

@Component({
  standalone: true,
  imports: [ModalDirective],
  template: `
    @if (open()) {
      <div class="backdrop">
        <div class="panel" [appModal]="'Test'" appModalCloseOnBackdrop (dismiss)="open.set(false)">
          <button (click)="open.set(false)">yes</button>
        </div>
      </div>
    }
  `,
})
class DrawnByItsPage { readonly open = signal(true); }

/** Every kind of dialog the app has: how it opens, and where its panel and its background are. */
const KINDS = [
  {
    kind: 'the confirm question', panel: 'app-confirm-dialog', background: '.cdk-overlay-backdrop',
    open: () => { void TestBed.inject(ConfirmDialogService).confirm({ title: 't', message: 'm', danger: true }); },
  },
  {
    kind: 'the question of a type change', panel: 'app-retype-confirm-dialog', background: '.cdk-overlay-backdrop',
    open: () => { void TestBed.inject(RetypeConfirmService).confirm([{ key: 'colour', value: 'red' }]); },
  },
  {
    kind: 'a dialog drawn by its page', panel: '.panel', background: '.backdrop',
    open: () => {
      const page = TestBed.createComponent(DrawnByItsPage);
      document.body.appendChild(page.nativeElement);
      page.detectChanges();
    },
  },
];

const settle = async (): Promise<void> => {
  TestBed.tick();
  await new Promise<void>(r => setTimeout(r, 0));
  TestBed.tick();
};
const found = (selector: string): Element => {
  const el = document.querySelector(selector);
  if (!el) throw new Error(`no ${selector} on the page`);
  return el;
};
/** A click as the browser sends it: `inARow` is 1 for a click of its own, 2 for the second of a double click. */
const click = async (target: Element, inARow: number): Promise<void> => {
  target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: inARow }));
  await settle();
};

beforeEach(() => {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({ imports: [DrawnByItsPage, getTranslocoModule()] });
});
afterEach(() => { TestBed.resetTestingModule(); document.querySelectorAll('.cdk-overlay-container, .backdrop').forEach(e => e.remove()); });

describe.each(KINDS)('$kind', ({ open, panel, background }) => {
  const isOpen = () => document.querySelector(panel) !== null;

  it.each([['background', background], ['button', `${panel} button`]])('is answered on its %s by a click of its own, not by the rest of the opening one', async (_where, target) => {
    open();
    await settle();
    await click(found(target), 2);
    expect(isOpen(), 'after the second of a double click').toBe(true);
    await click(found(target), 1);
    expect(isOpen(), 'after a click of its own').toBe(false);
  });

  it.each([
    // The browser counts a click made a moment later, or at another place, as the first of a new row.
    ['a click made on purpose', 1],
    // Enter and Space on a button reach the page as a click with a count of 0.
    ['Enter or Space', 0],
  ])('is answered at once by %s, also right after the ignored one', async (_by, inARow) => {
    for (const ignoredFirst of [false, true]) {
      open();
      await settle();
      if (ignoredFirst) await click(found(`${panel} button`), 2);
      expect(isOpen()).toBe(true);
      await click(found(`${panel} button`), inARow);
      expect(isOpen(), ignoredFirst ? 'after an ignored click' : 'as the first thing').toBe(false);
    }
  });

  it('takes Escape at once, and swallows no click of the page after it', async () => {
    open();
    await settle();
    // The overlay reads the key's code, the hand-drawn dialog its name.
    found(panel).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
    await settle();
    expect(isOpen()).toBe(false);
    let heard = 0;
    const button = document.body.appendChild(document.createElement('button'));
    button.addEventListener('click', () => heard++);
    await click(button, 2);
    button.remove();
    expect(heard).toBe(1);
  });
});

it('every door that opens a dialog holds the rule', () => {
  const doors = trackedAppSources()
    .map(file => ({ file, code: stripComments(readFileSync(resolve(CLIENT_ROOT, file), 'utf8')) }))
    .filter(({ code }) => /\binject\(\s*(Dialog|FocusTrapFactory)\s*\)/.test(code));
  expect(doors.length, 'the doors were found').toBeGreaterThanOrEqual(KINDS.length);
  expect(doors.filter(({ code }) => !/\bignoreRestOfOpeningClick\(/.test(code)).map(d => d.file)).toEqual([]);
});
