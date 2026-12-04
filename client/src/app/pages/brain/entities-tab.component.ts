import { ChangeDetectionStrategy, Component, inject, output, signal } from '@angular/core';
import { SupersededBadgeComponent } from '../../shared/superseded-badge.component';
import { ForkMarkerComponent } from '../../shared/fork-marker.component';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { TranslocoPipe } from '@jsverse/transloco';
import { Entity } from '../../core/api.types';
import { CascadePreview } from '../../core/cascade-preview.types';
import { BrainApi, type VersionArgs } from '../../core/brain-api.service';
import { DefinitionLanding } from './definition-landing';
import { DefinitionChipsComponent } from './definition-chips.component';
import { TagInputComponent } from '../../shared/tag-input.component';
import { PropertiesViewComponent } from '../../shared/properties-view.component';
import { PropertiesEditorComponent } from '../../shared/properties-editor.component';
import { EntitySearchComponent } from '../../shared/entity-search.component';
import { PhIconComponent } from '../../shared/ph-icon.component';
import { ErrorStateComponent } from '../../shared/error-state.component';
import { SortableHeaderComponent } from './sortable-header.component';
import { RecordOrderLineComponent } from './record-order-line.component';
import { RecordDrawerState } from './record-drawer-state.service';
import { RecordTabBase } from './record-tab-base';
import { holdUnsavedEdits } from '../../core/unsaved-edits';
import { BRAIN_CHIP_STYLES } from './brain-form.styles';
import { BRAIN_RECORD_TABLE_STYLES } from './brain-table.styles';
import { HscrollTopDirective } from '../../shared/hscroll-top.directive';
import { TimestampComponent } from '../../shared/timestamp.component';
import { ConfirmDialogService } from '../../core/confirm-dialog.service';
import { TranslocoService } from '@jsverse/transloco';
import { PluralText } from '../../core/plural-text.service';
import { firstValueFrom } from 'rxjs';
import { refusalText, type RefusalSource } from '../../core/refusal-text';
import { formatList } from '../../core/list-format';
import { ActiveLanguage } from '../../core/active-language';
import { propertyErrorsOf, refusalViewOf } from '../../core/refusal-signals';
import { RetypeConfirmService } from '../../core/retype-confirm.service';
import { RefusalAlertComponent } from '../../shared/refusal-alert.component';
import { WriteWarningsComponent } from '../../shared/write-warnings.component';
import { isRetypeCancelled, saveWithRetype } from './retype-flow';

/**
 * The Entities record tab, extracted from BrainComponent (A17.9b-6e) following the facts pattern.
 * Owns the entity create form, the (drawer-superseded) inline edit, delete, and the tab's own
 * entity-search / type-tag filter / pagination + loader. Self-loads via an effect on the `spaceId`
 * input; create/delete emit `mutated` so the shell refreshes tab-count stats.
 *
 * Entity delta from facts: both create AND inline-edit strip empty optional properties via the
 * entity schema. Search: the top bar is the semantic-only `<app-entity-search>` finder
 * (`[showModeToggle]="false"`, 2b-iii-d) — typing drives its own dropdown; picking a result feeds the
 * name into the docked Name column freetext filter (the list's plain-text `?search=` path), so there
 * is no separate exact-`?name=` list filter. Plain substring list filtering is the column header.
 */
