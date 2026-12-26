/**
 * The Data model tab's right panel (bundle-431, Q-1058; design 3, 8.6, 9.8, 9.9, 10.7, 10.8): the selected item's schema.
 *
 * - A type: its description, its record count as the link to the Entities tab filtered to it (`typeRecordsLink`), one row per field (name,
 *   type, description, required, allowed values, pattern), its rules as sentences (`schemaRuleWords`), its relationships. For a token that may
 *   change the schema, the pencil, which emits `editType`.
 * - A line: its relationships, each with its description where the edge type's schema has one. A kind: its totals.
 * - Nothing selected: nothing.
 *
 * The rows come from the ER model; description, allowed values and pattern from the meta's schema of the type the field is declared on (its
 * own, or the `inheritedFrom` type, which the row names). The meta is the shell's (`BrainStore.spaceMeta`), never read again here.
 *
 * ## What it prevents
 *
 * A schema read off an inherited object property (a type named `constructor` or `__proto__`): every read of a name-keyed map is `Object.hasOwn`
 * first. A panel that says the schema could not be read when nothing failed: without a meta it draws what the ER model alone gives, and it says so
 * once, only when the read failed (`metaFailed`), not while it is still out and not of a space that stores no schema (a meta without `typeSchemas`).
 * Rules that read as if every record met them, in a space whose validation is off: a sentence above them says so (`rulesUnchecked`).
 * A page that stands still while a list with a row for each of thousands of types is made: such a list is filled a part at a time (`rowsInTurns`,
 * Q-1121).
 */
import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import type { PropertySchema, SpaceMetaResponse, TypeSchema } from '../../../core/api.types';
import type { ErModel } from '../../../core/er-model.types';
import { ActiveLanguage } from '../../../core/active-language';
import { typeRecordsLink } from '../../../core/brain-links';
import { pageTranslator } from '../../../core/page-translator';
import { formatCount } from '../../../core/plural-text';
import { PluralText } from '../../../core/plural-text.service';
import { schemaRuleWords } from '../../../core/schema-rule-words';
import { PhIconComponent } from '../../../shared/ph-icon.component';
import type { KindKey, SceneModel } from './er-scene-model';
import { rowsInTurns } from './one-a-turn';
import { kindRowsOf, pairLinesOf, type PairLine } from './pair-rows';
import { selectionName, type Selection } from './selection';

/** The value of `key` in a name-keyed map, only when the map holds it itself: never a property its prototype lends (`constructor`, `__proto__`). */
function ownOf<T>(map: Readonly<Record<string, T>> | null | undefined, key: string): T | undefined {
  return map && Object.hasOwn(map, key) ? map[key] : undefined;
}

/** One field of the selected type, as its row draws it. */
interface FieldRow {
  name: string;
  type: string | undefined;
  description: string | undefined;
  required: boolean;
  values: string | null;
  pattern: string | undefined;
  /** The type the field is inherited from; absent on a field the type declares itself. */
  from: string | undefined;
}
/** A relationship of the selected type: its two ends, which of them is a name that picks it, and its label and count. */
interface RelRow { from: string; to: string; label: string; count: number; pickFrom: boolean; pickTo: boolean }
/** A relationship of the selected line, with its edge type's description where the schema has one. */
interface PairRow extends PairLine { description: string | undefined }

