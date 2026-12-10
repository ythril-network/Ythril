/**
 * The D-75 declarations of one type, in the type editor (Q-775), as the owner's green-lit mockup draws them:
 *
 * - an edge label (variant 1): "Read from the other end as", one dropdown for the readings that exclude each other (not read, the same
 *   label from both ends = `symmetric`, another name = `inverseOf`, whose name field shows only then), and "Carries along a chain"
 *   (`transitive`); each explainer behind its own help button; then the "Label hierarchy" group (Q-778, with RDF on or off): the
 *   `subLabelOf` and `equivalentLabel` pickers, the other edge labels only, and a read-only "Also read as" line from the package's
 *   `readingOf`, with no help button of its own;
 * - an entity, fact or chrono type while RDF is on (layout A): the "Type hierarchy" pickers (`subTypeOf`, `equivalentTo`,
 *   `disjointWith`, same-kind types only, the type itself never, a stale target kept and marked) and the read-only "Inherited" block
 *   naming each source.
 *
 * The end checks (`functional`, `inverseFunctional`) stay in the editor, under the end lists they count. Like the editor, this edits the
 * host's draft in place and never saves; each edit is told to the editor (`changed`), which judges the draft again. The marks it shows at
 * each field are the editor's: the draft's contradictions by the package's tables, and a refused save's causes.
 */
import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, input, output, signal } from '@angular/core';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import type { KnowledgeType } from '../../core/api.types';
import { CompanionRulesService } from '../../core/companion-rules.service';
import { fieldIssueText, markId, marksDescribedBy, paneId, type DeclarationMark } from '../../core/declaration-refusal-words';
import { HelpToggleComponent } from '../../shared/help-toggle.component';
import { PhIconComponent } from '../../shared/ph-icon.component';
import { CHIP_STYLES } from '../../shared/chip.styles';
import { PROP_TABLE_STYLES } from '../../shared/prop-table.styles';
import { SCHEMA_MD_STYLES } from './schema-styles';
import type { TypeSchemaState } from './space-settings-state.service';
import {
  RELATION_FIELDS, addRelation, isStaleRelationTarget, readingOf, relationChoicesFor, removeRelation, setReading, type EdgeReading, type RelationField,
} from './type-schema-edits';
import { inheritedGroups, labelAlsoReadAs, NO_LAYER_EDGES, type DraftMap, type InheritedGroup, type LayerEdges } from './type-declarations';
import { LABEL_HIERARCHY_FIELDS, type LabelHierarchyField } from '../../core/type-relations';

/** Each picker's label and the hint under it, every key spelled whole so the unused-key gate reads it. */
const FIELD_KEYS: Readonly<Record<RelationField, { label: string; hint: string }>> = {
  subTypeOf: { label: 'spaces.schema.hierarchy.subTypeOf', hint: 'spaces.schema.hierarchy.subTypeOfHint' },
  equivalentTo: { label: 'spaces.schema.hierarchy.equivalentTo', hint: 'spaces.schema.hierarchy.equivalentToHint' },
  disjointWith: { label: 'spaces.schema.hierarchy.disjointWith', hint: 'spaces.schema.hierarchy.disjointWithHint' },
};

/** Each label-hierarchy picker's label (Q-778): words of its own, never the type hierarchy's; no hint, as the edge pane holds none. */
const LABEL_FIELD_KEYS: Readonly<Record<LabelHierarchyField, string>> = {
  subLabelOf: 'spaces.schema.labelHierarchy.subLabelOf',
  equivalentLabel: 'spaces.schema.labelHierarchy.equivalentLabel',
};

/** The words around a chip picker, which a type's relations and a label's hierarchy draw alike: the one template reads these, never a key built by hand. */
interface PickerKeys { readonly deleted: string; readonly remove: string; readonly add: string; readonly staleNote: string }
const TYPE_PICKER_KEYS: PickerKeys = {
  deleted: 'spaces.schema.hierarchy.deleted', remove: 'spaces.schema.hierarchy.remove', add: 'spaces.schema.hierarchy.add', staleNote: 'spaces.schema.hierarchy.staleNote',
};
const LABEL_PICKER_KEYS: PickerKeys = {
  deleted: 'spaces.schema.labelHierarchy.deleted', remove: 'spaces.schema.labelHierarchy.remove', add: 'spaces.schema.labelHierarchy.add',
  staleNote: 'spaces.schema.labelHierarchy.staleNote',
};