@Component({
  selector: 'app-entities-tab',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule, FormsModule, TranslocoPipe, TagInputComponent, PropertiesViewComponent, PropertiesEditorComponent, EntitySearchComponent, PhIconComponent, ErrorStateComponent, SortableHeaderComponent, RecordOrderLineComponent, HscrollTopDirective, TimestampComponent, SupersededBadgeComponent, ForkMarkerComponent, RefusalAlertComponent, WriteWarningsComponent, DefinitionChipsComponent],
  styles: [BRAIN_CHIP_STYLES, BRAIN_RECORD_TABLE_STYLES],
  template: `

          <div class="content-header">
            <app-entity-search
              mode="bar"
              [spaceId]="spaceId()"
              placeholder="common.searchEntitiesPlaceholder"
              defaultMode="semantic"
              [showModeToggle]="false"
              (cleared)="onEntitySearchClear()"
              (selected)="onEntitySearchPick($event)"
            />
            @if (!isView()) {
              <button class="btn-primary btn btn-sm" (click)="openEntityForm()" [disabled]="showEntityForm()">{{ 'brain.entities.addButton' | transloco }}</button>
            }
          </div>

          @if (showEntityForm()) {
            <form class="create-form" (ngSubmit)="createEntity()">
              <!-- Row 1: single-line fields, one uniform height (name, type, tags). -->
              <div class="form-row">
                <div class="field" style="flex:2; min-width:140px;">
                  <label>{{ 'brain.entities.table.name' | transloco }}</label>
                  <input type="text" [(ngModel)]="entityForm.name" name="name" required />
                </div>
                <div class="field" style="width:150px;">
                  <label>{{ 'brain.entities.table.type' | transloco }} <span style="color:var(--error)">*</span></label>
                  @if (store.entityTypeNames().length) {
                    <select [ngModel]="entityForm.type" name="type" required (ngModelChange)="onEntityTypeChange($event, 'create')">
                      @for (t of store.entityTypeNames(); track t) {
                        <option [value]="t">{{ t }}</option>
                      }
                    </select>
                  } @else {
                    <!--
                      REQUIRED even with no declared types — owner's ruling P-31, option A. The server
                      refuses a typeless entity on every door now, and the type is what selects the property
                      schema. Free
                      TEXT rather than a picker here because a space that declares nothing has no vocabulary
                      to offer — the operator names the kind of thing this is.
                    -->
                    <input type="text" [ngModel]="entityForm.type" (ngModelChange)="onEntityTypeChange($event, 'create')" name="type" required [placeholder]="'brain.entities.form.typePlaceholder' | transloco" />
                  }
                </div>
                <div class="field" style="flex:2; min-width:180px;">
                  <label>{{ 'brain.entities.table.tags' | transloco }}</label>
                  <app-tag-input [(value)]="entityForm.tags" [suggestions]="store.entityTagSuggestions()" inputName="entFormTags" />
                </div>
              </div>
              <!-- Row 2: the tall fields, tops aligned, each grows (description | properties). -->
              <div class="form-row rich">
                <div class="field">
                  <label>{{ 'brain.entities.table.description' | transloco }}</label>
                  <textarea [(ngModel)]="entityForm.description" name="description" rows="3"></textarea>
                </div>
                <div class="field">
                  <label>{{ 'brain.entities.table.properties' | transloco }}</label>
                  <app-properties-editor
                    [schema]="store.entitySchema(entityForm.type)"
                    [required]="store.requiredProps(store.entitySchema(entityForm.type))"
                    [errors]="createErrors()"
                    [(value)]="entityForm.properties"
                  />
                </div>
              </div>
              <div style="display:flex; gap:8px;">
                <button class="btn-primary btn btn-sm" type="submit" [disabled]="creatingEntity() || !entityForm.name.trim() || !entityForm.type.trim()">
                  @if (creatingEntity()) { <span class="spinner" style="width:12px;height:12px;border-width:2px;"></span> }
                  {{ 'common.save' | transloco }}
                </button>
                <button class="btn-secondary btn btn-sm" type="button" (click)="showEntityForm.set(false)">{{ 'common.cancel' | transloco }}</button>
              </div>
            </form>
          }

          <app-refusal-alert [view]="createRefusal()" idPrefix="ent-create-refusal" />
          <app-write-warnings [warnings]="writeWarnings()" [truncated]="writeWarningsTruncated()" (dismissed)="dismissWriteWarnings()" />

          <!--
            A delete that did not happen, said out loud. It sits ABOVE the table rather than in the
            empty-state block, because the row that would not delete is still in the list — the
            empty block only renders when there is nothing, which is exactly when this cannot happen.
          -->
          @if (recordList.deleteError()) {
            <div class="delete-error" role="alert">
              {{ 'brain.deleteFailed' | transloco: { reason: recordList.deleteError() } }}
            </div>
          }
          <app-definition-chips [landing]="landing" [spaceId]="spaceId()" kind="entity" [type]="recordFilter().type" [wider]="store.typeReadsWider('entity', recordFilter().type)"
            (clearType)="removeLandingType()" (clearDefinition)="removeDefinitionFilter()" />
          <app-record-order-line [sortField]="sortField()" />
          <div class="table-wrapper" hscrollTop>
            <table>
              <thead>
                <tr>
                  <th app-sort-th field="name" label="brain.entities.table.name" [activeField]="sortField()" [dir]="sortDir()" (sort)="setSort($event)">
                    <input class="col-filter-input" type="text" [ngModel]="search()" (ngModelChange)="setSearchFilter($event)"
                      [placeholder]="'brain.filter.searchPlaceholder' | transloco" [attr.aria-label]="'brain.filter.searchPlaceholder' | transloco" />
                  </th>
                  @if (landing.active()) { <th>{{ 'brain.list.typeDefinitionColumn' | transloco }}</th> }
                  <th app-sort-th field="type" label="brain.entities.table.type" [activeField]="sortField()" [dir]="sortDir()" (sort)="setSort($event)">
                    <select class="col-filter-select" [ngModel]="recordFilter().type" (ngModelChange)="setTypeFilter($event)" [attr.aria-label]="'brain.filter.label' | transloco">
                      <option value="">{{ 'brain.filter.allTypes' | transloco }}</option>
                      @for (t of store.entityTypeOptions(); track t) { <option [value]="t">{{ t }}</option> }
                    </select>
                  </th>
                  <th app-sort-th label="brain.entities.table.description">
                    <input class="col-filter-input" type="text" [ngModel]="recordFilter().description" (ngModelChange)="setDescriptionFilter($event)"
                      [placeholder]="'brain.filter.descriptionPlaceholder' | transloco" [attr.aria-label]="'brain.filter.descriptionPlaceholder' | transloco" />
                  </th>
                  <th app-sort-th label="brain.entities.table.tags">
                    <input class="col-filter-input" type="text" [ngModel]="recordFilter().tag" (ngModelChange)="setTagFilter($event)"
                      [attr.list]="tagListId" [placeholder]="'brain.filter.tagPlaceholder' | transloco" [attr.aria-label]="'brain.filter.tagPlaceholder' | transloco" />
                    <datalist [id]="tagListId">@for (s of store.entityTagSuggestions(); track s) { <option [value]="s"></option> }</datalist>
                  </th>
                  <th app-sort-th label="brain.entities.table.properties">
                    <input class="col-filter-input" type="text" [ngModel]="recordFilter().properties" (ngModelChange)="setPropertiesFilter($event)"
                      [placeholder]="'brain.filter.propertiesPlaceholder' | transloco" [attr.aria-label]="'brain.filter.propertiesPlaceholder' | transloco" />
                  </th>
                  <th app-sort-th field="createdAt" label="brain.entities.table.created" [activeField]="sortField()" [dir]="sortDir()" (sort)="setSort($event)"></th><th></th>
                </tr>
              </thead>
              <tbody>
                @for (ent of store.entities(); track ent._id) {
                  @if (recordList.editingId() === ent._id) {
                    <tr>
                      <td [attr.colspan]="landing.active() ? 8 : 7">
                        <div class="create-form" style="border:none; padding:8px 0;">
                          <div class="field" style="flex:1; min-width:120px; margin-bottom:0;">
                            <label>{{ 'brain.entities.table.name' | transloco }}</label>
                            <input type="text" [(ngModel)]="editEntity.name" name="editEntName" />
                          </div>
                          <div class="field" style="width:120px; margin-bottom:0;">
                            <label>{{ 'brain.entities.table.type' | transloco }} @if (store.entityTypeNames().length) { <span style="color:var(--error)">*</span> }</label>
                            @if (store.entityTypeNames().length) {
                              <select [ngModel]="editEntity.type" name="editEntType" (ngModelChange)="onEntityTypeChange($event, 'inline')">
                                @for (t of store.entityTypeNames(); track t) {
                                  <option [value]="t">{{ t }}</option>
                                }
                              </select>
                            } @else {
                              <input type="text" [ngModel]="editEntity.type" (ngModelChange)="onEntityTypeChange($event, 'inline')" name="editEntType" />
                            }
                          </div>
                          <div class="field" style="flex:1; min-width:160px; margin-bottom:0;">
                            <label>{{ 'brain.entities.table.description' | transloco }}</label>
                            <textarea [(ngModel)]="editEntity.description" name="editEntDesc" rows="2" style="resize:vertical;"></textarea>
                          </div>
                          <div class="field" style="flex:1; min-width:180px; margin-bottom:0;">
                            <label>{{ 'brain.entities.table.tags' | transloco }}</label>
                            <app-tag-input [(value)]="editEntity.tags" [suggestions]="store.entityTagSuggestions()" inputName="entEditTags" />
                          </div>
                          <div class="field" style="flex:1; min-width:220px; margin-bottom:0;">
                            <label>{{ 'brain.entities.table.properties' | transloco }}</label>
                            <app-properties-editor
                              [schema]="store.entitySchema(editEntity.type)"
                              [required]="store.requiredProps(store.entitySchema(editEntity.type))"
                              [errors]="editErrors()"
                              [(value)]="editEntity.properties"
                            />
                          </div>
                          <div style="display:flex; gap:6px; align-items:flex-end;">
                            <button class="btn btn-sm btn-primary" [disabled]="recordList.editSaving()" (click)="saveEditEntity(ent._id)">
                              @if (recordList.editSaving()) { <span class="spinner" style="width:11px;height:11px;border-width:2px;"></span> } {{ 'common.save' | transloco }}
                            </button>
                            <button class="btn btn-sm btn-secondary" (click)="recordList.cancelEdit()">{{ 'common.cancel' | transloco }}</button>
                          </div>
                          <app-refusal-alert style="flex-basis:100%" [view]="editRefusal()" idPrefix="ent-edit-refusal" />
                        </div>
                      </td>
                    </tr>
                  } @else {
                    <tr>
                      <td>{{ ent.name }} <app-superseded-badge [superseded]="ent.superseded" /> <app-fork-marker [forkOf]="ent.forkOf" kind="entity" /></td>
                      @if (landing.active()) { <td style="white-space:nowrap;">@if (landing.cell(ent); as c) { {{ c.key | transloco: c.params }} }</td> }
                      <td>
                        @if (ent.type) { <span class="badge badge-purple">{{ ent.type }}</span> }
                      </td>
                      <td class="desc-cell" style="max-width:200px;" [title]="ent.description ?? ''">
                        <div class="desc-clamp">{{ ent.description || '—' }}</div>
                      </td>
                      <td style="font-size:11px;">
                        @for (tag of (ent.tags ?? []); track tag) { <span class="tag">{{ tag }}</span> }
                        @if (!(ent.tags?.length)) { <span style="color:var(--text-muted)">—</span> }
                      </td>
                      <td><app-properties-view [properties]="ent.properties" [schema]="store.entitySchema(ent.type)" /></td>
                      <td><app-timestamp [value]="ent.createdAt"/></td>
                      <td style="white-space:nowrap;">
                        <button class="icon-btn" [attr.title]="'common.viewDetails' | transloco" [attr.aria-label]="'common.viewDetailsOf' | transloco: { name: ent.name }" (click)="drawerState.open('entity', ent)"><ph-icon name="eye" [size]="16"/></button>
                        <button class="icon-btn" [attr.title]="'common.viewInGraph' | transloco" [attr.aria-label]="'common.viewInGraphOf' | transloco: { name: ent.name }" (click)="viewInGraph.emit(ent._id)"><ph-icon name="graph" [size]="16"/></button>
                        @if (isView()) {
                          <!-- a personal view never writes: no delete -->
                        } @else if (recordList.confirmDeleteId() === ent._id) {
                          <span class="inline-confirm">
                            {{ 'brain.entities.inlineConfirmDelete' | transloco }}
                            <button class="btn btn-sm btn-danger" (click)="deleteEntity(ent._id)">{{ 'common.yes' | transloco }}</button>
                            <button class="btn btn-sm btn-secondary" (click)="cancelDelete()">{{ 'common.no' | transloco }}</button>
                          </span>
                        } @else {
                          <button class="icon-btn danger" [attr.aria-label]="'brain.entities.deleteAriaLabel' | transloco: { name: ent.name }" (click)="requestDelete(ent._id)"><ph-icon name="x" [size]="16"/></button>
                        }
                      </td>
                    </tr>
                  }
                } @empty {
                  <tr><td [attr.colspan]="landing.active() ? 8 : 7">
                    @if (recordList.loadError() !== null) {
                      <app-error-state [message]="'brain.error.loadEntities' | transloco" [reason]="recordList.loadError() ?? ''" (retry)="retryCurrentTab()" />
                    } @else {
                    <div class="empty-state" style="padding:32px">
                      <div class="empty-state-icon"><ph-icon name="tag" [size]="48"/></div>
                      <h3>{{ 'brain.entities.empty.title' | transloco }}</h3>
                    </div>
                    }
                  </td></tr>
                }
              </tbody>
            </table>
          </div>
          <div class="pagination">
            <button class="btn btn-sm btn-secondary" [disabled]="skip() === 0" (click)="prevPage()"><ph-icon name="arrow-left" [size]="14" style="display:inline-flex;vertical-align:middle;"/> {{ 'common.prev' | transloco }}</button>
            <span class="pager-info">{{ store.entities().length ? (skip() + 1) + '–' + (skip() + store.entities().length) : '–' }}</span>
            <button class="btn btn-sm btn-secondary" [disabled]="store.entities().length < pageSize" (click)="nextPage()">{{ 'common.next' | transloco }} <ph-icon name="arrow-right" [size]="14" style="display:inline-flex;vertical-align:middle;"/></button>
          </div>
  `,
})
export class EntitiesTabComponent extends RecordTabBase {
  readonly drawerState = inject(RecordDrawerState);
  private brainApi = inject(BrainApi);
  private confirmDialog = inject(ConfirmDialogService);
  private transloco = inject(TranslocoService);
  private readonly language = inject(ActiveLanguage).language;
  private plural = inject(PluralText);
  private retype = inject(RetypeConfirmService);

