import { Component, Input, Output, EventEmitter, OnChanges, SimpleChanges } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { PropertySchema } from '../core/api.types';
import { TranslocoPipe } from '@jsverse/transloco';
import { PhIconComponent } from './ph-icon.component';
import { isSameRecord, noteTyped, storedIn } from './same-record';

interface PropRow {
  /** Names the row's controls: it stays when a row above goes, so the browser's control stays with it. */
  id: number;
  key: string;
  /** The key the row was built with: while it stands unchanged it is sent as it is stored, outer spaces included. */
  storedKey?: string;
  val: string;
  /** A row the person added by hand: always removable, whatever the schema requires. */
  added: boolean;
  /** The value the row was built with (the record's own): what an unedited row sends. */
  was?: string | number | boolean;
  /** What the row sent when the person typed: what they typed goes out as that again wherever no type is declared, whatever a type made of it. */
  typed?: string | number | boolean;
  /** The person changed the value: it follows the declared type from then on, or without one the type it was stored with. */
  edited?: boolean;
  /** The person gave the row its name, also when that is the one it had at first. */
  named?: boolean;
  /** The number or date control holds an entry the browser cannot read, such as "5-10", which it reports as empty. */
  unreadable?: boolean;
  /** What the row held when the person last went into such a control: an unreadable entry leaves it at that. */
  before?: Pick<PropRow, 'val' | 'edited' | 'typed'>;
  /** The text the row was filled with, or held when its key or its declared type changed: it decides the control, so typing does not swap it. */
  filled?: string;
}

type Props = Record<string, string | number | boolean>;

/**
 * A number as a person types it: digits with an optional sign, decimals (`.5` and `5.` too) and power of ten; `Number` alone would also take ""
 * and "0x10". Not one with a zero in front ("007"): that is a code, and as a number it would lose its digits.
 */
const NUMBER_TEXT = /^[+-]?((0|[1-9]\d*)(\.\d*)?|\.\d+)(e[+-]?\d+)?$/i;

/** Does `text` say a number that can be stored without changing it: a whole number past the exact range would come out as another one. */
function saysNumber(text: string): boolean {
  const n = Number(text);
  return NUMBER_TEXT.test(text) && Number.isFinite(n) && (!/^[+-]?\d+$/.test(text) || Number.isSafeInteger(n));
}

/** Whether a number or a date control shows `text`: it stays empty for every other one, a day that no calendar has included. */
const SHOWN_BY: Record<'number' | 'date', (text: string) => boolean> = {
  number: text => /^-?(\d+(\.\d+)?|\.\d+)(e[+-]?\d+)?$/i.test(text) && Number.isFinite(Number(text)),
  date: text => /^(?!0000)\d{4}-\d\d-\d\d$/.test(text) && !Number.isNaN(Date.parse(text)) && new Date(text).toISOString().startsWith(text),
};

/**
 * The text of a row whose type no schema says, in the type the value was stored with (`was`) when the text fits it, else as text: 5 changed to
 * 6 stays a number, 5 changed to "five" does not (Q-1200). A row added by hand has no stored value, so it stays text.
 */
function inStoredType(was: PropRow['was'], text: string): string | number | boolean {
  if (typeof was === 'boolean' && (text === 'true' || text === 'false')) return text === 'true';
  if (typeof was === 'number' && saysNumber(text.trim())) return Number(text);
  return text;
}

/** Unique per editor on a page: the ids a refusal's message is wired to (`aria-describedby`) must not collide. */
let editorSeq = 0;

/**
 * The properties of one record, as rows of key and value.
 *
 * ## What a row says about the schema (bundle-23, Q-93)
 *
 * Under a strict schema a key the type does not declare is REFUSED, so a key that is stored but invisible is a record nobody can
 * fix. Every row whose key the `schema` does not declare is marked (`data-undeclared`, and the words "not declared") and keeps
 * its remove button, whether it was stored, seeded from another type or typed by hand a moment ago. An absent or empty `schema`
 * is an OPEN type: it declares nothing, so nothing is marked.
 *
 * ## Which rows it rebuilds
 *
 * `value` is read when it CHANGES to an object this editor did not just emit. The echo of the editor's own emission (two-way binding hands
 * every emitted object straight back) is not a change, so a blank row the person just added is not thrown away mid-typing.
 *
 * An object that goes on from the last one for the same record ({@link isSameRecord}: another type, or a property that went out) changes only
 * the rows it says something new about. Every other row stays, with its control and what the person is typing in it (Q-1209). Any other object
 * is another record, and nothing is carried into it.
 *
 * ## What a refusal does to it
 *
 * `errors` maps a property key to the sentence the server's refusal said about it: that key's value input is `aria-invalid` and
 * `aria-describedby` points at the sentence, which is also shown under the row.
 */
