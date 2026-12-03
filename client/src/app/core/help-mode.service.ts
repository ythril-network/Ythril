import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { HostMessagesService } from './host-messages.service';
import { readStored, removeStored, writeStored } from './guarded-storage';
import { readTabQueryValue } from './tab-query-value';

/** Whether the explanations behind the "?" buttons start open (`shown`) or closed (`hidden`). */
export type HelpState = 'shown' | 'hidden';

/** The reader's own choice, kept in this browser. */
const PREFERENCE_KEY = 'ythril.help';
/** The value the page Ythril is embedded in gave this tab. */
const HOST_KEY = 'ythril.help.host';

/**
 * What a host or stored value means: exactly `shown`, `hidden` or `default`, nothing else. Any other value (another case,
 * padding, a number, an object) is null, and a null changes nothing, so a typo in a host page cannot reset a reader's tab.
 */
export function parseHelpState(v: unknown): HelpState | 'default' | null {
  return v === 'shown' || v === 'hidden' || v === 'default' ? v : null;
}

/** A stored value as a state: only `shown` or `hidden` count, anything else is none. */
function asHelpState(v: string | null): HelpState | null {
  return v === 'shown' || v === 'hidden' ? v : null;
}

/**
 * HelpModeService — whether every "?" toggle in the app starts open (F-47).
 *
 * Three layers, highest first: the reader's own choice (localStorage `ythril.help`, set on Settings → Preferences), the
 * value the page Ythril is embedded in gave this tab (sessionStorage `ythril.help.host`, from `?help=` at start-up or an
 * `ythril:help` message), closed. The owner's decision (2026-12-03): the reader wins; a host only sets the starting value for
 * a reader who never chose. So host input never writes the reader's key, `default` from the host clears the host value, and
 * a value `parseHelpState` does not know changes nothing. The reader's choice is kept in the browser, so another tab that
 * changes it moves this one too (the `storage` event); the host's value is per tab and has no such path.
 *
 * `?help=` is read once, at construction, and kept for the tab (`readTabQueryValue`), because a sign-in round trip leaves
 * a new document without it; an app initializer constructs this service before the first navigation for the same reason.
 */
@Injectable({ providedIn: 'root' })
export class HelpModeService {
  private readonly _preference = signal<HelpState | null>(asHelpState(readStored('local', PREFERENCE_KEY)));
  private readonly _hostValue = signal<HelpState | null>(asHelpState(readTabQueryValue('help', HOST_KEY, (raw) => {
    const s = parseHelpState(raw);
    return s === 'default' ? 'clear' : s === null ? null : { keep: s };
  })));

  /** The reader's own choice, or null when they never chose (Default). */
  readonly preference = this._preference.asReadonly();
  /** The host page's value for this tab, or null when it gave none. */
  readonly hostValue = this._hostValue.asReadonly();
  /** Whether a "?" toggle starts open: the reader's choice, else the host's, else closed. */
  readonly openByDefault = computed(() => (this._preference() ?? this._hostValue()) === 'shown');

  constructor() {
    inject(HostMessagesService).on('ythril:help', (data) => this.setHostValue(parseHelpState(data['state'])));

    // A second tab: the reader's choice is made in one tab and kept in the browser, so the others follow it (and so does the
    // Preferences radio, which reads `preference`). The event fires in the OTHER documents, never the one that wrote.
    const win = inject(DOCUMENT).defaultView;
    if (!win) return;
    const onStorage = (e: StorageEvent) => {
      // The key is the reader's, or null (a storage was cleared). What the event carries is not trusted for which storage it
      // came from: the browser's stored value is read again, so another area's event can only restate what is already there.
      if (e.key !== null && e.key !== PREFERENCE_KEY) return;
      this._preference.set(asHelpState(readStored('local', PREFERENCE_KEY)));
    };
    win.addEventListener('storage', onStorage);
    inject(DestroyRef).onDestroy(() => win.removeEventListener('storage', onStorage));
  }

  /** The reader's choice; null (Default) forgets it, so the host's value or closed applies again. */
  setPreference(p: HelpState | null): void {
    this._preference.set(p);
    if (p === null) removeStored('local', PREFERENCE_KEY);
    else writeStored('local', PREFERENCE_KEY, p);
  }

  /** A host's value for this tab; never the reader's key. */
  private setHostValue(s: HelpState | 'default' | null): void {
    if (s === null) return;
    if (s === 'default') {
      this._hostValue.set(null);
      removeStored('session', HOST_KEY);
      return;
    }
    // A host that repeats its value (a page that posts on every render) changes nothing and writes nothing.
    if (s === this._hostValue()) return;
    this._hostValue.set(s);
    writeStored('session', HOST_KEY, s);
  }
}
