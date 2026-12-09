/**
 * The spans the Graph tab's labels are drawn in, over the canvas (bundle-441: moved out of `GraphCloudComponent` beside `chooseLabels`,
 * which decides what they say and where).
 *
 * ## What it prevents
 *
 * - A span made per label per frame: spans are made once, up to the most labels ever placed, and reused; the ones not needed are hidden.
 * - A name rendered as markup: a label's text is set as text, never as HTML.
 * - A label left over from the last cloud: `hide` hides every span when the cloud goes.
 */
import type { Renderer2 } from '@angular/core';

/** A label as the layer draws it: its text at `x`, `y`, its `kind` its class (a dot's `PlacedLabel`, a line's `LineLabel`). */
interface Drawn { readonly text: string; readonly x: number; readonly y: number; readonly kind: string }

export class LabelLayer {
  private readonly spans: HTMLSpanElement[] = [];

  /** `layer` answers the element the spans go in, once the view exists. */
  constructor(private readonly dom: Renderer2, private readonly layer: () => HTMLElement) {}

  /** Draw `placed`, one span each, and hide the rest. */
  show(placed: readonly Drawn[]): void {
    while (this.spans.length < placed.length) {
      const span = this.dom.createElement('span') as HTMLSpanElement;
      this.dom.appendChild(this.layer(), span);
      this.spans.push(span);
    }
    this.spans.forEach((span, k) => {
      const l = placed[k];
      if (!l) { this.dom.setStyle(span, 'display', 'none'); return; }
      if (span.textContent !== l.text) this.dom.setProperty(span, 'textContent', l.text);
      this.dom.setAttribute(span, 'class', l.kind);
      this.dom.setStyle(span, 'transform', `translate(${l.x.toFixed(1)}px, ${l.y.toFixed(1)}px)`);
      this.dom.setStyle(span, 'display', '');
    });
  }

  /** Every label hidden: the cloud went. */
  hide(): void {
    for (const span of this.spans) this.dom.setStyle(span, 'display', 'none');
  }
}