@Component({
  selector: 'app-properties-editor',
  standalone: true,
  imports: [FormsModule, TranslocoPipe, PhIconComponent],
  template: `
    <div class="prop-editor">
      @for (row of rows; track row.id) {
        <div class="prop-row" [attr.data-undeclared]="isUndeclared(row.key) ? '' : null">
          <input class="prop-key" type="text" [placeholder]="'propertiesEditor.keyPlaceholder' | transloco"
            [attr.aria-label]="'propertiesEditor.keyLabel' | transloco"
            [ngModel]="row.key" [name]="'propKey' + row.id"
            [readOnly]="!isRemovable(row) && !!schema?.[row.key]"
            (ngModelChange)="renamed(row, $event)" />
          @if (schema?.[row.key]?.enum?.length) {
            <select class="prop-val" [(ngModel)]="row.val" [name]="'propVal' + row.id" (ngModelChange)="edited(row)"
              [attr.aria-label]="valueLabel(row) | transloco: { key: row.key }"
              [attr.aria-invalid]="errorFor(row) ? 'true' : null" [attr.aria-describedby]="errorFor(row) ? errorId(row) : null">
              @for (opt of schema![row.key].enum!; track opt) {
                <option [value]="opt">{{ opt }}</option>
              }
            </select>
          } @else if (schema?.[row.key]?.type === 'boolean') {
            <select class="prop-val" [(ngModel)]="row.val" [name]="'propVal' + row.id" (ngModelChange)="edited(row)"
              [attr.aria-label]="valueLabel(row) | transloco: { key: row.key }"
              [attr.aria-invalid]="errorFor(row) ? 'true' : null" [attr.aria-describedby]="errorFor(row) ? errorId(row) : null">
              <option value="true">true</option>
              <option value="false">false</option>
            </select>
          } @else if (control(row) === 'number') {
            <input class="prop-val" type="number" [(ngModel)]="row.val" #field
              [attr.aria-label]="valueLabel(row) | transloco: { key: row.key }"
              [attr.aria-invalid]="row.unreadable || errorFor(row) ? 'true' : null"
              [attr.aria-describedby]="row.unreadable || errorFor(row) ? errorId(row) : null"
              [name]="'propVal' + row.id" (focus)="entered(row, field.validity.badInput)" (ngModelChange)="edited(row, field.validity.badInput)"
              (blur)="left(row, field.validity.badInput)" />
          } @else if (control(row) === 'date') {
            <input class="prop-val" type="date" [(ngModel)]="row.val" #field
              [attr.aria-label]="valueLabel(row) | transloco: { key: row.key }"
              [attr.aria-invalid]="row.unreadable || errorFor(row) ? 'true' : null"
              [attr.aria-describedby]="row.unreadable || errorFor(row) ? errorId(row) : null"
              [name]="'propVal' + row.id" (focus)="entered(row, field.validity.badInput)" (ngModelChange)="edited(row, field.validity.badInput)"
              (blur)="left(row, field.validity.badInput)" />
          } @else {
            <input class="prop-val" type="text" [(ngModel)]="row.val"
              [attr.aria-label]="valueLabel(row) | transloco: { key: row.key }"
              [attr.aria-invalid]="errorFor(row) ? 'true' : null" [attr.aria-describedby]="errorFor(row) ? errorId(row) : null"
              [placeholder]="'propertiesEditor.valuePlaceholder' | transloco" [name]="'propVal' + row.id" (ngModelChange)="edited(row)" />
          }
          @if (isUndeclared(row.key)) {
            <span class="prop-undeclared">{{ 'propertiesEditor.notDeclared' | transloco }}</span>
          }
          @if (isRemovable(row)) {
            <button type="button" class="prop-remove" [attr.title]="'propertiesEditor.removeTitle' | transloco"
              [attr.aria-label]="(row.key ? 'propertiesEditor.removeFor' : 'propertiesEditor.removeTitle') | transloco: { key: row.key }"
              (click)="removeRow(row)"><ph-icon name="x" [size]="14"/></button>
          } @else {
            <span class="prop-req">{{ 'propertiesEditor.requiredBadge' | transloco }}</span>
          }
          @if (row.unreadable) {
            <span class="prop-err" role="alert" [id]="errorId(row)">{{ 'propertiesEditor.unreadable' | transloco }}</span>
          } @else if (errorFor(row)) {
            <span class="prop-err" [id]="errorId(row)">{{ errorFor(row) }}</span>
          }
        </div>
      }
      <button type="button" class="btn btn-sm btn-secondary prop-add" (click)="addRow()">{{ 'propertiesEditor.addButton' | transloco }}</button>
    </div>
  `,
  styles: [`
    .prop-editor { display: flex; flex-direction: column; gap: 4px; min-width: 220px; }
    .prop-row { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; }
    .prop-key { width: 110px; font-size: 12px; padding: 3px 6px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg-secondary); color: var(--text); min-width: 0; }
    .prop-key[readonly] { opacity: 0.6; cursor: default; }
    .prop-val { flex: 1; font-size: 12px; padding: 3px 6px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg-secondary); color: var(--text); min-width: 0; }
    select.prop-val { background: var(--bg-secondary); }
    .prop-val[aria-invalid="true"] { border-color: var(--error); }
    .prop-remove { min-width: 24px; height: 24px; padding: 0; border: none; background: none; color: var(--text-muted); cursor: pointer; font-size: 15px; line-height: 1; flex-shrink: 0; }
    .prop-remove:hover { color: var(--error); }
    .prop-req { width: 28px; font-size: 10px; color: var(--text-muted); text-align: center; flex-shrink: 0; }
    .prop-undeclared { font-size: 10px; color: var(--warning); border: 1px solid var(--warning); border-radius: 3px; padding: 0 4px; flex-shrink: 0; }
    .prop-err { flex-basis: 100%; font-size: 11px; color: var(--error); overflow-wrap: anywhere; }
    .prop-add { align-self: flex-start; margin-block-start: 2px; font-size: 11px; padding: 2px 8px; }
    @media (forced-colors: active) { .prop-undeclared { border-style: dashed; } .prop-val[aria-invalid="true"] { border-width: 2px; } }
  `]
})
export class PropertiesEditorComponent implements OnChanges {
  @Input() schema?: Record<string, PropertySchema>;
  @Input() required?: string[];
  @Input() value: Props = {};
  /** Property key -> the sentence a refusal said about it. */
  @Input() errors?: Record<string, string> | null;
  @Output() valueChange = new EventEmitter<Props>();