@Component({
  selector: 'app-schema-type-declarations',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet, TranslocoPipe, HelpToggleComponent, PhIconComponent],
  styles: [SCHEMA_MD_STYLES, CHIP_STYLES, PROP_TABLE_STYLES,
    '.ctl-line { display:flex; flex-wrap:wrap; align-items:center; gap:4px 8px; margin-top:6px; } .ctl-line > .sch-msg { flex-basis:100%; margin:2px 0 0; }'
      + ' .ctl-label { display:block; font-size:12px; color:var(--text-secondary); margin-top:6px; } .ctl-line select { max-width:260px; }'
      + ' .chip.is-stale { border-style:dashed; } .chip.is-stale em { font-style:normal; color:var(--text-secondary); margin-inline-start:4px; }'
      + ' .chip-wrap select { border:none; background:transparent; color:var(--text-primary); min-width:120px; }'
      + ' .lh-group { margin-top:16px; } .lh-head { margin-top:0; } .lh-head .sch-section-label { margin:0; }'
      + ' .inh-from { font-weight:600; } .inh-rel { color:var(--text-secondary); font-weight:normal; }'],
  template: `
@if (knowledgeType() === 'edge') {
  <div class="sch-section-label" [id]="uid + '-rd'">{{ 'spaces.schema.reading.title' | transloco }}</div>
  <div role="group" [attr.aria-labelledby]="uid + '-rd'">
    <div data-field="symmetric">
      <label class="ctl-label" [for]="uid + '-rd-sel'">{{ 'spaces.schema.reading.as' | transloco }}</label>
      <div class="ctl-line">
        <select [id]="uid + '-rd-sel'" data-testid="edge-reading" [value]="reading()" (change)="onReading($any($event.target).value)"
          [attr.aria-invalid]="marksAt('symmetric').length ? true : null"
          [attr.aria-describedby]="describedBy(reading() === 'inverseOf' ? ['symmetric'] : ['symmetric', 'inverseOf'])">
          <option value="none">{{ 'spaces.schema.reading.none' | transloco }}</option>
          <option value="symmetric">{{ 'spaces.schema.reading.symmetric' | transloco }}</option>
          <option value="inverseOf">{{ 'spaces.schema.reading.inverseOf' | transloco }}</option>
        </select>
        <app-help-toggle label="spaces.schema.reading.helpAria">
          <p>{{ 'spaces.schema.reading.helpInverse' | transloco }}</p>
          <p>{{ 'spaces.schema.reading.helpSymmetric' | transloco }}</p>
          <p>{{ 'spaces.schema.reading.helpExclusive' | transloco }}</p>
        </app-help-toggle>
        @for (m of marksAt('symmetric'); track m.reason) { <div class="sch-msg err" [id]="msgId('symmetric', $index)" [attr.data-reason]="m.reason">{{ issueText(m) }}</div> }
      </div>
    </div>
    @if (reading() === 'inverseOf') {
      <div class="ctl-line" data-field="inverseOf">
        <input type="text" data-testid="edge-inverse-name" [value]="d().inverseOf ?? ''" (input)="onInverseName($any($event.target).value)"
          [attr.aria-label]="'spaces.schema.reading.nameAria' | transloco" [attr.aria-invalid]="marksAt('inverseOf').length ? true : null"
          [attr.aria-describedby]="describedBy(['inverseOf'])" />
        @for (m of marksAt('inverseOf'); track m.reason) { <div class="sch-msg err" [id]="msgId('inverseOf', $index)" [attr.data-reason]="m.reason">{{ issueText(m) }}</div> }
      </div>
    } @else {
      @for (m of marksAt('inverseOf'); track m.reason) { <div class="sch-msg err" data-field="inverseOf" [id]="msgId('inverseOf', $index)" [attr.data-reason]="m.reason">{{ issueText(m) }}</div> }
    }
    <div class="ctl-line" data-field="transitive">
      <label class="ends-opt"><input type="checkbox" data-testid="edge-transitive" [checked]="d().transitive === true" (change)="onToggleTransitive()"
        [attr.aria-invalid]="marksAt('transitive').length ? true : null" [attr.aria-describedby]="describedBy(['transitive'])" />
        <span>{{ 'spaces.schema.reading.transitive' | transloco }}</span></label>
      <app-help-toggle label="spaces.schema.reading.transitiveAria"><p>{{ 'spaces.schema.reading.transitiveHelp' | transloco }}</p></app-help-toggle>
      @for (m of marksAt('transitive'); track m.reason) { <div class="sch-msg err" [id]="msgId('transitive', $index)" [attr.data-reason]="m.reason">{{ issueText(m) }}</div> }
    </div>
  </div>
  <div class="lh-group" data-testid="label-hierarchy" role="group" [attr.aria-labelledby]="uid + '-lh'">
    <div class="ctl-line lh-head">
      <div class="sch-section-label" [id]="uid + '-lh'">{{ 'spaces.schema.labelHierarchy.title' | transloco }}</div>
      <app-help-toggle label="spaces.schema.labelHierarchy.helpAria" testId="label-hierarchy-help"><p>{{ 'spaces.schema.labelHierarchy.help' | transloco }}</p></app-help-toggle>
    </div>
    @for (field of LABEL_HIERARCHY_FIELDS; track field) {
      <ng-container [ngTemplateOutlet]="picker" [ngTemplateOutletContext]="{ $implicit: field, label: LABEL_FIELD_KEYS[field], hint: null, keys: LABEL_PICKER_KEYS }" />
    }
    @if (alsoReadAs().length) {
      <div class="ctl-line" data-testid="label-also-read-as">
        <span class="ctl-label">{{ 'spaces.schema.labelHierarchy.alsoReadAs' | transloco }}</span>
        @for (n of alsoReadAs(); track n) { <span class="chip">{{ n }}</span> }
      </div>
    }
  </div>
} @else {
  <div class="sch-section-label" [id]="uid + '-h'">{{ 'spaces.schema.hierarchy.title' | transloco }}
    <span class="sch-hint">{{ 'spaces.schema.hierarchy.hint' | transloco }}</span></div>
  <div data-testid="type-hierarchy" role="group" [attr.aria-labelledby]="uid + '-h'" [attr.aria-describedby]="describedBy(['props'])">
    @for (field of RELATION_FIELDS; track field) {
      <ng-container [ngTemplateOutlet]="picker" [ngTemplateOutletContext]="{ $implicit: field, label: FIELD_KEYS[field].label, hint: FIELD_KEYS[field].hint, keys: TYPE_PICKER_KEYS }" />
    }
    <!-- A property the hierarchy gives two meanings is named at the type (field propertySchemas.<name>): said above what it inherits. -->
    @for (m of propertyMarks(); track m.field + m.reason) { <div class="sch-msg err" [id]="msgId('props', $index)" [attr.data-field]="m.field" [attr.data-reason]="m.reason">{{ issueText(m) }}</div> }
  </div>
  @if (inherited().length) {
    <div data-testid="inherited">
      <div class="sch-section-label">{{ 'spaces.schema.inherited.title' | transloco }}</div>
      <div class="sch-hint">{{ 'spaces.schema.inherited.readOnly' | transloco }}</div>
      <div class="table-wrapper"><table class="prop-table"><tbody>
        @for (g of inherited(); track g.source) {
          <tr class="grp"><th colspan="3"><span class="inh-from">{{ 'spaces.schema.inherited.from' | transloco: { type: g.source } }}</span>
            <span class="inh-rel">{{ g.relation === 'sameAs' ? ('spaces.schema.inherited.sameAs' | transloco)
              : g.through ? ('spaces.schema.inherited.through' | transloco: { type: g.through }) : ('spaces.schema.inherited.kindOf' | transloco) }}</span></th></tr>
          @for (p of g.props; track p.key) {
            <tr [attr.data-key]="p.key" [attr.data-source]="g.source">
              <td style="font-family:var(--font-mono);font-size:12px;">{{ p.key }}</td>
              <td><span class="badge badge-gray">{{ p.s.type ?? 'any' }}</span></td>
              <td>@if (p.s.required) { <span class="req-toggle is-req">{{ 'spaces.schema.propDetail.required' | transloco }}</span> }</td>
            </tr>
          }
          @for (r of g.rules; track r) {
            <tr [attr.data-rule]="r" [attr.data-source]="g.source"><td colspan="3">{{ 'spaces.schema.inherited.rule' | transloco: { name: r } }}</td></tr>
          }
        }
      </tbody></table></div>
    </div>
  }
}
<!-- One chip picker for the type relations and the label hierarchy: the list of a field, its picker, a hint where the kind has one, its stale notes and its marks. -->
<ng-template #picker let-field let-label="label" let-hint="hint" let-keys="keys">
  <div class="field" [attr.data-field]="field">
    <label [for]="uid + '-' + field">{{ label | transloco }}</label>
    <div class="chip-wrap">
      @for (n of listOf(field); track n) {
        <span class="chip" [class.is-stale]="isStale(n)" [attr.data-name]="n">{{ n }}@if (isStale(n)) { <em>{{ keys.deleted | transloco }}</em> }<button
          type="button" class="chip-rm" (click)="onRemoveRelation(field, n)"
          [attr.aria-label]="keys.remove | transloco: { name: n, list: (label | transloco) }"><ph-icon name="x" [size]="12"/></button></span>
      }
      <select [id]="uid + '-' + field" [attr.data-testid]="'add-' + field" [attr.aria-describedby]="pickerDescribedBy(field, hint !== null)"
        [attr.aria-invalid]="marksAt(field).length ? true : null" (change)="onAddRelation(field, $any($event.target).value); $any($event.target).value = ''">
        <option value="">{{ keys.add | transloco }}</option>
        @for (n of choices(field); track n) { <option [value]="n">{{ n }}</option> }
      </select>
    </div>
    @if (hint !== null) { <div class="sch-hint" [id]="uid + '-' + field + '-h'">{{ hint | transloco }}</div> }
    @for (n of staleIn(field); track n) { <div class="sch-msg info">{{ keys.staleNote | transloco: { name: n } }}</div> }
    @for (m of marksAt(field); track m.reason + (m.other ?? '')) { <div class="sch-msg err" [id]="msgId(field, $index)" [attr.data-reason]="m.reason">{{ issueText(m) }}</div> }
  </div>
</ng-template>
  `,
})
export class SchemaTypeDeclarationsComponent {
  private readonly transloco = inject(TranslocoService);
  private readonly companions = inject(CompanionRulesService);
  private readonly host = inject(ElementRef);

