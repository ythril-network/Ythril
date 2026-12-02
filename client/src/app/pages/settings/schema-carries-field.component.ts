/**
 * "What a value carries" for one property of a type (Q-1005): just the value, text in several languages, or a quantity with its usual
 * UCUM unit, the first field of the property's detail card in the schema editor.
 *
 * ## What it prevents
 *
 * The schema save refuses a languages mark on a type other than `string`, a quantity on a type other than `number`, an unknown usual unit,
 * and a stored mark removed or changed. An editor that offered those choices would let a person draft what Save then refuses with a
 * sentence about a field they were not looking at. Here a choice the save would refuse is disabled, its reason said under the group
 * (`carriesAllowed`), and the usual unit is checked while it is typed from the same table and converter the server runs: described when it
 * is a unit (`describeUcum`), and refused in the server's own words (`unit_unknown`, worded by the client's one row builder) once the field
 * is left on a code that is none.
 *
 * It edits the entry IN PLACE, as the rest of the schema editor does; its host owns the draft.
 */
import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { CompanionRulesService } from '../../core/companion-rules.service';
import { localRefusalRows } from '../../core/refusal-text';
import type { TypeSchemaState } from './space-settings-state.service';
import { carriesAllowed, carriesChoice, setCarries, type CarriesBlock, type CarriesChoice } from './type-schema-edits';
import { SCHEMA_MD_STYLES } from './schema-styles';

type PropEntry = TypeSchemaState['propertySchemas'][number];

let fieldSeq = 0;

@Component({
  selector: 'app-schema-carries-field',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, TranslocoPipe],
  styles: [SCHEMA_MD_STYLES,
    '.carries { border:0; padding:0; margin:0 0 8px; min-width:0; } .carries legend { font-size:11px; color:var(--text-secondary); padding:0; margin-bottom:4px; }'
      + ' .carries-segs { display:flex; flex-wrap:wrap; gap:4px; } .carries-seg { display:inline-flex; align-items:center; gap:4px; font-size:12px; padding:2px 8px; border:1px solid var(--border); border-radius:4px; cursor:pointer; }'
      + ' .carries-seg.is-on { border-color:var(--accent); color:var(--text-primary); } .carries-seg.is-off { opacity:0.55; cursor:default; }'
      + ' .carries-unit-field { margin:6px 0 0; } .carries-unit { font-family:var(--font-mono); max-width:160px; } .carries-unit[aria-invalid="true"] { border-color:var(--error); }'
      + ' .carries-unit-said.is-invalid { color:var(--error); } .carries-reason, .carries-unit-said { overflow-wrap:anywhere; } .carries-seg { max-width:100%; }'
      + ' @media (forced-colors: active) { .carries-unit[aria-invalid="true"] { border-width:2px; } }'],
  template: `
    @let p = entry();
    <!-- One of three, a native radio group (WAI-ARIA APG radio group): a choice the save would refuse is disabled, its reason said under the group. -->
    <fieldset class="carries" role="radiogroup" [attr.aria-describedby]="describedBy()">
      <legend>{{ 'spaces.schema.carries.legend' | transloco }}</legend>
      <div class="carries-segs">
        @for (c of CARRIES; track c) {
          <label class="carries-seg" [class.is-on]="choice() === c" [class.is-off]="allowed()[c] !== null">
            <input type="radio" [name]="id" [value]="c" [checked]="choice() === c" [disabled]="allowed()[c] !== null" (change)="choose(c)" />
            {{ 'spaces.schema.carries.' + c | transloco }}
          </label>
        }
      </div>
      @for (r of reasons(); track r.id) { <div class="sch-hint carries-reason" [id]="r.id">{{ r.text }}</div> }
      @if (p.s.carries?.kind === 'quantity') {
        <div class="field carries-unit-field">
          <label [for]="id + '-unit'">{{ 'spaces.schema.carries.unitLabel' | transloco }}</label>
          <input type="text" class="carries-unit" [id]="id + '-unit'" [ngModel]="unit()" (ngModelChange)="setUnit($event)"
            (change)="left = true" [attr.aria-describedby]="id + '-said'" [attr.aria-invalid]="said().invalid ? 'true' : null" />
          @if (said(); as s) {
            <div class="sch-hint carries-unit-said" [class.is-invalid]="s.invalid" [id]="id + '-said'"
              [attr.aria-live]="s.invalid ? 'polite' : null">{{ s.before }}@if (s.name) {<span lang="en">{{ s.name }}</span>}{{ s.after }}</div>
          }
        </div>
      }
    </fieldset>
  `,
})
export class SchemaCarriesFieldComponent {
  private readonly transloco = inject(TranslocoService);
  private readonly companions = inject(CompanionRulesService);
  /** The property being edited, in place. */
  readonly entry = input.required<PropEntry>();
  protected readonly CARRIES: readonly CarriesChoice[] = ['value', 'languages', 'quantity'];
  /** The radios' name and the ids of what they are described by: unique on the page, a page lists several types. */
  protected readonly id = `sch-carries-${fieldSeq++}`;
  /** The usual unit was left once: a code that is none is said from then on, never on the way to a valid one (design Q7). */
  protected left = false;