  rows: PropRow[] = [];

  private readonly uid = `prop-editor-${editorSeq++}`;
  private rowSeq = 0;
  /** The object the rows stand for, read or emitted last: when the parent hands it straight back it is an echo, not a new value. */
  private shown: Props | null = null;

  ngOnChanges(changes: SimpleChanges): void {
    const schema = changes['schema'];
    const controls = schema ? new Map(this.rows.map(row => [row, this.controlUnder(schema.previousValue, row)])) : null;
    const now = this.value ?? {};
    const last = this.shown;
    const isNew = !!changes['value'] && this.value !== last;
    const follows = isNew && !!last && isSameRecord(now, last);
    if (isNew && !follows) this.rows = Object.entries(now).map(([key, val]) => this.rowOf(key, val));
    else if (follows) this.follow(now, last);
    for (const [row, was] of controls ?? []) if (this.control(row) !== was) this.fit(row, was);
    if (isNew) this.shown = this.value;
    if (follows) this.sendInDeclaredTypes(now);
  }

  private rowOf(key: string, val: Props[string]): PropRow {
    return { id: this.rowSeq++, key, storedKey: key, val: String(val), filled: String(val ?? ''), was: val, added: false };
  }

  /** `now` goes on from `last` for the same record: a row changes only where the two differ, and one without a key is in neither. */
  private follow(now: Props, last: Props): void {
    const kept = new Set<string>();
    this.rows = this.rows.filter(row => {
      const key = this.keyOf(row);
      if (!key) return true;
      if (!Object.hasOwn(now, key)) return false;
      if (now[key] !== last[key]) {
        if (kept.has(key)) return false;
        this.holdStored(row, now[key]);
      }
      kept.add(key);
      return true;
    });
    for (const [key, val] of Object.entries(now)) if (!kept.has(key)) this.rows.push(this.rowOf(key, val));
    // What the person typed is stored by now: it is a stored value like any other, and an entry the browser cannot read stays over it.
    // The record has one value there, so another row of the name goes: it would speak again for a value that was not stored.
    const stored = storedIn(now);
    const senders = this.senders();
    this.rows = this.rows.filter(row => !stored.has(this.keyOf(row)) || senders.get(this.keyOf(row)) === row);
    for (const key of stored) {
      const row = senders.get(key);
      if (row) this.holdStored(row, now[key], row.unreadable);
    }
  }

