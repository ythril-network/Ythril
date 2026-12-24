import type { FileEntry } from '../../core/api.types';
import { baseName } from './file-format';
import type { FileMove } from './file-listing.store';
import type { FileMetaStore } from './file-meta.store';
import type { FilePreviewStore } from './file-preview.store';

/** A file's space, and its path there without a leading slash. In the order the stores take them. */
export type FilePlace = [spaceId: string, path: string];

/**
 * The file in the docked pane of the Files page: where it was opened, and when its details are read again (Q-1065).
 *
 * The pane stays open while the list moves to another folder or space, so nothing about that file may be worked out from the folder on
 * screen: read, saved or refreshed from there, it would be the file of the same name in that folder.
 */
export class OpenFile {
  private space = '';
  /** Its path as the listing writes one, with the leading slash; '' while the pane is closed. */
  private path = '';
  /**
   * The server is finishing this file's move: its details may still stand under the old path, and the new one answers "none". What was
   * read stays on screen, and `moveDone` reads it again.
   */
  private moveUnderWay = false;

  /** `editing`: the edit face is showing. `onScreen`: the space on screen, and the path of a name in the folder on screen. */
  constructor(
    private readonly preview: Pick<FilePreviewStore, 'file'>,
    private readonly meta: Pick<FileMetaStore, 'load' | 'refresh' | 'dropRefresh' | 'reading' | 'readUnderWay'>,
    private readonly editing: () => boolean,
    private readonly onScreen: (name: string) => FilePlace,
  ) {}

  opened(entry: FileEntry): void {
    [this.space, this.path] = this.onScreen(entry.name);
    this.moveUnderWay = false;
  }

  closed(): void { this.path = ''; }

  /** Whether it is the file at `path` of that space, or lies in the folder there. */
  isAtOrUnder(spaceId: string, path: string): boolean {
    return !!this.preview.file() && this.space === spaceId && (this.path === path || this.path.startsWith(`${path}/`));
  }

  /** The place of an entry: of the file in the pane, where it was opened; of a row, in the folder on screen. */
  placeOf(entry: FileEntry): FilePlace {
    const inPane = this.path !== '' && entry === this.preview.file();
    const [space, path] = inPane ? [this.space, this.path] : this.onScreen(entry.name);
    return [space, path.replace(/^\/+/, '')];
  }

  /** Read its details for the first time. */
  load(): void {
    const open = this.preview.file();
    if (open) this.meta.load(...this.placeOf(open));
  }

  /** Read its details again, but not while they are edited: the answer would replace what is typed. */
  refresh(): void {
    const open = this.preview.file();
    if (open && !this.moveUnderWay && !this.editing()) this.meta.refresh(...this.placeOf(open));
  }

  /**
   * As `refresh`, for a tick of the page while a job may be writing its details. A read under way is left to answer: ended by every
   * tick, one slower than the ticks would never be answered (Q-1176). `readAgain` follows when the job is over.
   */
  follow(): void {
    if (!this.meta.readUnderWay()) this.refresh();
  }

  /**
   * Its record changed or moved, or the job that wrote it is over: a read under way may still answer with what stood there before, so
   * it is asked again too. While the server is finishing its move there is nothing to ask yet; `moveDone` does.
   */
  readAgain(): void {
    if (this.moveUnderWay) return;
    if (this.meta.reading()) this.load(); else this.refresh();
  }

  /** It was renamed, or a folder above it was: it is read and saved under its new path from here on. False when it was another file. */
  followMove({ spaceId, from, to }: FileMove): boolean {
    const open = this.preview.file();
    if (!open || !this.isAtOrUnder(spaceId, from)) return false;
    this.path = to + this.path.slice(from.length);
    const name = baseName(this.path);
    if (name !== open.name) this.preview.file.set({ ...open, name });
    return true;
  }

  /** As `followMove`, for a move whose records the server has not brought along yet. A refresh of the old path may answer "none" by now. */
  followUnfinishedMove(move: FileMove): void {
    if (!this.followMove(move)) return;
    this.moveUnderWay = true;
    this.meta.dropRefresh();
  }

  /** The server's wait for the unfinished move is over. */
  moveDone(): void {
    this.moveUnderWay = false;
    this.readAgain();
  }
}
