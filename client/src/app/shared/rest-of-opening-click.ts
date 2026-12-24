/**
 * Take the rest of a double click away from the dialog that its first click opened.
 *
 * The dialog comes up between the two clicks, so the second lands on whatever is under the pointer by then: the background, which closes the
 * dialog unseen, or a button that deletes or discards. A click that continues a row has a `detail` above 1; one made a moment later or
 * elsewhere starts at 1, and Enter or Space on a button at 0. The first of these ends the watch, so only the opening row is ignored.
 *
 * Call it when the dialog opens, and the returned function when it closes.
 */
export function ignoreRestOfOpeningClick(): () => void {
  const stop = (): void => document.removeEventListener('click', onClick, true);
  // On the document and in the capture phase, so that it comes before every listener of the dialog and of the overlay.
  const onClick = (e: MouseEvent): void => {
    if (e.detail <= 1) { stop(); return; }
    e.preventDefault();
    e.stopPropagation();
  };
  document.addEventListener('click', onClick, true);
  return stop;
}
