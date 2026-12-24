import { Component, Input, Output, EventEmitter, OnChanges, SimpleChanges } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { PropertySchema } from '../core/api.types';
import { TranslocoPipe } from '@jsverse/transloco';
import { PhIconComponent } from './ph-icon.component';

interface PropRow {
  key: string;
  /** The key the row was built with: while it stands unchanged it is sent as it is stored, outer spaces included. */
  storedKey?: string;
  val: string;
  /** A row the person added by hand: always removable, whatever the schema requires. */
  added: boolean;
  /** The value the row was built with (the record's own): what an unedited row sends. */
  was?: string | number | boolean;
  /** The person changed the value: it follows the declared type from then on, or without one the type it was stored with. */
  edited?: boolean;
  /** The number or date control holds an entry the browser cannot read, such as "5-10", which it reports as empty. */
  unreadable?: boolean;
  /** What the row sent when the person last went into such a control: an unreadable entry leaves it at that. */
  before?: string | number | boolean;
  /** The text the row was filled with: it decides the control for as long as the row stands, so typing does not swap it. */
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
 * `value` is read when it CHANGES to an object this editor did not just emit. A type change hands it a different object and the
 * rows follow; the echo of the editor's own emission (two-way binding hands every emitted object straight back) is not a change,
 * so a blank row the person just added is not thrown away mid-typing.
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
      @for (row of rows; track $index; let i = $index) {
        <div class="prop-row" [attr.data-undeclared]="isUndeclared(row.key) ? '' : null">
          <input class="prop-key" type="text" [placeholder]="'propertiesEditor.keyPlaceholder' | transloco"
            [attr.aria-label]="'propertiesEditor.keyLabel' | transloco"
            [(ngModel)]="row.key" [name]="'propKey' + i"
            [readOnly]="!isRemovable(row) && !!schema?.[row.key]"
            (ngModelChange)="emit()" />
          @if (schema?.[row.key]?.enum?.length) {
            <select class="prop-val" [(ngModel)]="row.val" [name]="'propVal' + i" (ngModelChange)="edited(row)"
              [attr.aria-label]="valueLabel(row) | transloco: { key: row.key }"
              [attr.aria-invalid]="errorFor(row) ? 'true' : null" [attr.aria-describedby]="errorFor(row) ? errorId(i) : null">
              @for (opt of schema![row.key].enum!; track opt) {
                <option [value]="opt">{{ opt }}</option>
              }
            </select>
          } @else if (schema?.[row.key]?.type === 'boolean') {
            <select class="prop-val" [(ngModel)]="row.val" [name]="'propVal' + i" (ngModelChange)="edited(row)"
              [attr.aria-label]="valueLabel(row) | transloco: { key: row.key }"
              [attr.aria-invalid]="errorFor(row) ? 'true' : null" [attr.aria-describedby]="errorFor(row) ? errorId(i) : null">
              <option value="true">true</option>
              <option value="false">false</option>
            </select>
          } @else if (control(row) === 'number') {
            <input class="prop-val" type="number" [(ngModel)]="row.val" #field
              [attr.aria-label]="valueLabel(row) | transloco: { key: row.key }"
              [attr.aria-invalid]="row.unreadable || errorFor(row) ? 'true' : null"
              [attr.aria-describedby]="row.unreadable || errorFor(row) ? errorId(i) : null"
              [name]="'propVal' + i" (focus)="entered(row, field.validity.badInput)" (ngModelChange)="edited(row, field.validity.badInput)"
              (blur)="left(row, field.validity.badInput)" />
          } @else if (control(row) === 'date') {
            <input class="prop-val" type="date" [(ngModel)]="row.val" #field
              [attr.aria-label]="valueLabel(row) | transloco: { key: row.key }"
              [attr.aria-invalid]="row.unreadable || errorFor(row) ? 'true' : null"
              [attr.aria-describedby]="row.unreadable || errorFor(row) ? errorId(i) : null"
              [name]="'propVal' + i" (focus)="entered(row, field.validity.badInput)" (ngModelChange)="edited(row, field.validity.badInput)"
              (blur)="left(row, field.validity.badInput)" />
          } @else {
            <input class="prop-val" type="text" [(ngModel)]="row.val"
              [attr.aria-label]="valueLabel(row) | transloco: { key: row.key }"
              [attr.aria-invalid]="errorFor(row) ? 'true' : null" [attr.aria-describedby]="errorFor(row) ? errorId(i) : null"
              [placeholder]="'propertiesEditor.valuePlaceholder' | transloco" [name]="'propVal' + i" (ngModelChange)="edited(row)" />
          }
          @if (isUndeclared(row.key)) {
            <span class="prop-undeclared">{{ 'propertiesEditor.notDeclared' | transloco }}</span>
          }
          @if (isRemovable(row)) {
            <button type="button" class="prop-remove" [attr.title]="'propertiesEditor.removeTitle' | transloco"
              [attr.aria-label]="(row.key ? 'propertiesEditor.removeFor' : 'propertiesEditor.removeTitle') | transloco: { key: row.key }"
              (click)="removeRow(i)"><ph-icon name="x" [size]="14"/></button>
          } @else {
            <span class="prop-req">{{ 'propertiesEditor.requiredBadge' | transloco }}</span>
          }
          @if (row.unreadable) {
            <span class="prop-err" role="alert" [id]="errorId(i)">{{ 'propertiesEditor.unreadable' | transloco }}</span>
          } @else if (errorFor(row)) {
            <span class="prop-err" [id]="errorId(i)">{{ errorFor(row) }}</span>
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
  /** The object last emitted: when the parent hands it straight back it is an echo, not a new value. */
  private lastEmitted: Props | null = null;

  ngOnChanges(changes: SimpleChanges): void {
    const change = changes['value'];
    if (change && this.value !== this.lastEmitted) this.rebuild();
  }

  private rebuild(): void {
    const typed = this.typedTexts();
    this.rows = Object.entries(this.value ?? {}).map(([key, val]) => {
      const before = typed.get(key);
      return { key, storedKey: key, val: String(val), filled: String(val ?? ''), added: false, ...(before ? { was: before.was, edited: true } : { was: val }) };
    });
  }

  /**
   * The rows, by key, whose value in the new object is still the text the person typed here: a record that is given another type hands its
   * properties over in a new object, and such a text is not a stored value there. It follows the type that is declared now, or the one its
   * value was stored with. An object that says something else for any key both have is another record, and nothing is carried into it.
   */
  private typedTexts(): Map<string, PropRow> {
    const sent = this.lastEmitted;
    const now = this.value ?? {};
    if (!sent || Object.keys(now).some(k => Object.hasOwn(sent, k) && now[k] !== sent[k])) return new Map();
    return new Map(this.rows
      .map((row): [string, PropRow] => [this.keyOf(row), row])
      .filter(([k, row]) => (row.edited || row.was === undefined) && Object.hasOwn(sent, k) && typeof now[k] === 'string'));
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

  errorId(i: number): string {
    return `${this.uid}-err-${i}`;
  }

  /** The key of the translation that names a value control: with the key when the row has one. */
  valueLabel(row: PropRow): string {
    return row.key.trim() ? 'propertiesEditor.valueFor' : 'propertiesEditor.valueLabel';
  }

  addRow(): void {
    this.rows.push({ key: '', val: '', added: true });
  }

  removeRow(i: number): void {
    this.rows.splice(i, 1);
    // The rows below move into other controls, which do not hold such an entry.
    for (const row of this.rows) if (row.unreadable) this.dropEntry(row);
    this.emit();
  }

  /** The value control of `row` was changed by the person; `unreadable` when the browser cannot read what it holds now. */
  protected edited(row: PropRow, unreadable = false): void {
    row.edited = true;
    row.unreadable = unreadable;
    this.emit();
  }

  /** The person goes into a number or date control; one that was filled anew no longer holds their unreadable entry, and shows the kept value. */
  protected entered(row: PropRow, unreadable: boolean): void {
    if (row.unreadable && !unreadable) this.dropEntry(row);
    const key = this.keyOf(row);
    row.before = Object.hasOwn(this.value ?? {}, key) ? this.value[key] : undefined;
  }

  /** The row shows what it sends, in place of an entry the browser could not read, and sends exactly that until the person types again. */
  private dropEntry(row: PropRow): void {
    row.val = String(row.before ?? '');
    row.was = row.before;
    row.edited = false;
    row.unreadable = false;
  }

  /** The control a value is typed in: a number or date control shows nothing for a stored text it cannot hold, so such a text gets a text control. */
  protected control(row: PropRow): 'number' | 'date' | 'text' {
    const type = this.schema?.[row.key]?.type;
    if (type !== 'number' && type !== 'date') return 'text';
    return !row.filled || SHOWN_BY[type](row.filled) ? type : 'text';
  }

  /** They leave it: a browser reports no change while a control stays empty to it, so a rest that is cleared or begun shows only here. */
  protected left(row: PropRow, unreadable: boolean): void {
    if (unreadable !== !!row.unreadable) this.edited(row, unreadable);
  }

  emit(): void {
    const result: Props = {};
    for (const row of this.rows) {
      const k = this.keyOf(row);
      if (!k) continue;
      const s = this.schema?.[k];
      // A number input holds a number, or null once cleared: read as text here, whatever control the row has now.
      const text = String(row.val ?? '');
      // Two rows of one name: an empty one says nothing about the value the other holds.
      if (text === '' && Object.hasOwn(result, k)) continue;
      if (row.was !== undefined && !row.edited) {
        // Nobody changed it: sent as it is stored, whatever its text or the declared type would make of it (Q-1200).
        result[k] = row.was;
      } else if (row.unreadable) {
        // Not emptied, though the control says so: a save would remove the stored value while the field shows what the person typed.
        result[k] = row.before ?? '';
      } else if (s?.type === 'number') {
        // What a number field holds is a number already. A text comes from a row that had a text field, before it got this key or this type:
        // it becomes the number it says, and "5 kg" stays as typed, never a 5 nobody typed.
        const held: unknown = row.val;
        result[k] = typeof held === 'number' ? held : saysNumber(text.trim()) ? Number(text) : text;
      } else if (s?.type === 'boolean') {
        // "yes" stays as typed for the same reason; an empty one is the "false" the form starts such a property with.
        result[k] = text === 'true' ? true : text === 'false' || text === '' ? false : text;
      } else {
        result[k] = s?.type ? text : inStoredType(row.was, text);
      }
    }
    this.lastEmitted = result;
    this.valueChange.emit(result);
  }
}
