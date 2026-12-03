/**
 * Spec helper of the reference fields: take the chip at `index` out through its remover and let the field settle.
 *
 * The host is attached to the document first, because jsdom moves focus only inside it, and the settle is two change detections around
 * `whenStable()` so a focus placed after the next render has happened by the time the spec reads `document.activeElement`.
 */
import type { ComponentFixture } from '@angular/core/testing';

export async function removeChipAt<T>(fixture: ComponentFixture<T>, index: number): Promise<void> {
  const host = fixture.nativeElement as HTMLElement;
  if (!host.isConnected) document.body.appendChild(host);
  host.querySelectorAll<HTMLElement>('.chip-remove')[index]!.click();
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
}

/** The `title` of each chip, in order: the id the chip stands for. */
export const chipIds = <T>(fixture: ComponentFixture<T>): string[] =>
  [...(fixture.nativeElement as HTMLElement).querySelectorAll('.chip')].map(c => c.getAttribute('title') ?? '');

/** The id of the chip whose remover holds the focus, or the tag of the focused element when it is not a remover. */
export function focusedChip(): string {
  const el = document.activeElement;
  return el?.classList.contains('chip-remove') ? (el.parentElement?.getAttribute('title') ?? '') : `<${el?.tagName.toLowerCase() ?? 'nothing'}>`;
}