  /** The row holds `value` as the record stores it. */
  private holdStored(row: PropRow, value: Props[string], unreadable = false): void {
    const text = String(value);
    Object.assign(row, {
      filled: text, was: value, edited: false, named: false, typed: undefined, before: undefined, unreadable,
    } satisfies Partial<PropRow>);
    if (!unreadable) row.val = text;
  }

  /**
   * What the person typed follows the type that is declared now, also when they edit nothing after the change of type: else a save sends the
   * "5" of before as text. Not at once, because the parent is being rendered with `now`.
   */
  private sendInDeclaredTypes(now: Props): void {
    const sent = this.collect();
    if (Object.keys(sent).some(key => sent[key] !== now[key])) queueMicrotask(() => { if (this.value === now) this.emit(); });
  }

  /** The key a row is sent under. */
  private keyOf(row: PropRow): string {
    return row.key === row.storedKey ? row.key : row.key.trim();
  }

  /** A key is "not declared" only against a type that declares something; blank keys are not keys yet. */
  isUndeclared(key: string): boolean {
    const k = key.trim();
    if (!k || !this.schema || Object.keys(this.schema).length === 0) return false;
    return !Object.hasOwn(this.schema, k);
  }

  isRemovable(row: PropRow): boolean {
    return row.added || !(this.required?.includes(row.key) ?? false);
  }

  errorFor(row: PropRow): string {
    return this.errors?.[row.key.trim()] ?? '';
  }

  errorId(row: PropRow): string {
    return `${this.uid}-err-${row.id}`;
  }

  /** The key of the translation that names a value control: with the key when the row has one. */
  valueLabel(row: PropRow): string {
    return row.key.trim() ? 'propertiesEditor.valueFor' : 'propertiesEditor.valueLabel';
  }

  addRow(): void {
    this.rows.push({ id: this.rowSeq++, key: '', val: '', added: true });
  }

  removeRow(row: PropRow): void {
    this.rows = this.rows.filter(other => other !== row);
    this.emit();
  }

  /** The value control of `row` was changed by the person; `unreadable` when the browser cannot read what it holds now. */
  protected edited(row: PropRow, unreadable = false): void {
    row.edited = true;
    row.unreadable = unreadable;
    if (!unreadable) {
      row.typed = undefined;
      row.typed = this.sentBy(row);
    }
    this.emit();
  }

  /** The person goes into a number or date control; one that was filled anew no longer holds their unreadable entry, and shows the kept value. */
  protected entered(row: PropRow, unreadable: boolean): void {
    if (row.unreadable && !unreadable) this.dropEntry(row);
    if (!row.unreadable) row.before = { val: row.val, edited: row.edited, typed: row.typed };
  }

  /** The person changed the key, and another key can have another control. */
  protected renamed(row: PropRow, key: string): void {
    const was = this.control(row);
    row.key = key;
    row.named = true;
    this.fit(row, was);
    this.emit();
  }