  /**
   * `?type=` seeds the type filter, so the Overview's data-model panel can link straight to "the entities of this type" as a real URL,
   * and with `&definition=` a type's history lands here on its records not on the current definition (Q-744). The landing is the four
   * record tabs' one reader of that link; a type filter must not survive a space change, because the same name can mean different
   * things in two spaces, and the landing drops it there.
   */
  protected readonly landing = new DefinitionLanding('entity', () => this.relandOnLink());

  /** Emitted after a create/delete so the shell can refresh the space's tab-count stats. */
  readonly mutated = output<void>();

  /**
   * "View in graph" — emits the entity id for the shell to open on the Graph tab.
   *
   * An output rather than a direct tab switch because this component does not own the tab strip, and
   * an event is what the Overview tiles and the Review tab already use to move the shell.
   */
  readonly viewInGraph = output<string>();

  showEntityForm = signal(false);
  creatingEntity = signal(false);
  /** The refused answer of the last create, as the request gave it; `createRefusal` is its words and rows, `createErrors` the messages on property keys. */
  createFailure = signal<RefusalSource | null>(null);
  readonly createRefusal = refusalViewOf(this.transloco, this.createFailure, 'refusal.failed.createEntity');
  readonly createErrors = propertyErrorsOf(this.createRefusal);
  readonly editRefusal = refusalViewOf(this.transloco, this.recordList.editFailure, 'refusal.failed.save');
  readonly editErrors = propertyErrorsOf(this.editRefusal);
  /** The keys the entity being edited STORED, and the type it had: what a type change must keep, and what Cancel on the retype confirmation goes back to. */
  private editStored: ReadonlySet<string> = new Set();
  private editOriginalType = '';
  entityForm = { name: '', type: '', tags: [] as string[], description: '', properties: {} as Record<string, string | number | boolean> };
  editEntity = { name: '', type: '', tags: [] as string[], description: '', properties: {} as Record<string, string | number | boolean> };
  /** What the create form and the inline row were opened with: the draft is dirty while it differs (`holdUnsavedEdits`, Q-701). */
  private createdFrom = '';
  private editedFrom = JSON.stringify(this.editEntity);

