import type { FileDetailPaneComponent } from './file-detail-pane.component';

/**
 * The way off the edit face of the Files page's detail pane: every act that takes the face off the screen goes through `leave` (Q-1156).
 *
 * Text typed there is dropped only after the person agreed. While a save is under way the text is not lost yet and nothing is asked: the act
 * waits for the answer, runs once the save is stored and never when it is refused, and the last one asked for counts.
 */
export class LeaveTheEditFace {
  private next: (() => void) | null = null;

  /** `pane`: the pane while its edit face is showing, else nothing. */
  constructor(private readonly pane: () => Pick<FileDetailPaneComponent, 'leaveEditing'> | undefined, private readonly saving: () => boolean) {}

  leave(then: () => void): void {
    const pane = this.pane();
    if (!pane) then();
    else if (this.saving()) this.next = then;
    else pane.leaveEditing(then);
  }

  /** The save is stored and the face is gone: go where the person wanted to. */
  goOn(): void {
    const next = this.next;
    this.next = null;
    next?.();
  }

  /** Nobody waits any more: the save was refused, or the face or its file was left another way. */
  stay(): void { this.next = null; }
}
