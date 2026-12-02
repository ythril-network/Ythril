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
 * A stored quantity's usual unit may change (the save stamps the old unit onto the values stored without one, Q-1002), and the field says what that
 * does before Save: how many records keep what they say (the host's count, asked once per property), that nothing changes when a layer fixes the
 * unit, or that a unit of another kind does not compare (the client's row for `usual_unit_not_comparable`, the code the save refuses it with). After
 * the save it says how many records the stamp left out of the new bounds.
 *
 * It edits the entry IN PLACE, as the rest of the schema editor does; its host owns the draft.
 */
import { ChangeDetectionStrategy, Component, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { catchError, of, type Observable } from 'rxjs';
import { CompanionRulesService } from '../../core/companion-rules.service';
import type { UnitStampNotice } from '../../core/conversion.types';
import { unitNotComparableSentence } from '../../core/conversion-step-words';
import { PluralText } from '../../core/plural-text.service';
import { localRefusalRows } from '../../core/refusal-text';
import { hasOutOfBounds, outOfBoundsText } from '../../core/unit-stamp-words';
import type { TypeSchemaState } from './space-settings-state.service';
import { carriesAllowed, carriesChoice, setCarries, type CarriesBlock, type CarriesChoice } from './type-schema-edits';
import { SCHEMA_MD_STYLES } from './schema-styles';

type PropEntry = TypeSchemaState['propertySchemas'][number];

let fieldSeq = 0;

/** A network layer that fixes a property's usual unit: the unit the space runs on, and the network that supplies it. */
export interface LayerUnit { unit: string; networkLabel: string }

/** What a changed usual unit of a stored quantity does, as far as the editor can say before Save. */
type UnitChange =
  | { kind: 'layer'; layer: LayerUnit }
  | { kind: 'notComparable' }
  | { kind: 'count'; unit: string; was: string };

/** The count of the records a change keeps as they are: being asked, read, or not readable. */
type HeldCount = 'counting' | number | null;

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
      + ' .carries-unit-said.is-invalid, .carries-unit-change.is-invalid { color:var(--error); } .carries-unit-said, .carries-unit-change, .carries-unit-bounds { margin-top:4px; } .carries-reason, .carries-unit-said, .carries-unit-change, .carries-unit-bounds { overflow-wrap:anywhere; } .carries-seg { max-width:100%; }'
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
            (change)="left = true" [attr.aria-describedby]="unitDescribedBy()" [attr.aria-invalid]="said().invalid || changeSaid()?.invalid ? 'true' : null" />
          @if (said(); as s) {
            <div class="sch-hint carries-unit-said" [class.is-invalid]="s.invalid" [id]="id + '-said'"
              [attr.aria-live]="s.invalid ? 'polite' : null">{{ s.before }}@if (s.name) {<span lang="en">{{ s.name }}</span>}{{ s.after }}</div>
          }
        </div>
      }
      @if (p.s.carries?.kind === 'quantity') {
        <!-- What a changed usual unit does to the records, before Save (the count, or that a layer fixes the unit, or that the kind is another)... -->
        @if (changeSaid(); as c) {
          <div class="sch-hint carries-unit-change" [class.is-invalid]="c.invalid" [id]="id + '-change'" aria-live="polite">{{ c.text }}</div>
        }
        <!-- ...and, after the save, the records it left out of the new bounds. -->
        @if (boundsSaid(); as b) {
          <div class="sch-hint carries-unit-bounds" [id]="id + '-bounds'">{{ b }}</div>
        }
      }
    </fieldset>
  `,
})
export class SchemaCarriesFieldComponent {
  private readonly transloco = inject(TranslocoService);
  private readonly companions = inject(CompanionRulesService);
  private readonly plural = inject(PluralText);
  /** The property being edited, in place. */
  readonly entry = input.required<PropEntry>();
  /** The type's name, for the sentences about its records. */
  readonly typeName = input<string>('');
  /** Counts the records a changed usual unit keeps as they are (the host's, over this type); none given: no count is shown. */
  readonly countHolding = input<((property: string) => Observable<number | null>) | null>(null);
  /** A layer that fixes this property's unit: the effective unit does not change with the own one, so nothing is stamped. */
  readonly layerUnit = input<LayerUnit | null>(null);
  /** What the last accepted save answered for this property's unit stamp. */
  readonly stamp = input<UnitStampNotice | null>(null);
  /** The counts asked, by property and stored unit: the count does not depend on the draft unit, so a keystroke asks nothing new. */
  private readonly held = signal<Readonly<Record<string, HeldCount>>>({});
  /** The usual unit changed (a keystroke, a choice): the effect below asks again whether a count is owed. */
  private readonly tick = signal(0);

  constructor() {
    // The rules and the table may arrive after the unit was typed: the count is then asked when they are there.
    effect(() => {
      this.tick(); this.companions.rules(); this.companions.table();
      untracked(() => this.askCount());
    });
  }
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
    this.tick.update(n => n + 1);
  }

  protected unit(): string {
    const c = this.entry().s.carries;
    return c?.kind === 'quantity' ? c.unit : '';
  }

  protected setUnit(unit: string): void {
    const s = this.entry().s;
    if (s.carries?.kind === 'quantity') s.carries = { kind: 'quantity', unit: String(unit ?? '').trim() };
    this.tick.update(n => n + 1);
    this.askCount();
  }

  /**
   * What the change of this stored quantity's usual unit does, when the draft unit is a unit that differs from the stored one: nothing when a layer
   * fixes the unit (the effective unit stays), a refusal when the two do not compare (kg to m), otherwise the records it keeps. `null` for no change, an
   * unreadable unit (its own line says why) and while the table is not there. A layer is asked first: it decides the effective unit, so the save
   * neither stamps nor refuses what the own unit does.
   */
  private change(): UnitChange | null {
    const p = this.entry();
    const now = p.s.carries;
    const was = p._storedCarries;
    if (now?.kind !== 'quantity' || was?.kind !== 'quantity' || !now.unit || now.unit === was.unit) return null;
    const rules = this.companions.rules();
    const table = this.companions.table();
    if (!rules || !table || table === 'failed' || !rules.describeUnit(now.unit, table).ok) return null;
    const layer = this.layerUnit();
    if (layer) return { kind: 'layer', layer };
    if (!rules.unitsCompare(was.unit, now.unit, table)) return { kind: 'notComparable' };
    return { kind: 'count', unit: now.unit, was: was.unit };
  }

  /**
   * The name the property's records are stored under: the one it had when the schema was opened or last saved. A property renamed in this sitting is
   * still stored under its old name until the rename's run reaches it, and the save's stamp counts and writes under that name, so the count asked
   * before Save does too (final review, N9).
   */
  private storedName(): string { const p = this.entry(); return p._was ?? p.key; }

  private heldKey(was: string): string { return `${this.storedName()}|${was}`; }

  /** Asks the host for the count once per property and stored unit, when a change keeps records and nobody asked yet. A failure is `null`, never zero. */
  private askCount(): void {
    const ask = this.countHolding();
    const c = this.change();
    if (!ask || c?.kind !== 'count') return;
    const key = this.heldKey(c.was);
    if (key in this.held()) return;
    this.held.update(h => ({ ...h, [key]: 'counting' }));
    ask(this.storedName()).pipe(catchError(() => of(null))).subscribe(n => this.held.update(h => ({ ...h, [key]: typeof n === 'number' ? n : null })));
  }

  /** The line under the unit about what the change does to the records (the design's Q9 count, the layer's "nothing changes", the other-kind refusal). */
  protected changeSaid(): { text: string; invalid: boolean } | null {
    const c = this.change();
    if (!c) return null;
    const lang = this.transloco.getActiveLang() || 'en';
    const type = this.typeName();
    if (c.kind === 'layer') return { text: this.transloco.translate('spaces.schema.unitChange.layerFixed', { network: c.layer.networkLabel, unit: c.layer.unit }), invalid: false };
    if (c.kind === 'notComparable') {
      return { text: unitNotComparableSentence(this.transloco, lang), invalid: true };
    }
    const n = this.held()[this.heldKey(c.was)];
    const words = { type, property: this.storedName(), unit: c.unit };
    if (n === undefined || n === 'counting') return { text: this.transloco.translate('spaces.schema.unitChange.counting', words), invalid: false };
    if (n === null) return { text: this.transloco.translate('spaces.schema.unitChange.unknown', words), invalid: false };
    if (n === 0) return { text: this.transloco.translate('spaces.schema.unitChange.none', words), invalid: false };
    return { text: this.plural.text('spaces.schema.unitChange.count', n, words), invalid: false };
  }

  /** After the save: the records the stamp left out of the new bounds, said under the unit they are read in. `null` when none, or the unit has moved on since. */
  protected boundsSaid(): string | null {
    const s = this.stamp();
    const beyond = s?.outOfBounds;
    const p = this.entry();
    if (!s || !hasOutOfBounds(beyond)) return null;
    const unit = p.s.carries?.kind === 'quantity' ? p.s.carries.unit : '';
    if (s.to !== '' && s.to !== unit) return null;
    return outOfBoundsText(this.plural, this.transloco, beyond, { type: this.typeName(), property: p.key, unit: s.to || unit });
  }

  /** The lines the usual unit field is described by, each only while it is there. */
  protected unitDescribedBy(): string {
    return [`${this.id}-said`, ...(this.changeSaid() ? [`${this.id}-change`] : []), ...(this.boundsSaid() ? [`${this.id}-bounds`] : [])].join(' ');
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