  constructor() {
    super();
    holdUnsavedEdits(() =>
      (this.showEntityForm() && JSON.stringify(this.entityForm) !== this.createdFrom)
      || (this.recordList.editingId() !== '' && JSON.stringify(this.editEntity) !== this.editedFrom));
  }

  protected override resetOnSpaceChange(): void {
    // The deep-linked type is applied HERE rather than in the constructor, because this is where the
    // filter's shape is defined — setting it earlier reads a signal the base class has not populated yet.
    //
    // Consumed once. It must not survive a space change: the same type name can mean different things in
    // two spaces, so carrying the filter across would silently show a filtered-empty list and look like the
    // space is empty. The tab unmounts when the user leaves it, so arriving here is always a fresh read of
    // the URL anyway.
    const type = this.landing.takeType();
    this.recordFilter.set({ type, tag: '', description: '', properties: '', fromName: '', toName: '', entityName: '' });
  }

  protected override load(): void {
    const spaceId = this.spaceId();
    if (!spaceId) return;
    const ef: { type?: string; tag?: string; description?: string; properties?: string } & VersionArgs = { ...this.landing.listArgs() };
    if (this.recordFilter().type) ef.type = this.recordFilter().type;
    if (this.recordFilter().tag) ef.tag = this.recordFilter().tag;
    if (this.recordFilter().description) ef.description = this.recordFilter().description;
    if (this.recordFilter().properties) ef.properties = this.recordFilter().properties;
    // Through the tab's rows slot (Q-112): a newer filter's request cancels this one.
    this.loadRows(this.brainApi.listEntities(spaceId, this.pageSize, this.skip(), ef, this.sortParam(), this.searchParam()),
      ({ entities }) => {
        this.store.entities.set(entities);
        this.landing.readColumn(spaceId, this.recordFilter().type, entities);
      });
  }

