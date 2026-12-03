import { afterNextRender, type Injector } from '@angular/core';

/**
 * Where the focus goes when a chip's remover takes its own chip out of a reference field.
 *
 * ## What it prevents
 *
 * The remover that held the focus is destroyed with its chip, and the browser drops the focus on `<body>`: a keyboard user who removed one
 * link starts again from the top of the page. The three reference fields (entity, fact, chrono) share this one answer: the remover now
 * standing where the removed one was (the next chip's), else the last remaining one (the chip before it), else the field's own search input.
 * It runs after the next render, because the removed chip is still in the DOM until then.
 */
export function focusAfterChipRemoved(host: HTMLElement, at: number, injector: Injector): void {
  afterNextRender(() => {
    const removers = host.querySelectorAll<HTMLElement>('.chip-remove');
    const next = removers[Math.min(at, removers.length - 1)] ?? host.querySelector<HTMLElement>('input');
    next?.focus();
  }, { injector });
}