  protected choice(): CarriesChoice { return carriesChoice(this.entry().s); }
  protected allowed(): Record<CarriesChoice, CarriesBlock | null> { return carriesAllowed(this.entry()); }

  /** The reasons for the choices that cannot be made, each once, with the id the group is described by. */
  protected reasons(): { id: string; text: string }[] {
    const p = this.entry();
    const blocks = [...new Set(Object.values(carriesAllowed(p)).filter((b): b is CarriesBlock => b !== null))];
    return blocks.map(b => ({
      id: `${this.id}-${b}`,
      text: this.transloco.translate(b === 'quantityNeedsNumber' && p.s.type === undefined ? 'spaces.schema.carries.quantityNeedsNumberAny' : `spaces.schema.carries.${b}`, { type: p.s.type ?? '' }),
    }));
  }

  protected describedBy(): string | null {
    return this.reasons().map(r => r.id).join(' ') || null;
  }

  protected choose(choice: CarriesChoice): void {
    const p = this.entry();
    setCarries(p, choice);
    // The rules judge a clash of a declared name with a marked property, so any mark loads them (the unit table only a quantity's).
    if (choice !== 'value') void this.companions.ensure([{ [p.key]: p.s }]);
  }

  protected unit(): string {
    const c = this.entry().s.carries;
    return c?.kind === 'quantity' ? c.unit : '';
  }

  protected setUnit(unit: string): void {
    const s = this.entry().s;
    if (s.carries?.kind === 'quantity') s.carries = { kind: 'quantity', unit: String(unit ?? '').trim() };
  }

  /**
   * The line under the usual unit: required when empty, the unit described from the table when it is one (the name split out to be marked
   * `lang="en"`: UCUM's names are English data), the server's `unit_unknown` sentence once the field was left on a code that is none, or that
   * the table did not load (Save checks it).
   */
  protected said(): { before: string; name: string; after: string; invalid: boolean } {
    const plain = (text: string, invalid = false) => ({ before: text, name: '', after: '', invalid });
    const unit = this.unit();
    if (!unit) return plain(this.transloco.translate('spaces.schema.carries.unitRequired'));
    const rules = this.companions.rules();
    const table = this.companions.table();
    if (this.companions.rulesFailed()) return plain(this.transloco.translate('propertiesEditor.rulesFailed'));
    if (table === 'failed') return plain(this.transloco.translate('propertiesEditor.unitTableFailed'));
    if (!rules || !table) return plain(this.transloco.translate('propertiesEditor.unitTableLoading'));
    const d = rules.describeUnit(unit, table);
    if (!d.ok) {
      if (!this.left) return plain('');
      const [row] = localRefusalRows(this.transloco, '', [{ field: `properties.${rules.unitKey(this.entry().key)}`, code: 'unit_unknown', params: d.params }]);
      return plain(row?.reason ?? '', true);
    }
    if (!d.comparesWithOthers) return plain(this.transloco.translate('spaces.schema.carries.unitOnlyItself', { code: d.code }));
    const examples = new Intl.ListFormat(this.transloco.getActiveLang() || 'en', { type: 'disjunction' }).format([...d.examples]);
    // UCUM's name and property are English data: each is split out of its sentence to be marked `lang="en"`.
    const mark = String.fromCharCode(0);
    if (!d.name) {
      const [before = '', after = ''] = this.transloco.translate('spaces.schema.carries.unitDescribedNoName', { code: d.code, property: mark, examples }).split(mark);
      return { before, name: d.property ?? '', after, invalid: false };
    }
    const [before = '', after = ''] = this.transloco.translate('spaces.schema.carries.unitDescribed', { name: mark, examples }).split(mark);
    return { before, name: d.name, after, invalid: false };
  }
}