  // The top bar is a SEMANTIC finder now (2b-iii-d): its A–Z half was removed since the docked Name
  // column freetext filter already does plain-text (substring `?search=`). Typing drives the bar's own
  // semantic dropdown; PICKING an entity feeds that name into the Name column filter so the list
  // narrows via the same server `?search=` as typing in the column would — no separate exact-`?name=`
  // list path (that was a redundant second name filter). Clearing the bar clears the column filter.
  onEntitySearchClear(): void {
    this.setSearchFilter('');
  }
  onEntitySearchPick(ent: Entity): void {
    this.setSearchFilter(ent.name);
  }

  openEntityForm(): void {
    const firstType = Object.keys(this.store.spaceMeta()?.typeSchemas?.entity ?? {})[0] ?? '';
    this.entityForm = { name: '', type: firstType, tags: [], description: '', properties: this.store.buildPropertiesObject('entity', {}, firstType) };
    this.createdFrom = JSON.stringify(this.entityForm);
    this.createFailure.set(null);
    this.showEntityForm.set(true);
  }

  /**
   * Called when the entity type changes: the old type's untouched seeds go and the new type's are added; whatever else the form
   * holds stays (a stored key the new type does not declare is shown marked, never silently dropped).
   */
  onEntityTypeChange(type: string, target: 'create' | 'inline'): void {
    const form = target === 'create' ? this.entityForm : this.editEntity;
    const from = form.type;
    form.type = type;
    form.properties = this.store.retypeProperties('entity', form.properties, from, type, target === 'create' ? undefined : this.editStored);
  }