  readonly knowledgeType = input.required<KnowledgeType>();
  /** The draft being edited, in place: the host's. */
  readonly draft = input.required<TypeSchemaState>();
  readonly typeName = input<string>('');
  /** Every staged type of every kind, this draft among them. */
  readonly typeMap = input<DraftMap>({});
  readonly rdfOn = input<boolean>(false);
  /** The edge labels the space's network layers declare (Q-778): an own label may be a sub-label of one, so a picker offers it and it is no deleted label. */
  readonly layerEdges = input<LayerEdges>(NO_LAYER_EDGES);
  /** The contradictions at this type's fields, as the editor judged them. */
  readonly marks = input<readonly DeclarationMark[]>([]);
  /** Every edit, so the editor judges the draft again. */
  readonly changed = output<void>();

  protected readonly RELATION_FIELDS = RELATION_FIELDS;
  protected readonly FIELD_KEYS = FIELD_KEYS;
  protected readonly LABEL_HIERARCHY_FIELDS = LABEL_HIERARCHY_FIELDS;
  protected readonly LABEL_FIELD_KEYS = LABEL_FIELD_KEYS;
  protected readonly TYPE_PICKER_KEYS = TYPE_PICKER_KEYS;
  protected readonly LABEL_PICKER_KEYS = LABEL_PICKER_KEYS;
  protected readonly uid = paneId('sch-decl');
  protected readonly d = this.draft;
  /** The draft is edited in place, so a computed over it is told by this that it changed (the editor's `endsTick`, for the same reason). */
  private readonly tick = signal(0);

