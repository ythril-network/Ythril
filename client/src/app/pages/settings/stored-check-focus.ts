import { afterNextRender, effect, inject, Injector, untracked, type ElementRef } from '@angular/core';
import { showAndFocus } from '../../core/scroll-in-container';
import type { SpaceSettingsState } from './space-settings-state.service';

/**
 * The Schema tab's answer to the switch-on warning's link (Q-1069, `SpaceSettingsState.showStoredCheck`): put the live check on the stored
 * data and focus its button, once, then lower the signal (the tab is built again on each visit, and a raised signal would take the focus
 * every time). The check is not run: it is a heavy call, so the user starts it.
 *
 * Call in the tab's injection context (its constructor).
 */
export function answerStoredCheckFocus(state: SpaceSettingsState, host: ElementRef<HTMLElement>, onStoredData: () => void): void {
  effect(() => {
    if (state.storedCheckFocus() === 0) return;
    untracked(() => {
      onStoredData();
      queueMicrotask(() => {
        const button = host.nativeElement.querySelector<HTMLElement>('[data-testid="validate-schema"]');
        if (button) showAndFocus(button, button);
        state.storedCheckFocus.set(0);
      });
    });
  });
}

/**
 * The Schema tab's answer to a link that opens a declared type (`SpaceSettingsState.showType`, lens A1): focus the selected type's heading, once,
 * then lower the signal. The link sat in another tab and is gone with it, so the focus would otherwise fall to the page and a keyboard user would
 * start again from the top of the dialog. Focused after the render that draws the heading, never after a delay.
 *
 * Call in the tab's injection context (its constructor).
 */
export function answerTypeFocus(state: SpaceSettingsState, host: ElementRef<HTMLElement>): void {
  const injector = inject(Injector);
  effect(() => {
    if (state.typeFocus() === 0) return;
    untracked(() => {
      afterNextRender(() => {
        const heading = host.nativeElement.querySelector<HTMLElement>('.sch-detail-head .nm-text');
        if (heading) showAndFocus(heading, heading);
        state.typeFocus.set(0);
      }, { injector });
    });
  });
}