  createEntity(): void {
    if (!this.entityForm.name.trim()) return;
    this.creatingEntity.set(true);
    this.createFailure.set(null);
    // `type` in the initialiser rather than assigned after: it is required in the signature now, which is
    // what makes a second caller unable to omit it and find out from a 400. Owner's ruling `P-31`.
    const body: Parameters<BrainApi['createEntity']>[1] = {
      name: this.entityForm.name.trim(),
      type: this.entityForm.type.trim(),
    };
    if (this.entityForm.tags.length) body.tags = this.entityForm.tags;
    if (this.entityForm.description.trim()) body.description = this.entityForm.description.trim();
    const props = this.store.stripEmptyOptionalProps(this.entityForm.properties, this.store.entitySchema(this.entityForm.type));
    if (Object.keys(props).length) body.properties = props;
    this.brainApi.createEntity(this.spaceId(), body).subscribe({
      next: (answer) => {
        this.takeWarnings(answer);
        this.creatingEntity.set(false);
        this.showEntityForm.set(false);
        this.entityForm = { name: '', type: '', tags: [], description: '', properties: {} as Record<string, string | number | boolean> };
        this.mutated.emit();
        this.load();
      },
      error: (err) => { this.creatingEntity.set(false); this.createFailure.set(err); },
    });
  }

