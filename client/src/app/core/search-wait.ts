/**
 * A search field's text and the wait before it runs (bundle-441, vet g2 R1: moved out of `GraphCloudComponent`, which the code-size ratchet
 * holds at its limit; bundle-431, design 10.2: moved to core when the Data model tab became its second user).
 *
 * Typing runs the search `SEARCH_WAIT_MS` after the last keystroke, so a burst of typing runs one pass; a text that searches nothing (blank, an
 * Escape that emptied the field) runs at once, and Enter runs the latest text at once.
 *
 * ## What it prevents
 *
 * - A search that runs on a tab that is gone, or after Whole cloud, Reset view or Escape cleared it: the owner calls `cancel`, and nothing
 *   waits after it.
 * - A search lost to a reload: `flush` runs a waiting text at once, so the next cloud is drawn with it.
 */
import { signal } from '@angular/core';
import { isSearching } from './graph-cloud/search';

/** The search runs this long after the last keystroke, as the mockup's does; Enter runs it at once. */
export const SEARCH_WAIT_MS = 120;

export class SearchWait {
  /** The text in the field, as typed; the search that ran follows it after the wait. */
  readonly text = signal('');
  private timer: ReturnType<typeof setTimeout> | undefined;

  /** `run` applies a search text. */
  constructor(private readonly run: (text: string) => void) {}

  /** The field's text changed. */
  type(text: string): void {
    this.text.set(text);
    this.cancel();
    if (!isSearching(text)) { this.run(text); return; }
    this.timer = setTimeout(() => { this.timer = undefined; this.run(text); }, SEARCH_WAIT_MS);
  }

  /** Run `text` at once, without the wait (Enter). */
  now(text: string): void {
    this.cancel();
    this.text.set(text);
    this.run(text);
  }

  /** Nothing waits any more; the text stays. */
  cancel(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  /** The text is cleared, and nothing waits (Whole cloud). */
  clear(): void {
    this.cancel();
    this.text.set('');
  }

  /** A text still waiting runs at once (the cloud is going away, and the next one is drawn with it). */
  flush(): void {
    if (this.timer === undefined) return;
    this.cancel();
    this.run(this.text());
  }
}