@Component({
  selector: 'app-details-panel',
  standalone: true,
  imports: [TranslocoPipe, RouterLink, PhIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [`
    :host { display: block; font-size: 12.5px; color: var(--text-primary); }
    .dp-head { position: sticky; top: 0; z-index: 1; display: flex; align-items: flex-start; gap: 6px; padding: 10px 12px 8px; background: var(--bg-secondary);
      border-bottom: 1px solid var(--border); }
    .dp-subject { flex: 1 1 auto; min-width: 0; margin: 0; font-size: 13px; font-weight: 600; overflow-wrap: anywhere; }
    .dp-edit { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 22px; padding: 0; border: 1px solid var(--border);
      border-radius: 4px; background: var(--bg-elevated, var(--bg-secondary)); color: var(--text-secondary); cursor: pointer; }
    .dp-edit:hover { color: var(--accent); }
    .dp-edit:focus-visible, .dp-name:focus-visible, .dp-count:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    section { padding: 8px 12px; border-bottom: 1px solid var(--border); }
    h4 { margin: 0 0 6px; font-size: 11.5px; font-weight: 600; color: var(--text-secondary); text-transform: uppercase; letter-spacing: 0.04em; }
    p { margin: 0 0 6px; }
    ul { list-style: none; margin: 0; padding: 0; }
    li { padding: 3px 0; }
    .dp-description { overflow-wrap: anywhere; }
    .dp-count { color: var(--accent); font-variant-numeric: tabular-nums; }
    .dp-note, .dp-schema-unavailable, .dp-label, .dp-field-from, .dp-rel-desc { color: var(--text-secondary); }
    .dp-schema-unavailable { color: var(--warning, var(--text-secondary)); }
    .dp-field-line { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px; }
    .dp-field-name { font-weight: 600; overflow-wrap: anywhere; }
    .dp-field-type { color: var(--text-secondary); font-family: var(--font-mono, monospace); }
    .dp-field-required { color: var(--accent); font-size: 11px; }
    .dp-field-from { font-style: italic; }
    .dp-field-pattern { font-family: var(--font-mono, monospace); overflow-wrap: anywhere; }
    .dp-sub { margin: 2px 0 0; overflow-wrap: anywhere; }
    .dp-rules li { overflow-wrap: anywhere; }
    .dp-name { all: unset; cursor: pointer; color: var(--accent); overflow-wrap: anywhere; border-radius: 3px; }
    .dp-name:hover { text-decoration: underline; }
    .dp-arrow { color: var(--text-secondary); }
    .dp-nums { margin-left: 6px; color: var(--text-secondary); font-variant-numeric: tabular-nums; }
    .dp-rel-desc { margin: 2px 0 0; }
  `],
  template: `
    @if (selection(); as sel) {
      <div class="dp-head">
        <h3 class="dp-subject">{{ subject() }}</h3>
        @if (typeView(); as t) {
          @if (canEdit() && t.inModel) {
            <button type="button" class="dp-edit" [attr.aria-label]="((t.declared ? 'brain.dataModel.editSchema' : 'brain.dataModel.declareSchema') | transloco) + ' ' + t.name"
              [attr.title]="((t.declared ? 'brain.dataModel.editSchema' : 'brain.dataModel.declareSchema') | transloco) + ' ' + t.name" (click)="editType.emit(t.name)">
              <ph-icon [name]="t.declared ? 'pencil-simple' : 'plus'" [size]="12" />
            </button>
          }
        }
      </div>
      @if (metaFailed() && sel.kind !== 'record-kind') {
        <section><p class="dp-schema-unavailable">{{ 'brain.dataModel.details.schemaUnavailable' | transloco }}</p></section>
      }
      @if (typeView(); as t) {
        <section>
          @if (t.description) { <p class="dp-description">{{ t.description }}</p> }
          @if (!t.declared) { <p class="dp-note">{{ 'brain.dataModel.stats.noSchema' | transloco }}</p> }
          <p><a class="dp-count" [routerLink]="t.link.commands" [queryParams]="t.link.queryParams" [attr.title]="'brain.dataModel.details.openRecords' | transloco">{{ t.countText }}</a></p>
        </section>
        <section>
          <h4>{{ 'brain.dataModel.details.fields' | transloco }}</h4>
          @if (t.fields.length) {
            <ul class="dp-fields">
              @for (f of t.fields; track f.name) {
                <li>
                  <span class="dp-field-line">
                    <span class="dp-field-name">{{ f.name }}</span>
                    @if (f.type) { <span class="dp-field-type">{{ f.type }}</span> }
                    @if (f.required) { <span class="dp-field-required">{{ 'brain.dataModel.requiredMark' | transloco }}</span> }
                    @if (f.from) { <span class="dp-field-from">{{ 'brain.dataModel.details.from' | transloco }}&ngsp;{{ f.from }}</span> }
                  </span>
                  @if (f.description) { <p class="dp-sub dp-field-desc">{{ f.description }}</p> }
                  @if (f.values) { <p class="dp-sub"><span class="dp-label">{{ 'brain.dataModel.details.values' | transloco }}</span>&ngsp;<span class="dp-field-values">{{ f.values }}</span></p> }
                  @if (f.pattern) { <p class="dp-sub"><span class="dp-label">{{ 'brain.dataModel.details.pattern' | transloco }}</span>&ngsp;<code class="dp-field-pattern">{{ f.pattern }}</code></p> }
                </li>
              }
            </ul>
          } @else {
            <p class="dp-note">{{ 'brain.dataModel.noProps' | transloco }}</p>
          }
        </section>
        @if (t.rules.length) {
          <section>
            <h4>{{ 'brain.dataModel.details.rules' | transloco }}</h4>
            @if (rulesUnchecked()) { <p class="dp-note">{{ 'brain.dataModel.details.rulesUnchecked' | transloco }}</p> }
            <ul class="dp-rules">
              @for (r of t.rules; track $index) { <li>{{ r }}</li> }
            </ul>
          </section>
        }
        @if (t.relationships.length) {
          <section>
            <h4>{{ 'brain.dataModel.details.relationships' | transloco }}</h4>
            <ul class="dp-relationships">
              @for (r of relationships(); track $index) {
                <li>
                  @if (r.pickFrom) { <button type="button" class="dp-name" (click)="pickType(r.from)">{{ r.from }}</button> } @else { <span>{{ r.from }}</span> }
                  <span class="dp-arrow" aria-hidden="true">&ngsp;→&ngsp;</span><span>{{ r.label }}</span><span class="dp-arrow" aria-hidden="true">&ngsp;→&ngsp;</span>
                  @if (r.pickTo) { <button type="button" class="dp-name" (click)="pickType(r.to)">{{ r.to }}</button> } @else { <span>{{ r.to }}</span> }
                  <span class="dp-nums">{{ num(r.count) }}</span>
                </li>
              }
            </ul>
          </section>
        }
      }
      @if (sel.kind === 'pair') {
        <section>
          <h4>{{ 'brain.dataModel.stats.pair' | transloco }}</h4>
          <ul class="dp-pair">
            @for (r of pairRows(); track $index) {
              <li>
                @if (r.fromKind) { <button type="button" class="dp-name" (click)="pickKind(r.fromKind)">{{ r.from | transloco }}</button> }
                @else { <button type="button" class="dp-name" (click)="pickType(r.from)">{{ r.from }}</button> }
                <span class="dp-arrow" aria-hidden="true">&ngsp;→&ngsp;</span>
                @if (r.label) { <span>{{ r.label }}</span><span class="dp-arrow" aria-hidden="true">&ngsp;→&ngsp;</span> }
                <button type="button" class="dp-name" (click)="pickType(r.to)">{{ r.to }}</button>
                <span class="dp-nums">{{ num(r.count) }}</span>
                @if (r.description) { <p class="dp-rel-desc">{{ r.description }}</p> }
              </li>
            }
          </ul>
        </section>
      }
      @if (kindView(); as k) {
        <section>
          <p class="dp-total">{{ k.totalText }}</p>
          <h4>{{ 'brain.dataModel.stats.kind' | transloco }}</h4>
          <ul class="dp-kind">
            @for (r of kindRows(); track r.name) {
              <li><button type="button" class="dp-name" (click)="pickType(r.name)">{{ r.name }}</button><span class="dp-nums">{{ num(r.count) }}</span></li>
            }
          </ul>
        </section>
      }
    }
  `,
})
export class DetailsPanelComponent {
  readonly model = input.required<ErModel>();
  /** The space's meta as the shell read it; null while it is not read or the read failed. */
  readonly meta = input.required<SpaceMetaResponse | null>();
  /** The shell's read of the meta failed: the panel says that the schema could not be read. */
  readonly metaFailed = input(false);
  readonly selection = input.required<Selection | null>();
  readonly spaceId = input.required<string>();
  /** Whether the token holds the schema right on the space: the panel's heading then carries the pencil, for a type of the model as the scene's box does. */
  readonly canEdit = input(false);
  /** The scene as drawn, a switched-off kind left out; null lists every type and kind the model holds. */
  readonly shown = input<SceneModel | null>(null);
  /** The pencil was pressed: the type whose schema to open. */
  readonly editType = output<string>();
  /** A name in the panel was pressed: the selection it names. */
  readonly pick = output<Selection>();

  private readonly language = inject(ActiveLanguage).language;
  private readonly plural = inject(PluralText);
  /** Words in the reader's language, followed by every computed that says them. */
  private readonly say = pageTranslator();

  protected readonly subject = computed(() => { const s = this.selection(); return s ? selectionName(s, this.say) : ''; });

  /** The entity schemas of the meta, none for a space that stores no schema (its meta leaves `typeSchemas` out), or null when there is no meta. */
  private readonly entitySchemas = computed(() => { const m = this.meta(); return m ? m.typeSchemas?.entity ?? {} : null; });
  private readonly edgeSchemas = computed(() => { const m = this.meta(); return m ? m.typeSchemas?.edge ?? {} : null; });
  /** The ids the shown scene draws; null when every id counts as shown. */
  private readonly shownIds = computed(() => { const s = this.shown(); return s ? new Set(s.nodes.map((n) => n.id)) : null; });
  private isShown(id: string): boolean { return this.shownIds()?.has(id) ?? true; }
  /** Records can break the rules of their type here: the space's validation mode is `off`, which is also what a space that never said has. */
  protected readonly rulesUnchecked = computed(() => (this.meta()?.validationMode ?? 'off') === 'off');

  protected readonly typeView = computed(() => {
    const s = this.selection();
    if (s?.kind !== 'type') return null;
    const name = s.id, t = this.model().entityTypes.find((x) => x.type === name);
    const schemas = this.entitySchemas(), own: TypeSchema | undefined = ownOf(schemas, name);
    const fields: FieldRow[] = (t?.properties ?? []).map((p) => {
      // the schema row of the type the field is declared on: the inherited source's, never a same-named row of the type's own
      const def: PropertySchema | undefined = ownOf(ownOf(schemas, p.inheritedFrom ?? name)?.propertySchemas, p.name);
      const values = p.enumValues ?? def?.enum;
      return {
        name: p.name, type: p.type ?? def?.type, description: def?.description, required: p.required,
        values: values && values.length ? values.map(String).join(', ') : null, pattern: def?.pattern, from: p.inheritedFrom,
      };
    });
    const meta = this.meta();
    const rules = schemas ? schemaRuleWords(own ?? {}, meta?.rules ?? {}, this.invalidFor(name), this.say) : [];
    const relationships: RelRow[] = this.model().relationships.filter((r) => (r.from === name || r.to === name) && this.isShown(r.from) && this.isShown(r.to))
      .map((r) => ({ from: r.from, to: r.to, label: r.label, count: r.count, pickFrom: r.from !== name, pickTo: r.to !== name || r.from === name }));
    const count = t?.count ?? 0;
    return {
      name, declared: t?.declared ?? false, inModel: !!t, description: own?.description, fields, rules, relationships,
      link: typeRecordsLink(this.spaceId(), name), countText: this.plural.text('brain.dataModel.details.records', count),
    };
  });

  /** The selected line's relationships both ways, each with its edge type's description; a kind's line is its one link. */
  protected readonly pairRows = computed<PairRow[]>(() => {
    const s = this.selection();
    if (s?.kind !== 'pair') return [];
    const edges = this.edgeSchemas();
    return pairLinesOf(this.model(), s).map((l) => ({ ...l, description: l.label === null ? undefined : ownOf(edges, l.label)?.description }));
  });

  /** A kind: the records of that kind linking to a type, in all and per shown type. */
  protected readonly kindView = computed(() => {
    const s = this.selection();
    if (s?.kind !== 'record-kind') return null;
    const rows = kindRowsOf(this.model(), s.key, (type) => this.isShown(type));
    const total = rows.reduce((sum, r) => sum + r.count, 0);
    return { rows, totalText: this.plural.text('brain.dataModel.details.kindTotal', total) };
  });

  /** The rows made so far of the two lists that hold a row for each type of a large space: a type's relationships and a kind's types. */
  protected readonly relationships = rowsInTurns(this.selection, () => this.typeView()?.relationships ?? []);
  protected readonly kindRows = rowsInTurns(this.selection, () => this.kindView()?.rows ?? []);

  /**
   * The rules of `type` and of the space that the server skips, in `schemaRuleWords`' spelling: the type's own as `rules.<name>` (the server's
   * `typeSchemas.entity.<type>.` taken off), the space's as `meta.rules.<name>`; another type's are not this type's.
   */
  private invalidFor(type: string): ReadonlySet<string> {
    const prefix = `typeSchemas.entity.${type}.`, out = new Set<string>();
    for (const place of this.meta()?.invalidRules ?? []) {
      if (place.startsWith(prefix)) out.add(place.slice(prefix.length));
      else if (place.startsWith('meta.rules.')) out.add(place);
    }
    return out;
  }

  protected pickType(id: string): void { this.pick.emit({ kind: 'type', id }); }
  protected pickKind(key: KindKey): void { this.pick.emit({ kind: 'record-kind', key }); }
  /** A count as the reader's language writes it. */
  protected num(n: number): string { return formatCount(this.language(), n); }
}