  startEditEntity(ent: Entity): void {
    this.recordList.editingId.set(ent._id);
    this.recordList.clearEditFailure();
    this.editStored = new Set(Object.keys(ent.properties ?? {}));
    this.editOriginalType = ent.type ?? '';
    this.editEntity = {
      name: ent.name,
      type: ent.type ?? '',
      tags: ent.tags ?? [],
      description: ent.description ?? '',
      properties: this.store.buildPropertiesObject('entity', ent.properties ?? {}, ent.type),
    };
    this.editedFrom = JSON.stringify(this.editEntity);
  }

  saveEditEntity(id: string): void {
    this.recordList.editSaving.set(true);
    this.recordList.clearEditFailure();
    const entProps = this.store.stripEmptyOptionalProps(this.editEntity.properties, this.store.entitySchema(this.editEntity.type));
    const body: Parameters<BrainApi['updateEntity']>[2] = {
      name: this.editEntity.name.trim(),
      type: this.editEntity.type.trim(),
      tags: this.editEntity.tags,
      description: this.editEntity.description.trim(),
      ...(Object.keys(entProps).length ? { properties: entProps } : {}),
    };
    saveWithRetype(this.retype, b => this.brainApi.updateEntity(this.spaceId(), id, b), body, body.type !== this.editOriginalType,
      { stored: this.editStored }).subscribe({
      next: (answer) => {
        const updated = this.takeWarnings(answer);
        this.recordList.editSaving.set(false);
        this.recordList.editingId.set('');
        this.store.entities.update(list => list.map(e => e._id === id ? updated : e));
      },
      error: (err) => {
        this.recordList.editSaving.set(false);
        // Declining the removal puts the type back, and the properties with it: nothing was sent.
        if (isRetypeCancelled(err)) { this.onEntityTypeChange(this.editOriginalType, 'inline'); return; }
        this.recordList.failEdit(err);
      },
    });
  }

  /**
   * Delete an entity, and offer the cascade when the server refuses because something points at it.
   *
   * ## What was wrong, reported by the owner 2026-09-22
   *
   * *"in brain ui when i want to delete an entity that has an edge it silently fails to delete"*. The
   * handler was `error: () => {}`. The server answers `409` with the blocking records, the preview route
   * and the name of the parameter that authorises a cascade — all of it thrown away, leaving the row on
   * screen and nothing said. The operator's own click looked like it had not registered.
   *
   * ## Why the preview is fetched rather than taken from the refusal
   *
   * The `409` lists what blocks the delete but carries no TOKEN, and the token is what authorises the
   * set. It is derived from the set rather than stored, so it cannot be minted here — one extra GET on a
   * path that is about to open a dialog anyway.
   *
   * ## Why a plain delete is still tried first
   *
   * An entity with nothing pointing at it deletes in one click, as it always has. Asking for confirmation
   * of a cascade that would remove nothing is a dialog that teaches people to dismiss dialogs.
   */
  async deleteEntity(id: string): Promise<void> {
    this.recordList.confirmDeleteId.set('');
    this.recordList.deleteError.set('');
    await this.tryDelete(id);
  }