  protected readonly reading = computed<EdgeReading>(() => { this.tick(); return readingOf(this.draft()); });
  /** The kind's declared type names: what a picker offers, and what a picked name is stale against. */
  private readonly sameKind = computed<string[]>(() => {
    const own = Object.keys(this.typeMap()[this.knowledgeType()] ?? {});
    return this.knowledgeType() === 'edge' ? [...new Set([...own, ...Object.keys(this.layerEdges())])] : own;
  });
  protected readonly inherited = computed<InheritedGroup[]>(() => {
    this.tick(); this.marks();
    const tables = this.companions.rules();
    return tables ? inheritedGroups(tables, this.typeMap(), this.rdfOn(), this.knowledgeType(), this.typeName()) : [];
  });
  /** Q-778: the other labels asking for this edge label also reads, by the package's own `readingOf` over the draft; read-only. */
  protected readonly alsoReadAs = computed<readonly string[]>(() => {
    this.tick(); this.marks();
    const tables = this.companions.rules();
    return tables && this.knowledgeType() === 'edge' ? labelAlsoReadAs(tables, this.typeMap(), this.rdfOn(), this.typeName(), this.layerEdges()) : [];
  });

  /** The marks at a field; `props` is every property the hierarchy gives two meanings, said at the type. */
  protected marksAt(field: string): readonly DeclarationMark[] { return field === 'props' ? this.propertyMarks() : this.marks().filter(m => m.field === field); }
  protected propertyMarks(): readonly DeclarationMark[] { return this.marks().filter(m => m.field.startsWith('propertySchemas.')); }
  /** The names a picker's field holds (the template's `field` is untyped, so the one typed read is here). */
  protected listOf(field: RelationField | LabelHierarchyField): readonly string[] { return this.draft()[field] ?? []; }
  /** A picker is described by its hint (where its kind has one) and then its marks. */
  protected pickerDescribedBy(field: RelationField | LabelHierarchyField, hasHint: boolean): string | null {
    return hasHint ? this.describedBy([field], `${this.uid}-${field}-h`) : this.describedBy([field]);
  }
  protected msgId(field: string, n: number): string { return markId(this.uid, field, n); }
  protected describedBy(fields: readonly string[], ...ids: string[]): string | null { return marksDescribedBy(this.uid, f => this.marksAt(f), fields, ...ids); }
  protected issueText(m: DeclarationMark): string { return fieldIssueText((k, p) => this.transloco.translate(k, p), m); }
  protected choices(field: RelationField | LabelHierarchyField): string[] { this.tick(); return relationChoicesFor(this.sameKind(), this.typeName(), this.draft()[field]); }
  protected isStale(name: string): boolean { return isStaleRelationTarget(this.sameKind(), name); }
  protected staleIn(field: RelationField | LabelHierarchyField): string[] { return (this.draft()[field] ?? []).filter(n => this.isStale(n)); }

  private edited(): void { this.tick.update(n => n + 1); this.changed.emit(); }
  onReading(value: string): void {
    setReading(this.draft(), value === 'symmetric' || value === 'inverseOf' ? value : 'none');
    this.edited();
  }
  onInverseName(value: string): void { this.draft().inverseOf = value; this.edited(); }
  onToggleTransitive(): void { const d = this.draft(); d.transitive = d.transitive !== true; this.edited(); }
  onAddRelation(field: RelationField | LabelHierarchyField, name: string): void { addRelation(this.draft(), field, name); this.edited(); }
  /** The chip's button goes with its chip, so the focus goes to the field's picker, never to the page (lens L4.2). */
  onRemoveRelation(field: RelationField | LabelHierarchyField, name: string): void {
    removeRelation(this.draft(), field, name);
    this.edited();
    (this.host.nativeElement as HTMLElement).querySelector<HTMLSelectElement>(`#${this.uid}-${field}`)?.focus();
  }
}