  /**
   * The row had the control `was` until its key or its declared type changed. It shows what it sends: a text the new control cannot hold
   * keeps a text control, and an entry the browser could not read, which only its own control holds, gives way to the value it left.
   */
  private fit(row: PropRow, was: string): void {
    if (!row.unreadable) row.filled = String(row.val ?? '');
    else if (this.control(row) !== was) this.dropEntry(row);
  }

  /** The row shows what it sends, in place of an entry the browser could not read, and sends exactly that until the person types again. */
  private dropEntry(row: PropRow): void {
    Object.assign(row, this.withoutEntry(row));
    row.filled = String(row.val ?? '');
  }

  /** The row as it was before an entry the browser cannot read: with what it was filled with when nobody went into its control since. */
  private withoutEntry(row: PropRow): PropRow {
    return { ...row, ...(row.before ?? { val: row.filled ?? '', edited: false, typed: undefined }), unreadable: false };
  }

  /** The control a value is typed in: a number or date control shows nothing for a stored text it cannot hold, so such a text gets a text control. */
  protected control(row: PropRow): 'number' | 'date' | 'text' {
    return this.controlUnder(this.schema, row);
  }

  private controlUnder(schema: Record<string, PropertySchema> | undefined, row: PropRow): 'number' | 'date' | 'text' {
    const type = schema?.[row.key]?.type;
    if (type !== 'number' && type !== 'date') return 'text';
    return !row.filled || SHOWN_BY[type](row.filled) ? type : 'text';
  }

  /** They leave it: a browser reports no change while a control stays empty to it, so a rest that is cleared or begun shows only here. */
  protected left(row: PropRow, unreadable: boolean): void {
    if (unreadable !== !!row.unreadable) this.edited(row, unreadable);
  }

  emit(): void {
    this.shown = this.collect();
    noteTyped(this.shown, [...this.senders()].filter(([, row]) => this.weight(row) === 2).map(([key]) => key));
    this.valueChange.emit(this.shown);
  }

  /** The values the rows send. */
  private collect(): Props {
    return Object.fromEntries([...this.senders()].map(([key, row]) => [key, this.sentBy(row)]));
  }

  /**
   * The row that speaks for each key. Of two rows of one name an empty one says nothing, and one that nobody touched gives way to one the
   * person gave its value or its name: it may hold only the start value of a declared property.
   */
  private senders(): Map<string, PropRow> {
    const senders = new Map<string, PropRow>();
    for (const row of this.rows) {
      const key = this.keyOf(row);
      if (!key) continue;
      const other = senders.get(key);
      if (!other || (this.weight(row) > 0 && this.weight(row) >= this.weight(other))) senders.set(key, row);
    }
    return senders;
  }

  /** 0: the row holds no value. 1: one that nobody touched. 2: one the person typed, chose or gave its name. */
  private weight(row: PropRow): 0 | 1 | 2 {
    const { val, edited, named } = row.unreadable ? this.withoutEntry(row) : row;
    if (String(val ?? '') === '') return 0;
    return edited || named ? 2 : 1;
  }

  /** The value a row sends. */
  private sentBy(row: PropRow): Props[string] {
    // Not emptied, though the control says so: a save would remove the stored value while the field shows what the person typed.
    if (row.unreadable) return this.sentBy(this.withoutEntry(row));
    // Nobody changed it: sent as it is stored, whatever its text or the declared type would make of it (Q-1200).
    if (row.was !== undefined && !row.edited) return row.was;
    // A number input holds a number, or null once cleared: read as text here, whatever control the row has now.
    const text = String(row.val ?? '');
    const type = this.schema?.[this.keyOf(row)]?.type;
    if (type === 'number') {
      // What a number field holds is a number already. A text comes from a row that had a text field, before it got this key or this type:
      // it becomes the number it says, and "5 kg" stays as typed, never a 5 nobody typed.
      const held: unknown = row.val;
      return typeof held === 'number' ? held : saysNumber(text.trim()) ? Number(text) : text;
    }
    if (type === 'boolean') {
      // "yes" stays as typed for the same reason, and a value the person emptied stays empty; a new row starts with the "false" of the form.
      if (text === '' && !row.edited) return false;
      return text === 'true' ? true : text === 'false' ? false : text;
    }
    return type ? text : row.typed ?? inStoredType(row.was, text);
  }
}