  /**
   * One attempt, and the `409` handling that can ask again.
   *
   * Recursive on a STALE token only, and bounded by the operator: each pass opens a dialog, so it cannot
   * spin. The server recomputes the set and returns the CURRENT preview with its refusal, which is why
   * the answer is to re-ask rather than to retry — a record added since they looked must not be removed
   * by a decision taken before it existed.
   */
  private async tryDelete(id: string, cascadeToken?: string): Promise<void> {
    try {
      await firstValueFrom(this.brainApi.deleteEntity(this.spaceId(), id, cascadeToken));
      this.store.entities.update(list => list.filter(e => e._id !== id));
      this.mutated.emit();
    } catch (err: unknown) {
      const e = err as { status?: number; error?: { error?: string; preview?: CascadePreview } };
      if (e?.status !== 409) {
        // Every other failure — a 500, an expired token, a space that has gone away. Identical to a
        // click that never happened until this line existed.
        this.recordList.deleteError.set(refusalText(this.transloco, e ?? {}, 'refusal.failed.delete'));
        return;
      }
      // A refusal that already carries the fresh preview (a stale token) saves the round trip.
      const preview = e.error?.preview
        ?? await firstValueFrom(this.brainApi.cascadePreview(this.spaceId(), id));
      // A cascade removes EDGES only (server: brain/entity-delete-cascade.ts). A fact, chrono entry or file that names the entity is a
      // record of its own, so the server refuses the cascade; offering it anyway reopened the same dialog on every confirm, and nothing
      // was ever deleted. Say which records are in the way instead.
      const records = preview.removes.filter(r => r.type !== 'edge');
      if (records.length > 0) {
        const counts = new Map<string, number>();
        for (const r of records) counts.set(r.type, (counts.get(r.type) ?? 0) + 1);
        const list = formatList([...counts].map(([type, n]) => this.cascadeCount(type, n)), this.language());
        this.recordList.deleteError.set(this.transloco.translate('brain.cascade.blockedByRecords', { list }));
        return;
      }
      if (await this.confirmCascade(preview)) await this.tryDelete(id, preview.token);
    }
  }

  /**
   * "3 edges", "1 chrono entry": one counted line per kind, in the reader's plural form. Each kind names its base as a literal so the
   * key-coverage gate can hold every locale to every plural category; a kind the server adds later shows its count and its name.
   */
  private cascadeCount(type: string, n: number): string {
    switch (type) {
      case 'edge': return this.plural.text('brain.cascade.kind.edge', n);
      case 'fact': return this.plural.text('brain.cascade.kind.fact', n);
      case 'chrono': return this.plural.text('brain.cascade.kind.chrono', n);
      case 'file': return this.plural.text('brain.cascade.kind.file', n);
      case 'face': return this.plural.text('brain.cascade.kind.face', n);
      default: return `${n} ${type}`;
    }
  }

  /**
   * Ask, showing what goes — COUNTED BY KIND rather than listed.
   *
   * A list of identifiers is not something an operator can act on, and the decision in front of them is
   * *how much goes with it*. Twenty UUIDs obscure that; "3 edges, 1 chrono entry" is the answer.
   *
   * It also says what does NOT go, because that is the half people fear: an edge is removed, and the
   * record at the other end of it is not.
   */
  private confirmCascade(preview: CascadePreview): Promise<boolean> {
    const counts = new Map<string, number>();
    for (const r of preview.removes) counts.set(r.type, (counts.get(r.type) ?? 0) + 1);
    const lines = [...counts].map(([type, n]) => `  • ${this.cascadeCount(type, n)}`);

    return this.confirmDialog.confirm({
      title: this.transloco.translate('brain.cascade.title'),
      message: [
        this.transloco.translate('brain.cascade.intro'),
        lines.join('\n'),
        this.transloco.translate('brain.cascade.otherEndSafe'),
      ].join('\n\n'),
      confirmLabel: this.transloco.translate('brain.cascade.confirm'),
      danger: true,
    });
  }
}
