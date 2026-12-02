import { AfterViewChecked, Component, Input, Output, EventEmitter, OnChanges, SimpleChanges, ElementRef, effect, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { PropertySchema } from '../core/api.types';
import { isCompanionOfMarked } from '../core/companion-keys';
import { CompanionRulesService, type CompanionRules } from '../core/companion-rules.service';
import { localRefusalRows } from '../core/refusal-text';
import { PhIconComponent } from './ph-icon.component';

interface PropRow {
  key: string;
  val: string;
  /** A row the person added by hand: always removable, whatever the schema requires. */
  added: boolean;
  /** A language line: its property, the tag as shown (the language part, or the text typed when it is no tag) and its direction. */
  lang?: { property: string; text: string; direction?: 'rtl' | 'ltr' };
  /** A row the editor made to show a group (an empty plain text, the usual unit): not sent until it holds something of its own. */
  made?: boolean;
  /** A unit or tag that is checked on each keystroke: one the record stored, or one the person has left once (design Q7). */
  checked?: boolean;
  /** A language line whose tag was cleared: it keeps the key it had (a stored text is never dropped by emptying its tag) and says so. */
  blank?: boolean;
  /** A language line whose tag names a language another line holds: it keeps the key it had and is not sent under the held one. */
  held?: { by: string; typed: string; language: string };
  /** The value the row was built with (the record's own): what a held or blank line sends under its key, whatever its text says now. */
  was?: string | number | boolean;
}

type Props = Record<string, string | number | boolean>;

/** What the editor shows: a plain row, a property in several languages with its lines, or a quantity with its unit. */
type Item =
  | { kind: 'plain'; row: PropRow }
  | { kind: 'languages'; row: PropRow; langs: PropRow[] }
  | { kind: 'quantity'; row: PropRow; unit: PropRow; usual: string };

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
 * ## Languages and quantities (Q-1004, layout A)
 *
 * A property the type marks for several languages shows its plain text, then one line per language (tag, text, remove); a quantity shows
 * its number with its unit and what it compares as in the usual unit. The state stays the flat list of rows, so what is sent and the
 * removal of a stored key (`deleteFields`, by the drawer) keep their shape; the grouping is a view over it, made once the rules arrive
 * (`CompanionRulesService`, loaded lazily). Until then the rows show flat, every key editable. A key typed by hand into a new row stays
 * where it was typed (design Q11). A tag typed and left is shown canonical and sent under its canonical key; one that is no tag is sent as
 * typed, so the server refuses it and nothing typed is lost.
 *
 * ## Which rows it rebuilds
 *
 * `value` is read when it CHANGES to an object this editor did not just emit. A type change hands it a different object and the
 * rows follow; the echo of the editor's own emission (two-way binding hands every emitted object straight back) is not a change,
 * so a blank row the person just added is not thrown away mid-typing.
 *
 * ## What a refusal does to it
 *
 * `errors` maps a property key to the sentence the server's refusal said about it, framed with its key; `reasons` the bare sentence, shown
 * under a language line or a unit (the green-lit mockup). The key's input is `aria-invalid` and `aria-describedby` points at the sentence.
 * A language line or a unit is also checked here, by the server's own rows (`localRows`): the server's sentence wins for the same key.
 */
@Component({
  selector: 'app-properties-editor',
  standalone: true,
  imports: [FormsModule, TranslocoPipe, PhIconComponent],
  template: `
    <div class="prop-editor">
      @for (item of view(); track item.row; let i = $index) {
        @if (item.kind === 'languages') {
            <div class="prop-row" data-languages>
              <input class="prop-key" type="text" [attr.aria-label]="'propertiesEditor.keyLabel' | transloco"
                [(ngModel)]="item.row.key" [name]="'propKey' + i" [readOnly]="!!schema?.[item.row.key]" (ngModelChange)="emit()" />
              <input class="prop-val" type="text" [(ngModel)]="item.row.val" [name]="'propVal' + i" (ngModelChange)="emit()"
                [attr.aria-label]="'propertiesEditor.valueNoLanguage' | transloco: { key: item.row.key }"
                [attr.aria-invalid]="errorFor(item.row) ? 'true' : null" [attr.aria-describedby]="errorFor(item.row) ? errorId(item.row) : null"
                [placeholder]="'propertiesEditor.valuePlaceholder' | transloco" />
              <button type="button" class="prop-add-lang" (click)="addLanguage(item.row.key)"
                [attr.aria-label]="'propertiesEditor.addLanguageFor' | transloco: { key: item.row.key }">{{ 'propertiesEditor.addLanguage' | transloco }}</button>
              @if (isRemovable(item.row)) {
                <button type="button" class="prop-remove" [attr.title]="'propertiesEditor.removeTitle' | transloco"
                  [attr.aria-label]="'propertiesEditor.removeGroupFor' | transloco: { key: item.row.key }"
                  (click)="removeGroup(item.row.key)"><ph-icon name="x" [size]="14"/></button>
              } @else {
                <span class="prop-req">{{ 'propertiesEditor.requiredBadge' | transloco }}</span>
              }
              @if (errorFor(item.row)) { <span class="prop-err" [id]="errorId(item.row)">{{ errorFor(item.row) }}</span> }
            </div>
            @for (line of item.langs; track line) {
              <div class="prop-lang">
                <input class="prop-tag" type="text" [(ngModel)]="line.lang!.text" [name]="'propTag' + i + '-' + $index"
                  [id]="tagId(line)"
                  [placeholder]="'propertiesEditor.tagPlaceholder' | transloco"
                  [attr.aria-label]="'propertiesEditor.tagLabel' | transloco: { key: item.row.key }"
                  [attr.aria-invalid]="sentenceFor(line) ? 'true' : null" [attr.aria-describedby]="sentenceFor(line) ? errorId(line) : null"
                  (ngModelChange)="onTagInput(line)" (change)="onTagLeave(line)" />
                @if (line.lang!.direction; as dir) {
                  <!-- A button that removes the direction (an action, never a toggle, so no pressed state); its name starts with the text it shows. -->
                  <button type="button" class="prop-dir" (click)="clearDirection(line)"
                    [attr.aria-label]="(dir === 'rtl' ? 'propertiesEditor.rtlLabel' : 'propertiesEditor.ltrLabel') | transloco"
                  >{{ dir }}</button>
                }
                <input class="prop-val" type="text" [(ngModel)]="line.val" [name]="'propLangVal' + i + '-' + $index" (ngModelChange)="emit()"
                  [attr.dir]="line.lang!.direction ?? 'auto'"
                  [attr.aria-label]="'propertiesEditor.valueInLanguage' | transloco: { key: item.row.key, language: languageName(line) }" />
                <button type="button" class="prop-remove prop-lang-remove" (click)="removeLine(line)"
                  [attr.title]="'propertiesEditor.removeLanguage' | transloco: { key: item.row.key, language: languageName(line) }"
                  [attr.aria-label]="'propertiesEditor.removeLanguage' | transloco: { key: item.row.key, language: languageName(line) }"><ph-icon name="x" [size]="14"/></button>
                @if (sentenceFor(line)) { <span class="prop-err" [id]="errorId(line)">{{ sentenceFor(line) }}</span> }
              </div>
            }
          } @else if (item.kind === 'quantity') {
            <div class="prop-row" data-quantity>
              <input class="prop-key" type="text" [attr.aria-label]="'propertiesEditor.keyLabel' | transloco"
                [(ngModel)]="item.row.key" [name]="'propKey' + i" [readOnly]="!!schema?.[item.row.key]" (ngModelChange)="emit()" />
              <input class="prop-val prop-num" type="number" [(ngModel)]="item.row.val" [name]="'propVal' + i" (ngModelChange)="emit()"
                [attr.aria-label]="'propertiesEditor.valueFor' | transloco: { key: item.row.key }"
                [attr.aria-invalid]="errorFor(item.row) ? 'true' : null"
                [attr.aria-describedby]="describedBy(errorFor(item.row) ? errorId(item.row) : null, comparesText(item) ? comparesId(item.row) : null)" />
              <input class="prop-unit" type="text" [(ngModel)]="item.unit.val" [name]="'propUnit' + i" (ngModelChange)="emit()" (change)="item.unit.checked = true; emit()"
                [attr.aria-label]="'propertiesEditor.unitLabel' | transloco: { key: item.row.key }"
                [attr.aria-invalid]="sentenceFor(item.unit) ? 'true' : null"
                [attr.aria-describedby]="describedBy(sentenceFor(item.unit) ? errorId(item.unit) : null, comparesText(item) ? comparesId(item.row) : null)" />
              @if (comparesText(item); as compares) { <span class="prop-compares" [id]="comparesId(item.row)">{{ compares }}</span> }
              @if (isRemovable(item.row)) {
                <button type="button" class="prop-remove" [attr.title]="'propertiesEditor.removeTitle' | transloco"
                  [attr.aria-label]="'propertiesEditor.removeFor' | transloco: { key: item.row.key }"
                  (click)="removeGroup(item.row.key)"><ph-icon name="x" [size]="14"/></button>
              } @else {
                <span class="prop-req">{{ 'propertiesEditor.requiredBadge' | transloco }}</span>
              }
              @if (errorFor(item.row)) { <span class="prop-err" [id]="errorId(item.row)">{{ errorFor(item.row) }}</span> }
              @if (sentenceFor(item.unit)) { <span class="prop-err" [id]="errorId(item.unit)">{{ sentenceFor(item.unit) }}</span> }
              @if (tableFailed()) { <span class="prop-hint">{{ 'propertiesEditor.unitTableFailed' | transloco }}</span> }            </div>
          } @else {
            <div class="prop-row" [attr.data-undeclared]="isUndeclared(item.row.key) ? '' : null">
              <input class="prop-key" type="text" [placeholder]="'propertiesEditor.keyPlaceholder' | transloco"
                [attr.aria-label]="'propertiesEditor.keyLabel' | transloco"
                [(ngModel)]="item.row.key" [name]="'propKey' + i"
                [readOnly]="!isRemovable(item.row) && !!schema?.[item.row.key]"
                (ngModelChange)="emit()" />
              @if (schema?.[item.row.key]?.enum?.length) {
                <select class="prop-val" [(ngModel)]="item.row.val" [name]="'propVal' + i" (ngModelChange)="emit()"
                  [attr.aria-label]="valueLabel(item.row) | transloco: { key: item.row.key }"
                  [attr.aria-invalid]="errorFor(item.row) ? 'true' : null" [attr.aria-describedby]="errorFor(item.row) ? errorId(item.row) : null">
                  @for (opt of schema![item.row.key].enum!; track opt) {
                    <option [value]="opt">{{ opt }}</option>
                  }
                </select>
              } @else if (schema?.[item.row.key]?.type === 'boolean') {
                <select class="prop-val" [(ngModel)]="item.row.val" [name]="'propVal' + i" (ngModelChange)="emit()"
                  [attr.aria-label]="valueLabel(item.row) | transloco: { key: item.row.key }"
                  [attr.aria-invalid]="errorFor(item.row) ? 'true' : null" [attr.aria-describedby]="errorFor(item.row) ? errorId(item.row) : null">
                  <option value="true">true</option>
                  <option value="false">false</option>
                </select>
              } @else if (schema?.[item.row.key]?.type === 'number') {
                <input class="prop-val" type="number" [(ngModel)]="item.row.val"
                  [attr.aria-label]="valueLabel(item.row) | transloco: { key: item.row.key }"
                  [attr.aria-invalid]="errorFor(item.row) ? 'true' : null" [attr.aria-describedby]="errorFor(item.row) ? errorId(item.row) : null"
                  [name]="'propVal' + i" (ngModelChange)="emit()" />
              } @else if (schema?.[item.row.key]?.type === 'date') {
                <input class="prop-val" type="date" [(ngModel)]="item.row.val"
                  [attr.aria-label]="valueLabel(item.row) | transloco: { key: item.row.key }"
                  [attr.aria-invalid]="errorFor(item.row) ? 'true' : null" [attr.aria-describedby]="errorFor(item.row) ? errorId(item.row) : null"
                  [name]="'propVal' + i" (ngModelChange)="emit()" />
              } @else {
                <input class="prop-val" type="text" [(ngModel)]="item.row.val"
                  [attr.aria-label]="valueLabel(item.row) | transloco: { key: item.row.key }"
                  [attr.aria-invalid]="errorFor(item.row) ? 'true' : null" [attr.aria-describedby]="errorFor(item.row) ? errorId(item.row) : null"
                  [placeholder]="'propertiesEditor.valuePlaceholder' | transloco" [name]="'propVal' + i" (ngModelChange)="emit()" />
              }
              @if (isUndeclared(item.row.key)) {
                <span class="prop-undeclared">{{ 'propertiesEditor.notDeclared' | transloco }}</span>
              }
              @if (isRemovable(item.row)) {
                <button type="button" class="prop-remove" [attr.title]="'propertiesEditor.removeTitle' | transloco"
                  [attr.aria-label]="(item.row.key ? 'propertiesEditor.removeFor' : 'propertiesEditor.removeTitle') | transloco: { key: item.row.key }"
                  (click)="removeRow(item.row)"><ph-icon name="x" [size]="14"/></button>
              } @else {
                <span class="prop-req">{{ 'propertiesEditor.requiredBadge' | transloco }}</span>
              }
              @if (errorFor(item.row)) {
                <span class="prop-err" [id]="errorId(item.row)">{{ errorFor(item.row) }}</span>
              }
            </div>
          }
      }
      @if (unitsLoading()) { <span class="prop-hint" role="status">{{ 'propertiesEditor.unitTableLoading' | transloco }}</span> }
      @if (rulesFailed()) { <span class="prop-hint" role="status">{{ 'propertiesEditor.rulesFailed' | transloco }}</span> }
      <button type="button" class="btn btn-sm btn-secondary prop-add" (click)="addRow()">{{ 'propertiesEditor.addButton' | transloco }}</button>
    </div>
  `,
  styles: [`
    .prop-editor { display: flex; flex-direction: column; gap: 4px; min-width: 220px; }
    .prop-row, .prop-lang { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; }
    .prop-lang { padding-inline-start: 114px; }
    @media (max-width: 520px) { .prop-lang { padding-inline-start: 16px; } }
    .prop-key { width: 110px; font-size: 12px; padding: 3px 6px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg-secondary); color: var(--text); min-width: 0; }
    .prop-key[readonly] { opacity: 0.6; cursor: default; }
    .prop-val { flex: 1; font-size: 12px; padding: 3px 6px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg-secondary); color: var(--text); min-width: 0; }
    .prop-num { flex: 0 0 84px; }
    .prop-tag, .prop-unit { font-family: var(--font-mono, monospace); font-size: 11px; padding: 3px 6px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg-secondary); color: var(--text); min-width: 0; }
    .prop-unit { width: 62px; }
    /* A language line is quieter than a property row (the green-lit mockup): its tag is narrower, muted and sits on the page's own fill. */
    .prop-tag { width: 58px; flex: 0 0 auto; padding-block: 2px; border-color: var(--border-muted); background: var(--bg-primary); color: var(--text-secondary); }
    .prop-lang .prop-val { padding-block: 2px; }
    select.prop-val { background: var(--bg-secondary); }
    .prop-val[aria-invalid="true"], .prop-tag[aria-invalid="true"], .prop-unit[aria-invalid="true"] { border-color: var(--error); }
    .prop-dir { font-size: 10px; padding: 0 3px; border: 1px solid var(--border); border-radius: 3px; background: none; color: var(--text-muted); cursor: pointer; flex-shrink: 0; font-family: inherit; }
    .prop-add-lang { font-size: 11px; padding: 2px 0; border: none; background: none; color: var(--info); cursor: pointer; flex-shrink: 0; white-space: nowrap; }
    .prop-compares { font-size: 11px; color: var(--text-muted); flex-shrink: 0; }
    .prop-hint { flex-basis: 100%; font-size: 11px; color: var(--text-muted); }
    .prop-remove { min-width: 24px; height: 24px; padding: 0; border: none; background: none; color: var(--text-muted); cursor: pointer; font-size: 15px; line-height: 1; flex-shrink: 0; }
    .prop-remove:hover { color: var(--error); }
    /* A language line's remove shows on hover and whenever focus is in the line (what hover shows, focus shows); always on touch. */
    .prop-lang-remove { opacity: 0; height: 20px; }
    .prop-lang:hover .prop-lang-remove, .prop-lang:focus-within .prop-lang-remove { opacity: 1; }
    @media (hover: none) { .prop-lang-remove { opacity: 1; } }
    .prop-req { width: 28px; font-size: 10px; color: var(--text-muted); text-align: center; flex-shrink: 0; }
    .prop-undeclared { font-size: 10px; color: var(--warning); border: 1px solid var(--warning); border-radius: 3px; padding: 0 4px; flex-shrink: 0; }
    .prop-err { flex-basis: 100%; font-size: 11px; color: var(--error); overflow-wrap: anywhere; }
    .prop-add { align-self: flex-start; margin-block-start: 2px; font-size: 11px; padding: 2px 8px; }
    @media (forced-colors: active) {
      .prop-undeclared { border-style: dashed; }
      .prop-val[aria-invalid="true"], .prop-tag[aria-invalid="true"], .prop-unit[aria-invalid="true"] { border-width: 2px; }
      .prop-lang-remove { opacity: 1; }
    }
  `]
})
export class PropertiesEditorComponent implements OnChanges, AfterViewChecked {
  @Input() schema?: Record<string, PropertySchema>;
  @Input() required?: string[];
  @Input() value: Props = {};
  /** Property key -> the sentence a refusal said about it, framed with its key. */
  @Input() errors?: Record<string, string> | null;
  /** Property key -> the bare sentence a refusal said about it (no key before it): what a language line and a unit show. */
  @Input() reasons?: Record<string, string> | null;
  @Output() valueChange = new EventEmitter<Props>();

  rows: PropRow[] = [];

  private readonly companions = inject(CompanionRulesService);
  private readonly transloco = inject(TranslocoService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly uid = `prop-editor-${editorSeq++}`;
  private readonly ids = new WeakMap<PropRow, number>();
  private idSeq = 0;
  /** The object last emitted: when the parent hands it straight back it is an echo, not a new value. */
  private lastEmitted: Props | null = null;
  /** The rules the rows were last grouped with: a view is grouped once per arrival of the rules, never mid-typing. */
  private groupedWith: CompanionRules | null = null;
  /** The bare sentences of the local check, by key. */
  private local: Record<string, string> = {};
  /** The line `+ language` just added: its tag field takes focus once it is drawn. */
  private focusNext: PropRow | null = null;

  constructor() {
    // When the rules arrive after the rows were built, the rows are grouped then: nothing typed is lost, nothing is rebuilt.
    effect(() => {
      const rules = this.companions.rules();
      this.companions.table();
      if (rules && rules !== this.groupedWith) this.group(rules);
      this.check();
    });
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['schema']) void this.companions.ensure([this.schema]);
    const change = changes['value'];
    if (change && this.value !== this.lastEmitted) this.rebuild();
    else if (changes['schema']) this.regroup();
  }

  /** The schema changed under the same rows: read them again by the new type's marks. */
  private regroup(): void {
    this.groupedWith = null;
    const rules = this.companions.rules();
    if (rules) this.group(rules);
    this.check();
  }

  private rebuild(): void {
    this.rows = Object.entries(this.value ?? {}).map(([key, val]) => ({ key, val: String(val), added: false, checked: true, was: val }));
    this.groupedWith = null;
    const rules = this.companions.rules();
    if (rules) this.group(rules);
    this.check();
  }

  private marked(): boolean {
    return Object.values(this.schema ?? {}).some(p => p?.carries !== undefined);
  }

  /**
   * Read each row's key by the naming rule, once: a language line keeps its tag as shown, a marked property gets its plain row and a
   * quantity its unit row when the record holds none (made, so not sent until they hold something). Rows typed by hand stay as typed.
   */
  private group(rules: CompanionRules): void {
    this.groupedWith = rules;
    if (!this.marked()) return;
    for (const row of this.rows) {
      if (row.added || row.made || row.lang) continue;
      const read = rules.readKey(row.key, this.schema);
      if (read.kind === 'language') row.lang = { property: read.property, text: read.language, ...(read.direction ? { direction: read.direction } : {}) };
      else if (read.kind === 'badTag') row.lang = { property: read.property, text: read.text };
    }
    for (const [property, s] of Object.entries(this.schema ?? {})) {
      const mark = s?.carries;
      if (!mark) continue;
      const holds = this.rows.some(r => !r.lang && r.key === property);
      const lines = this.rows.some(r => r.lang?.property === property);
      const unitKey = mark.kind === 'quantity' ? rules.unitKey(property) : '';
      const unit = mark.kind === 'quantity' && this.rows.some(r => r.key === unitKey);
      if (!holds && (lines || unit)) this.rows.push({ key: property, val: '', added: false, made: true });
      if (mark.kind === 'quantity' && (holds || unit) && !unit) this.rows.push({ key: unitKey, val: mark.unit, added: false, made: true });
    }
  }

  /** The rows as the person sees them: grouped once the rules have read them, flat before. */
  view(): Item[] {
    const rules = this.groupedWith;
    if (!rules || !this.marked()) return this.rows.map(row => ({ kind: 'plain' as const, row }));
    const items: Item[] = [];
    const taken = new Set<PropRow>();
    for (const row of this.rows) {
      if (taken.has(row)) continue;
      const mark = !row.added && !row.lang ? this.schema?.[row.key]?.carries : undefined;
      if (mark?.kind === 'languages') {
        const langs = this.rows.filter(r => r.lang?.property === row.key);
        langs.forEach(l => taken.add(l));
        items.push({ kind: 'languages', row, langs });
      } else if (mark?.kind === 'quantity') {
        const key = rules.unitKey(row.key);
        const unit = this.rows.find(r => !r.added && r.key === key);
        if (unit) { taken.add(unit); items.push({ kind: 'quantity', row, unit, usual: mark.unit }); }
        else items.push({ kind: 'plain', row });
      } else if (!row.lang) {
        items.push({ kind: 'plain', row });
      }
    }
    // A line whose property row is gone (removed by hand) still shows, as a plain row: nothing stored is hidden.
    for (const row of this.rows) if (row.lang && !taken.has(row)) items.push({ kind: 'plain', row });
    return items;
  }

  /** A key is "not declared" only against a type that declares something; blank keys are not keys yet. */
  isUndeclared(key: string): boolean {
    const k = key.trim();
    if (!k || !this.schema || Object.keys(this.schema).length === 0) return false;
    // A companion of a marked property (`weight@unit`, `label@de`, a refused `label@english`) is the naming rule's, as the server judges it (Q-993).
    const rules = this.companions.rules();
    return rules ? rules.isUndeclared(k, this.schema) : !Object.hasOwn(this.schema, k) && !isCompanionOfMarked(k, this.schema);
  }

  isRemovable(row: PropRow): boolean {
    return row.added || !(this.required?.includes(row.key) ?? false);
  }

  errorFor(row: PropRow): string {
    return this.errors?.[row.key.trim()] ?? '';
  }

  /** The bare sentence under a language line or a unit: the server's for its key, else the local check's once the field was left. */
  sentenceFor(row: PropRow): string {
    // A line this editor holds back from the record says why, whatever key it still carries.
    if (row.blank) return this.transloco.translate('propertiesEditor.tagRequired');
    if (row.held && row.lang) {
      const rules = this.companions.rules();
      const [said] = rules ? localRefusalRows(this.transloco, '', [rules.repeatedRow(row.lang.property, row.held.language, row.held.by, `${row.lang.property}@${row.held.typed}`)]) : [];
      if (said) return said.reason;
    }
    const k = row.key.trim();
    if (!k) return '';
    const server = this.reasons?.[k] ?? this.errors?.[k];
    if (server) return server;
    return row.checked ? this.local[k] ?? '' : '';
  }

  errorId(row: PropRow): string {
    let n = this.ids.get(row);
    if (n === undefined) { n = this.idSeq++; this.ids.set(row, n); }
    return `${this.uid}-err-${n}`;
  }

  tagId(row: PropRow): string {
    return `${this.errorId(row)}-tag`;
  }

  comparesId(row: PropRow): string {
    return `${this.errorId(row)}-as`;
  }

  describedBy(...ids: (string | null)[]): string | null {
    const out = ids.filter(Boolean).join(' ');
    return out || null;
  }

  /** The key of the translation that names a value control: with the key when the row has one. */
  valueLabel(row: PropRow): string {
    return row.key.trim() ? 'propertiesEditor.valueFor' : 'propertiesEditor.valueLabel';
  }

  /** A language's name in the reader's language (`German` for de), the tag itself when the browser has none. */
  languageName(row: PropRow): string {
    const tag = row.lang?.text.trim() ?? '';
    if (!tag) return '';
    try {
      return new Intl.DisplayNames([this.transloco.getActiveLang() || 'en'], { type: 'language' }).of(tag) ?? tag;
    } catch {
      return tag;
    }
  }

  tableFailed(): boolean {
    return this.companions.table() === 'failed';
  }

  /** A quantity is marked and the rules or the unit table are still on their way: its unit is not judged yet. */
  unitsLoading(): boolean {
    const quantity = Object.values(this.schema ?? {}).some(p => p?.carries?.kind === 'quantity');
    return quantity && !this.companions.rulesFailed() && (!this.companions.rules() || this.companions.table() === null);
  }

  /** The rules module did not load for a marked property: nothing here is checked, and Save checks it. */
  rulesFailed(): boolean {
    return this.marked() && this.companions.rulesFailed();
  }

  /** "compares as 0.3 kg": shown when the unit differs from the usual one and converts. */
  comparesText(item: Extract<Item, { kind: 'quantity' }>): string {
    const rules = this.companions.rules();
    const table = this.companions.table();
    const unit = item.unit.val.trim() || item.usual;
    if (!rules || !table || table === 'failed' || unit === item.usual) return '';
    let n: number | null = null;
    try { n = rules.comparesAs(item.row.val, unit, item.usual, table); } catch { n = null; }
    if (n === null) return '';
    const value = new Intl.NumberFormat(this.transloco.getActiveLang() || 'en', { maximumSignificantDigits: 10 }).format(n);
    return this.transloco.translate('propertiesEditor.comparesAs', { value, unit: item.usual });
  }

  addRow(): void {
    this.rows.push({ key: '', val: '', added: true });
  }

  /** `+ language`: an empty line under the property; its tag field takes focus. Not sent until it has a tag. */
  addLanguage(property: string): void {
    const line: PropRow = { key: '', val: '', added: false, lang: { property, text: '' } };
    const last = this.rows.reduce((at, r, i) => (r.key === property || r.lang?.property === property ? i : at), this.rows.length - 1);
    this.rows.splice(last + 1, 0, line);
    this.focusNext = line;
  }

  /** The tag field of the line `+ language` just added takes focus once it is drawn. */
  ngAfterViewChecked(): void {
    if (!this.focusNext) return;
    const field = this.host.nativeElement.ownerDocument.getElementById(this.tagId(this.focusNext));
    if (!field) return;
    this.focusNext = null;
    field.focus();
  }

  /** A tag typed: a line already showing a sentence is checked again on each keystroke (design Q7). */
  onTagInput(line: PropRow): void {
    if (line.checked) { this.onTagLeave(line); return; }
    // Typed and not left yet: the line is already sent under its key (a save before the field is left, by keyboard, loses nothing); what it
    // shows and what is said about it wait for the field to be left.
    const rules = this.companions.rules();
    const text = line.lang?.text.trim() ?? '';
    if (!rules || !line.lang) return;
    if (!text) { line.key = ''; this.emit(); return; }
    const key = rules.languageKey(line.lang.property, text, line.lang.direction);
    line.key = this.holderOf(line, rules, text, key) ? '' : key;
    this.emit();
  }

  /**
   * The line that already sends this language of the property, or undefined: two keys of one language are one language, whatever their
   * case or direction (`label@DE`, `label@de`; `label@ar`, `label@ar--rtl`), the server's `language_repeated`. A tag that is no tag is
   * a language of nothing, so only the same key holds it. A line is judged by the key it sends under, so a held or blank line that keeps
   * its stored key still holds that key's language.
   */
  private holderOf(line: PropRow, rules: CompanionRules, text: string, key: string): PropRow | undefined {
    const property = line.lang?.property ?? '';
    const language = rules.tagView(text)?.language;
    return this.rows.find(r => {
      if (r === line || !r.lang) return false;
      if (language === undefined) return r.key === key;
      const read = rules.readKey(r.key, this.schema);
      return read.kind === 'language' && read.property === property && read.language === language;
    });
  }

  /**
   * A tag left. A valid one is shown as its language part and keyed canonically, keeping the direction the line had unless the typed text
   * states one; one that is no tag keeps its text, keyed as typed. Three things never drop a stored text: a cleared tag and a tag of a
   * language another line holds keep the key the line had (and say why, `sentenceFor`), and a tag typed over a stored one keeps its direction.
   */
  onTagLeave(line: PropRow): void {
    this.settleTag(line);
    this.emit();
  }

  private settleTag(line: PropRow): void {
    const rules = this.companions.rules();
    const lang = line.lang;
    if (!rules || !lang) return;
    const text = lang.text.trim();
    line.checked = true;
    line.blank = !text;
    line.held = undefined;
    if (!text) return;
    const view = rules.tagView(text);
    const direction = view?.direction ?? lang.direction;
    const key = rules.languageKey(lang.property, text, view?.direction ? undefined : lang.direction);
    const holder = this.holderOf(line, rules, text, key);
    if (holder) { line.held = { by: holder.key, typed: text, language: view?.language ?? text }; return; }
    line.key = key;
    if (view) line.lang = { property: lang.property, text: view.language, ...(direction ? { direction } : {}) };
  }

  /** A line was removed: a line that was held back by it, or by a key since changed, is read again. */
  private settleHeld(): void {
    for (const line of this.rows) if (line.held) this.settleTag(line);
  }

  /** The direction mark pressed: the direction is removed, the language kept. */
  clearDirection(line: PropRow): void {
    const rules = this.companions.rules();
    if (!rules || !line.lang) return;
    line.lang = { property: line.lang.property, text: line.lang.text };
    line.key = rules.languageKey(line.lang.property, line.lang.text);
    this.emit();
  }

  removeLine(line: PropRow): void {
    this.rows = this.rows.filter(r => r !== line);
    this.settleHeld();
    this.emit();
  }

  /** Remove a marked property with every language or its unit. */
  removeGroup(property: string): void {
    const unitKey = this.groupedWith?.unitKey(property);
    this.rows = this.rows.filter(r => r.added || (r.key !== property && r.lang?.property !== property && r.key !== unitKey));
    this.emit();
  }

  removeRow(row: PropRow): void {
    this.rows = this.rows.filter(r => r !== row);
    this.emit();
  }

  emit(): void {
    const result: Props = {};
    const units: PropRow[] = [];
    for (const row of this.rows) {
      const k = row.key.trim();
      if (!k) continue;
      if (row.made && row.val === '') continue;
      // A line held back or without a tag is not edited as far as the record goes: the text the record stored stays under its key, and a
      // line that stored nothing sends nothing (what was typed into it is kept on screen, not stored under a key it does not own).
      if (row.lang && (row.held || row.blank)) {
        if (row.was !== undefined) result[k] = row.was;
        continue;
      }
      const s = this.schema?.[k];
      if (!row.added && !row.lang && this.groupedWith?.readKey(k, this.schema).kind === 'unit') { units.push(row); continue; }
      if (s?.type === 'number') {
        // A number input holds a number, or null once cleared (what the form control reads from an empty field): an empty one is `''`, never null
        // or 0, so the writers that drop an empty optional property send nothing for it.
        const raw = row.val as unknown;
        const text = raw === null || raw === undefined ? '' : String(raw);
        const n = parseFloat(text);
        result[k] = text.trim() === '' ? '' : isNaN(n) ? text : n;
      } else if (s?.type === 'boolean') {
        result[k] = row.val === 'true';
      } else {
        result[k] = row.val;
      }
    }
    // A unit the editor made (the usual unit shown in an empty field) is sent beside a number only, and not when it is the usual unit: that is no
    // statement. A unit the record stored is kept as stored, with a number or without one: only its own emptied field removes it.
    for (const row of units) {
      const read = this.groupedWith!.readKey(row.key.trim(), this.schema);
      const property = read.kind === 'unit' ? read.property : '';
      const usual = this.schema?.[property]?.carries;
      const text = String(row.val ?? '').trim();
      const number = result[property];
      if (!text) continue;
      if (row.made && (number === undefined || number === '' || (usual?.kind === 'quantity' && text === usual.unit))) continue;
      result[row.key.trim()] = text;
    }
    this.lastEmitted = result;
    this.check(result);
    this.valueChange.emit(result);
  }

  /** The local check: the server's companion rows for what the editor holds, worded by the client's one row builder, bare. */
  private check(props?: Props): void {
    const rules = this.companions.rules();
    if (!rules || !this.marked()) { this.local = {}; return; }
    const table = this.companions.table();
    const values = props ?? this.lastEmitted ?? this.value ?? {};
    // A line whose tag is no tag is held under its raw key: judged here as the server would.
    const rows = rules.localRows(values, this.schema, table && table !== 'failed' ? table : null);
    const out: Record<string, string> = {};
    for (const r of localRefusalRows(this.transloco, '', rows)) if (r.key) out[r.key] = r.reason;
    this.local = out;
  }
}
