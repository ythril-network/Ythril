/**
 * The phone fold of the Graph tab's bar (Q-1080): on a phone the bar's controls fold behind one button; elsewhere they always show and the
 * button is not drawn (bundle-441: moved out of `GraphCloudComponent`, which the code-size ratchet holds at its limit).
 *
 * ## What it prevents
 *
 * - The keyboard dropped to the page: a control pressed in the open fold, Escape from it, and Whole cloud each close the fold and put the
 *   focus on the fold's button, since the control that held it is hidden with the fold.
 * - A menu's choice taken as the fold's: All, None and a checkbox inside a menu leave the fold open with the menu (design section 2), and an
 *   Escape a control inside already took (an open menu's) is that control's.
 * - A fold that swallows the pick's Escape after the window widened past the phone's width, where its button is gone: it closes then.
 */
import { signal } from '@angular/core';

export class ToolsFold {
  /** Open while the folded controls show; only a phone draws the button that opens it. */
  readonly open = signal(false);

  /** `button` answers the fold's button while it is drawn. */
  constructor(private readonly button: () => HTMLElement | undefined) {}

  toggle(): void { this.open.set(!this.open()); }

  /** Close an open fold and put the focus on its button; nothing when it is closed. */
  closeToButton(): void {
    if (!this.open()) return;
    this.open.set(false);
    this.button()?.focus();
  }

  /** A click in the fold: a control's press closes it, a click on its ground or inside a menu does not. */
  onClick(e: MouseEvent): void {
    if (!(e.target instanceof Element && e.target.closest('button')) || e.target.closest('app-view-bar-menu')) return;
    this.closeToButton();
  }

  /** Escape from the open fold, or its button: the key is the fold's (default prevented), so it does not also clear the pick. */
  onKey(e: KeyboardEvent): void {
    if (e.key !== 'Escape' || !this.open() || e.defaultPrevented) return;
    e.preventDefault();
    this.closeToButton();
  }

  /** Close the fold when `query` (the phone's width) stops matching; answers the function that stops watching. `run` re-enters Angular. */
  watchWidth(query: string, run: (fn: () => void) => void): () => void {
    const phone = typeof matchMedia === 'function' ? matchMedia(query) : null;
    if (!phone) return () => undefined;
    const widened = (e: { matches: boolean }): void => { if (!e.matches) run(() => this.open.set(false)); };
    phone.addEventListener?.('change', widened);
    return () => phone.removeEventListener?.('change', widened);
  }
}
