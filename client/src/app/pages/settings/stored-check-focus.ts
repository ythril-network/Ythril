import { effect, untracked, type ElementRef } from '@angular/core';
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
