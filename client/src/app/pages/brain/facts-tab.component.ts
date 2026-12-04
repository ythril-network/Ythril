import { ChangeDetectionStrategy, Component, inject, output, signal } from '@angular/core';
import { SupersededBadgeComponent } from '../../shared/superseded-badge.component';
import { ForkMarkerComponent } from '../../shared/fork-marker.component';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { catchError, of, switchMap } from 'rxjs';
import { Fact } from '../../core/api.types';
import { recordOf, interactiveRecallBody } from './recall-hits';
import { INTERACTIVE_DEBOUNCE_MS } from '../../core/latest-wins';
import { BrainApi, type VersionArgs } from '../../core/brain-api.service';
import { DefinitionLanding } from './definition-landing';
import { DefinitionChipsComponent } from './definition-chips.component';
import { TagInputComponent } from '../../shared/tag-input.component';
import { PropertiesViewComponent } from '../../shared/properties-view.component';
import { PropertiesEditorComponent } from '../../shared/properties-editor.component';
import { EntityRefFieldComponent } from './entity-ref-field.component';
import { PhIconComponent } from '../../shared/ph-icon.component';
import { ErrorStateComponent } from '../../shared/error-state.component';
import { RecordDrawerState } from './record-drawer-state.service';
import { RecordTabBase } from './record-tab-base';
import { holdUnsavedEdits } from '../../core/unsaved-edits';
import { SortableHeaderComponent } from './sortable-header.component';
import { RecordOrderLineComponent } from './record-order-line.component';
import { RecordSearchBarComponent } from './record-search-bar.component';
import { BRAIN_CHIP_STYLES } from './brain-form.styles';
import { BRAIN_RECORD_TABLE_STYLES } from './brain-table.styles';
import { HscrollTopDirective } from '../../shared/hscroll-top.directive';
import { TimestampComponent } from '../../shared/timestamp.component';
import { refusalText, type RefusalSource } from '../../core/refusal-text';
import { propertyErrorsOf, refusalViewOf } from '../../core/refusal-signals';
import { RetypeConfirmService } from '../../core/retype-confirm.service';
import { RefusalAlertComponent } from '../../shared/refusal-alert.component';
import { WriteWarningsComponent } from '../../shared/write-warnings.component';
import { isRetypeCancelled, saveWithRetype } from './retype-flow';

/**
 * The Memories record tab, extracted from BrainComponent (A17.9b-6d) — the first of the five record
 * tabs to become its own component. Owns the memory create form, the (drawer-superseded) inline edit,
 * delete, and the tab's own search / filter / pagination + loader. Reads records and derived views
 * from BrainStore; shares the singleton load/edit/delete interaction with the shell via
 * RecordListState; uses EntityRefPicker for entity chips and RecordDrawerState to open the detail
 * drawer.
 *
 * Self-loading: the shell renders this behind `@if (activeTab() === 'facts')`, so it is created on
 * activation and destroyed on switch. An effect on the `spaceId` input loads on creation and reloads
 * on a space switch while mounted. Create/delete emit `mutated` so the shell can refresh the tab-count
 * stats (the one legitimate output — tab counts are parent view-state).
 *
 * OnPush: every async path writes a signal; the plain ngModel form models render because a sibling
 * signal write (`showMemoryForm`/`recordList.editingId`) happens in the same turn.
 */
@Component({
  selector: 'app-facts-tab',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule, FormsModule, TranslocoPipe, TagInputComponent, PropertiesViewComponent, PropertiesEditorComponent, EntityRefFieldComponent, PhIconComponent, ErrorStateComponent, RecordSearchBarComponent, SortableHeaderComponent, RecordOrderLineComponent, HscrollTopDirective, TimestampComponent, SupersededBadgeComponent, ForkMarkerComponent, RefusalAlertComponent, WriteWarningsComponent, DefinitionChipsComponent],
  styles: [BRAIN_CHIP_STYLES, BRAIN_RECORD_TABLE_STYLES],
  template: `

          <div class="content-header">
            <app-record-search-bar
              [value]="store.memorySearch()" (valueChange)="onMemorySearch($event)"
              placeholder="brain.facts.searchPlaceholder" />
            @if (!isView()) {
              <button class="btn-primary btn btn-sm" (click)="openMemoryForm()" [disabled]="showMemoryForm()">{{ 'brain.facts.addButton' | transloco }}</button>
            }
          </div>

          <!-- Add memory form -->
          @if (showMemoryForm()) {
            <form class="create-form" (ngSubmit)="createMemory()">
              <!-- Field order matches the table columns: Fact, Description, tags, entities, properties.
                   Fact and Description are the two multiline fields and share one size (feedback). -->
              <div class="form-row rich">
                <div class="field">
                  <label>{{ 'common.form.fact' | transloco }}</label>
                  <textarea [(ngModel)]="memoryForm.fact" name="fact" rows="3" required></textarea>
                </div>
                <div class="field">
                  <label>{{ 'common.form.description' | transloco }}</label>
                  <textarea [(ngModel)]="memoryForm.description" name="description" rows="3"></textarea>
                </div>
              </div>
              <div class="form-row rich">
                <div class="field">
                  <!-- TYPE follows the SERVER, and which control appears depends on the space.
                       This was free text with suggestions on the stated reasoning that "the server does not
                       restrict it ... a <select> would be stricter than the API". That reasoning was correct
                       and is now inverted: since P-24 (owner, 2026-08-30) declaring typeSchemas.fact makes
                       those names the allowed set, exactly as for entities, edges and chrono. Keeping free
                       text in such a space would let the form submit a value the server refuses, which is the
                       same defect the other way round. A space declaring NO memory types is unrestricted, and
                       there the free-text control is still the right one. -->
                  <label>{{ 'common.form.type' | transloco }}</label>
                  @if (store.memoryTypesAreRestricted()) {
                    <select [ngModel]="memoryForm.type" (ngModelChange)="onMemoryTypeChange($event, 'create')" name="memFormType">
                      <option value="">{{ 'brain.facts.form.typePlaceholder' | transloco }}</option>
                      @for (t of store.memoryAllowedTypes(); track t) { <option [value]="t">{{ t }}</option> }
                    </select>
                  } @else {
                    <input type="text" [ngModel]="memoryForm.type" (ngModelChange)="onMemoryTypeChange($event, 'create')" name="memFormType" list="memTypeOptions"
                           [placeholder]="'brain.facts.form.typePlaceholder' | transloco" />
                    <datalist id="memTypeOptions">
                      @for (t of store.memoryTypeOptions(); track t) { <option [value]="t"></option> }
                    </datalist>
                  }
                </div>
                <div class="field">
                  <label>{{ 'common.form.tags' | transloco }}</label>
                  <app-tag-input [(value)]="memoryForm.tags" [suggestions]="store.memoryTagSuggestions()" inputName="memFormTags" />
                </div>
                <div class="field">
                  <label>{{ 'common.form.entities' | transloco }}</label>
                  <app-entity-ref-field [target]="memoryForm" [spaceId]="spaceId()" />
                </div>
                <div class="field">
                  <label>{{ 'common.form.properties' | transloco }}</label>
                  <app-properties-editor [schema]="store.memorySchema(memoryForm.type)" [required]="store.requiredProps(store.memorySchema(memoryForm.type))" [errors]="createErrors()" [(value)]="memoryForm.properties" />
                </div>
              </div>
              <div style="display:flex; gap:8px;">
                <button class="btn-primary btn btn-sm" type="submit" [disabled]="creatingMemory() || !memoryForm.fact.trim()">
                  @if (creatingMemory()) { <span class="spinner" style="width:12px;height:12px;border-width:2px;"></span> }
                  {{ 'common.save' | transloco }}
                </button>
                <button class="btn-secondary btn btn-sm" type="button" (click)="showMemoryForm.set(false)">{{ 'common.cancel' | transloco }}</button>
              </div>
            </form>
          }

          <app-refusal-alert [view]="createRefusal()" idPrefix="mem-create-refusal" />
          <app-write-warnings [warnings]="writeWarnings()" [truncated]="writeWarningsTruncated()" (dismissed)="dismissWriteWarnings()" />

          <!-- Tag/type filtering now docks in the column headers (2b-ii). The active ENTITY filter —
               set by clicking an entity chip in a row — stays as an indicator chip here since it has
               no column of its own. -->
          @if (filterEntity(); as ent) {
            <div class="list-filter-row">
              <span class="filter-chip">{{ 'brain.filter.entityPrefix' | transloco }} {{ ent }} <button [attr.aria-label]="'brain.filter.clearEntityAriaLabel' | transloco" (click)="clearFilter('entity')"><ph-icon name="x" [size]="12"/></button></span>
            </div>
          }

          @if (recordList.deleteError()) {
            <div class="delete-error" role="alert">
              {{ 'brain.deleteFailed' | transloco: { reason: recordList.deleteError() } }}
            </div>
          }
          <app-definition-chips [landing]="landing" [spaceId]="spaceId()" kind="fact" [type]="recordFilter().type" [wider]="store.typeReadsWider('fact', recordFilter().type)"
            (clearType)="removeLandingType()" (clearDefinition)="removeDefinitionFilter()" />
          <app-record-order-line [sortField]="sortField()" [ranked]="!!store.memorySearch().trim()" />
          <div class="table-wrapper" hscrollTop>
            <table>
              <thead>
                <tr>
                  <th app-sort-th label="brain.facts.table.fact">
                    <input class="col-filter-input" type="text" [ngModel]="search()" (ngModelChange)="setSearchFilter($event)"
                      [placeholder]="'brain.filter.searchPlaceholder' | transloco" [attr.aria-label]="'brain.filter.searchPlaceholder' | transloco" />
                  </th>@if (landing.active()) { <th>{{ 'brain.list.typeDefinitionColumn' | transloco }}</th> }<th app-sort-th label="brain.facts.table.description">
                    <input class="col-filter-input" type="text" [ngModel]="recordFilter().description" (ngModelChange)="setDescriptionFilter($event)"
                      [placeholder]="'brain.filter.descriptionPlaceholder' | transloco" [attr.aria-label]="'brain.filter.descriptionPlaceholder' | transloco" />
                  </th><th app-sort-th field="type" label="brain.facts.table.type" [activeField]="sortField()" [dir]="sortDir()" (sort)="setSort($event)">
                    <select class="col-filter-select" [ngModel]="recordFilter().type" (ngModelChange)="setTypeFilter($event)" [attr.aria-label]="'brain.filter.label' | transloco">
                      <option value="">{{ 'brain.filter.allTypes' | transloco }}</option>
                      @for (t of store.memoryTypeOptions(); track t) { <option [value]="t">{{ t }}</option> }
                    </select>
                  </th><th app-sort-th label="brain.facts.table.tags">
                    <input class="col-filter-input" type="text" [ngModel]="recordFilter().tag" (ngModelChange)="setTagFilter($event)"
                      [attr.list]="tagListId" [placeholder]="'brain.filter.tagPlaceholder' | transloco" [attr.aria-label]="'brain.filter.tagPlaceholder' | transloco" />
                    <datalist [id]="tagListId">@for (s of store.memoryTagSuggestions(); track s) { <option [value]="s"></option> }</datalist>
                  </th>
                  <th app-sort-th label="brain.facts.table.entities">
                    <input class="col-filter-input" type="text" [ngModel]="recordFilter().entityName" (ngModelChange)="setNameFilter('entityName', $event)"
                      [placeholder]="'brain.filter.entityNamePlaceholder' | transloco" [attr.aria-label]="'brain.filter.entityNamePlaceholder' | transloco" />
                  </th><th app-sort-th label="brain.facts.table.properties">
                    <input class="col-filter-input" type="text" [ngModel]="recordFilter().properties" (ngModelChange)="setPropertiesFilter($event)"
                      [placeholder]="'brain.filter.propertiesPlaceholder' | transloco" [attr.aria-label]="'brain.filter.propertiesPlaceholder' | transloco" />
                  </th><th app-sort-th field="createdAt" label="brain.facts.table.created" [activeField]="sortField()" [dir]="sortDir()" (sort)="setSort($event)"></th><th></th>
                </tr>
              </thead>
              <tbody>
                @for (mem of store.facts(); track mem._id) {
                  @if (recordList.editingId() === mem._id) {
                    <tr>
                      <td [attr.colspan]="landing.active() ? 9 : 8">
                        <div class="create-form" style="border:none; padding:8px 0;">
                          <div class="field" style="flex:2; min-width:200px; margin-bottom:0;">
                            <label>{{ 'common.form.fact' | transloco }}</label>
                            <textarea [(ngModel)]="editMemory.fact" name="editFact" rows="2" style="width:100%;"></textarea>
                          </div>
                          <div class="field" style="flex:1; min-width:160px; margin-bottom:0;">
                            <label>{{ 'common.form.description' | transloco }}</label>
                            <textarea [(ngModel)]="editMemory.description" name="editDesc" rows="2" style="resize:vertical;"></textarea>
                          </div>
                          <div class="field" style="flex:1; min-width:140px; margin-bottom:0;">
                            <label>{{ 'common.form.type' | transloco }}</label>
                            @if (store.memoryTypesAreRestricted()) {
                              <select [ngModel]="editMemory.type" (ngModelChange)="onMemoryTypeChange($event, 'inline')" name="editMemType">
                                <option value="">{{ 'brain.facts.form.typePlaceholder' | transloco }}</option>
                                @for (t of store.memoryAllowedTypes(); track t) { <option [value]="t">{{ t }}</option> }
                              </select>
                            } @else {
                              <input type="text" [ngModel]="editMemory.type" (ngModelChange)="onMemoryTypeChange($event, 'inline')" name="editMemType" list="memEditTypeOptions"
                                     [placeholder]="'brain.facts.form.typePlaceholder' | transloco" />
                              <datalist id="memEditTypeOptions">
                                @for (t of store.memoryTypeOptions(); track t) { <option [value]="t"></option> }
                              </datalist>
                            }
                          </div>
                          <div class="field" style="flex:1; min-width:180px; margin-bottom:0;">
                            <label>{{ 'common.form.tags' | transloco }}</label>
                            <app-tag-input [(value)]="editMemory.tags" [suggestions]="store.memoryTagSuggestions()" inputName="memEditTags" />
                          </div>
                          <div class="field" style="flex:1; min-width:140px; margin-bottom:0;">
                            <label>{{ 'common.form.entities' | transloco }}</label>
                            <app-entity-ref-field [target]="editMemory" [spaceId]="spaceId()" />
                          </div>
                          <div class="field" style="flex:1; min-width:220px; margin-bottom:0;">
                            <label>{{ 'common.form.properties' | transloco }}</label>
                            <app-properties-editor
                              [schema]="store.memorySchema(editMemory.type)"
                              [required]="store.requiredProps(store.memorySchema(editMemory.type))"
                              [errors]="editErrors()"
                              [(value)]="editMemory.properties"
                            />
                          </div>
                          <div style="display:flex; gap:6px; align-items:flex-end;">
                            <button class="btn btn-sm btn-primary" [disabled]="recordList.editSaving()" (click)="saveEditMemory(mem._id)">
                              @if (recordList.editSaving()) { <span class="spinner" style="width:11px;height:11px;border-width:2px;"></span> } {{ 'common.save' | transloco }}
                            </button>
                            <button class="btn btn-sm btn-secondary" (click)="recordList.cancelEdit()">{{ 'common.cancel' | transloco }}</button>
                          </div>
                          <app-refusal-alert style="flex-basis:100%" [view]="editRefusal()" idPrefix="mem-edit-refusal" />
                        </div>
                      </td>
                    </tr>
                  } @else {
                    <tr>
                      <td style="max-width:300px; white-space:pre-wrap; word-break:break-word;">{{ mem.fact }} <app-superseded-badge [superseded]="mem.superseded" /> <app-fork-marker [forkOf]="mem.forkOf" kind="fact" /></td>
                      @if (landing.active()) { <td style="white-space:nowrap;">@if (landing.cell(mem); as c) { {{ c.key | transloco: c.params }} }</td> }
                      <td class="desc-cell" style="max-width:180px;" [title]="mem.description ?? ''">
                        <div class="desc-clamp">{{ mem.description || '—' }}</div>
                      </td>
                      <td style="font-size:11px; white-space:nowrap;">{{ mem.type || '—' }}</td>
                      <td style="font-size:11px;">
                        @for (tag of (mem.tags ?? []); track tag) { <span class="tag tag-clickable" (click)="applyFilter('tag', tag)">{{ tag }}</span> }
                        @if (!(mem.tags?.length)) { <span style="color:var(--text-muted)">—</span> }
                      </td>
                      <td style="font-size:11px;">
                        @if (mem.linkEntities?.length) {
                          <div class="chip-list">
                            @for (id of mem.linkEntities!; track id) {
                              <span class="chip" [title]="id">{{ picker.entityNameCache()[id] || id.slice(0,8) + '…' }}</span>
                            }
                          </div>
                        } @else { <span style="color:var(--text-muted)">—</span> }
                      </td>
                      <td><app-properties-view [properties]="mem.properties" [schema]="store.memorySchema(mem.type)" /></td>
                      <td><app-timestamp [value]="mem.createdAt"/></td>
                      <td style="white-space:nowrap;">
                        <button class="icon-btn" [attr.title]="'common.viewDetails' | transloco" [attr.aria-label]="'common.viewDetailsOf' | transloco: { name: mem.fact }" (click)="drawerState.open('fact', mem)"><ph-icon name="eye" [size]="16"/></button>
                        @if (isView()) {
                          <!-- a personal view never writes: no delete -->
                        } @else if (recordList.confirmDeleteId() === mem._id) {
                          <span class="inline-confirm">
                            {{ 'common.deleteConfirm' | transloco }}
                            <button class="btn btn-sm btn-danger" (click)="deleteFact(mem._id)">{{ 'common.yes' | transloco }}</button>
                            <button class="btn btn-sm btn-secondary" (click)="cancelDelete()">{{ 'common.no' | transloco }}</button>
                          </span>
                        } @else {
                          <button class="icon-btn danger" [attr.title]="'brain.facts.deleteTitle' | transloco" [attr.aria-label]="'brain.facts.deleteAriaLabel' | transloco: { name: mem.fact }" (click)="requestDelete(mem._id)"><ph-icon name="x" [size]="16"/></button>
                        }
                      </td>
                    </tr>
                  }
                } @empty {
                  <tr><td [attr.colspan]="landing.active() ? 9 : 8">
                    @if (recordList.loadError() !== null) {
                      <app-error-state [message]="'brain.error.loadFacts' | transloco" [reason]="recordList.loadError() ?? ''" (retry)="retryCurrentTab()" />
                    } @else {
                    <div class="empty-state" style="padding:32px">
                      <div class="empty-state-icon"><ph-icon name="brain" [size]="48"/></div>
                      @if (store.memorySearch()) {
                        <h3>{{ 'common.noMatches' | transloco }}</h3>
                        <p>{{ 'brain.facts.empty.noMatchQuery' | transloco: { query: store.memorySearch() } }}</p>
                      } @else {
                        <h3>{{ 'brain.facts.empty.title' | transloco }}</h3>
                        <p>{{ 'brain.facts.empty.body' | transloco }}</p>
                      }
                    </div>
                    }
                  </td></tr>
                }
              </tbody>
            </table>
          </div>
          @if (!store.memorySearch().trim()) {
            <div class="pagination">
              <button class="btn btn-sm btn-secondary" [disabled]="skip() === 0" (click)="prevPage()"><ph-icon name="arrow-left" [size]="14" style="display:inline-flex;vertical-align:middle;"/> {{ 'common.prev' | transloco }}</button>
              <span class="pager-info">{{ store.facts().length ? (skip() + 1) + '–' + (skip() + store.facts().length) : '–' }}</span>
              <button class="btn btn-sm btn-secondary" [disabled]="store.facts().length < pageSize" (click)="nextPage()">{{ 'common.next' | transloco }} <ph-icon name="arrow-right" [size]="14" style="display:inline-flex;vertical-align:middle;"/></button>
            </div>
          }
  `,
})
export class FactsTabComponent extends RecordTabBase {
  readonly drawerState = inject(RecordDrawerState);
  private brainApi = inject(BrainApi);
  private transloco = inject(TranslocoService);
  private retype = inject(RetypeConfirmService);

  /** Emitted after a create/delete so the shell can refresh the space's tab-count stats. */
  readonly mutated = output<void>();

  filterEntity = signal('');

  showMemoryForm = signal(false);
  creatingMemory = signal(false);
  /** The refused answer of the last create, as the request gave it; `createRefusal` is its words and rows, `createErrors` the messages on property keys. */
  createFailure = signal<RefusalSource | null>(null);
  readonly createRefusal = refusalViewOf(this.transloco, this.createFailure, 'refusal.failed.createMemory');
  readonly createErrors = propertyErrorsOf(this.createRefusal);
  readonly editRefusal = refusalViewOf(this.transloco, this.recordList.editFailure, 'refusal.failed.save');
  readonly editErrors = propertyErrorsOf(this.editRefusal);
  /** The keys the memory being edited STORED, and the type it had: what a type change must keep, and what Cancel on the retype confirmation goes back to. */
  private editStored: ReadonlySet<string> = new Set();
  private editOriginalType = '';
  memoryForm = { fact: '', type: '', tags: [] as string[], linkEntities: '', description: '', properties: {} as Record<string, string | number | boolean> };
  /** `type` is optional on the model: an edit model without one (an older caller's) leaves the memory's type alone. */
  editMemory: { fact: string; type?: string; tags: string[]; linkEntities: string; description: string; properties: Record<string, string | number | boolean> } =
    { fact: '', type: '', tags: [], linkEntities: '', description: '', properties: {} };
  /** What the create form and the inline row were opened with: the draft is dirty while it differs (`holdUnsavedEdits`, Q-701). */
  private createdFrom = '';
  private editedFrom = JSON.stringify(this.editMemory);

  constructor() {
    super();
    holdUnsavedEdits(() =>
      (this.showMemoryForm() && JSON.stringify(this.memoryForm) !== this.createdFrom)
      || (this.recordList.editingId() !== '' && JSON.stringify(this.editMemory) !== this.editedFrom));
  }

  /** `?type=` (with `&definition=`, a type's history landing here) seeds the type filter on the tab's first load (Q-744). */
  protected readonly landing = new DefinitionLanding('fact', () => this.relandOnLink());

  protected override resetOnSpaceChange(): void {
    this.recordFilter.set({ type: this.landing.takeType(), tag: '', description: '', properties: '', fromName: '', toName: '', entityName: '' });
    this.filterEntity.set('');
  }

  protected override load(): void {
    const spaceId = this.spaceId();
    if (!spaceId) return;
    const filters:{ tag?: string; entity?: string; type?: string; description?: string; properties?: string; entityName?: string } & VersionArgs = { ...this.landing.listArgs() };
    if (this.recordFilter().tag) filters.tag = this.recordFilter().tag;
    if (this.filterEntity()) filters.entity = this.filterEntity();
    if (this.recordFilter().type) filters.type = this.recordFilter().type;
    if (this.recordFilter().description) filters.description = this.recordFilter().description;
    if (this.recordFilter().entityName) filters.entityName = this.recordFilter().entityName;
    if (this.recordFilter().properties) filters.properties = this.recordFilter().properties;
    // Through the tab's rows slot (Q-112): a newer filter's request, or a semantic search, cancels this one.
    this.loadRows(this.brainApi.listFacts(spaceId, this.pageSize, this.skip(), filters, this.sortParam(), this.searchParam()),
      ({ facts }) => {
        this.store.facts.set(facts);
        this.landing.readColumn(spaceId, this.recordFilter().type, facts);
        const ids = [...new Set(facts.flatMap(m => m.linkEntities ?? []))];
        if (ids.length) this.picker.resolveEntityNames(ids);
      });
  }

  /**
   * The top-bar search is SEMANTIC-only (2b-iii-c): typing issues a debounced `recallBrain`. Plain
   * substring search moved to the docked Fact column freetext filter (server-side, via `load()`).
   * Clearing the box restores the normal paginated list.
   */
  onMemorySearch(q: string): void {
    this.store.memorySearch.set(q);
    if (!q.trim()) { this.rows.cancel(); this.skip.set(0); this.load(); return; }
    this.rows.after(INTERACTIVE_DEBOUNCE_MS, () => this.runSemanticMemorySearch());
  }

  runSemanticMemorySearch(): void {
    const q = this.store.memorySearch().trim();
    const spaceId = this.spaceId();
    if (!q || !spaceId) { this.rows.cancel(); this.store.facts.set([]); return; }
    // Latest wins (Q-88, Q-112): through the rows slot, so this search cancels the one before it AND a list load in flight, hydration included.
    this.loadRows(this.brainApi.recallBrain(spaceId, interactiveRecallBody(q, 'fact', 20)).pipe(
      catchError(() => of({ results: [], count: 0 })),
      switchMap(res => {
      // The fields are the RECORD's, not the hit's (Q-87): read off the hit they were all undefined.
      const rows = res.results.filter(r => r.type === 'fact').map(recordOf).map(r => ({
        _id: r['_id'] as string,
        fact: (r['fact'] as string) ?? '',
        tags: (r['tags'] as string[]) ?? [],
        linkEntities: (r['linkEntities'] as string[]) ?? [],
        description: r['description'] as string | undefined,
        properties: (r['properties'] as Record<string, string | number | boolean>) ?? {},
        createdAt: (r['createdAt'] as string) ?? '',
        seq: (r['seq'] as number) ?? 0,
        author: r['author'] as { instanceId: string } | undefined,
      } as Fact));
      // A ranked answer carries no links — they are records of their own — so the chips come from the
      // same one-call hydration the list path uses. Without it a search shows none where the list shows
      // them, which reads as the links having been lost.
      return this.brainApi.withLinks(spaceId, 'fact', rows);
      }),
    ), hydrated => this.store.facts.set(hydrated));
  }

  applyFilter(type: 'tag' | 'entity', value: string): void {
    if (type === 'tag') this.recordFilter.set({ ...this.recordFilter(), tag: value });
    else this.filterEntity.set(value);
    this.skip.set(0);
    this.load();
  }

  clearFilter(which: 'tag' | 'entity' | 'all'): void {
    if (which === 'tag' || which === 'all') this.recordFilter.set({ ...this.recordFilter(), tag: '' });
    if (which === 'entity' || which === 'all') this.filterEntity.set('');
    this.skip.set(0);
    this.load();
  }

  openMemoryForm(): void {
    this.memoryForm = { fact: '', type: '', tags: [], linkEntities: '', description: '', properties: this.store.buildPropertiesObject('fact') };
    this.createdFrom = JSON.stringify(this.memoryForm);
    this.createFailure.set(null);
    this.showMemoryForm.set(true);
  }

  /**
   * A memory's type changed (create form or inline row): the old type's untouched seeds go and the new type's are added. A memory is
   * seeded from ITS OWN type; one with none is open and seeds nothing.
   */
  onMemoryTypeChange(type: string, target: 'create' | 'inline'): void {
    const form = target === 'create' ? this.memoryForm : this.editMemory;
    const from = form.type;
    form.type = type;
    form.properties = this.store.retypeProperties('fact', form.properties, from, type, target === 'create' ? undefined : this.editStored);
  }

  createMemory(): void {
    if (!this.memoryForm.fact.trim()) return;
    this.creatingMemory.set(true);
    this.createFailure.set(null);
    const linkEntities = this.memoryForm.linkEntities.split(',').map(s => s.trim()).filter(Boolean);
    const body: Parameters<BrainApi['createMemory']>[1] = { fact: this.memoryForm.fact.trim() };
    // Sent only when non-empty: an empty `type` must stay ABSENT rather than become the string "", which would
    // select typeSchemas.fact[""], find nothing, and store a type nobody can filter for.
    if (this.memoryForm.type.trim()) body.type = this.memoryForm.type.trim();
    if (this.memoryForm.tags.length) body.tags = this.memoryForm.tags;
    if (linkEntities.length) body.linkEntities = linkEntities;
    if (this.memoryForm.description.trim()) body.description = this.memoryForm.description.trim();
    const memoryProps = this.store.stripEmptyOptionalProps(this.memoryForm.properties, this.store.memorySchema(this.memoryForm.type));
    if (Object.keys(memoryProps).length) body.properties = memoryProps;
    this.brainApi.createMemory(this.spaceId(), body).subscribe({
      next: (answer) => {
        this.takeWarnings(answer);
        this.creatingMemory.set(false);
        this.showMemoryForm.set(false);
        this.memoryForm = { fact: '', type: '', tags: [], linkEntities: '', description: '', properties: {} as Record<string, string | number | boolean> };
        this.mutated.emit();
        this.load();
      },
      error: (err) => { this.creatingMemory.set(false); this.createFailure.set(err); },
    });
  }

  startEditMemory(mem: Fact): void {
    this.recordList.editingId.set(mem._id);
    this.recordList.clearEditFailure();
    this.editStored = new Set(Object.keys(mem.properties ?? {}));
    this.editOriginalType = mem.type ?? '';
    this.editMemory = {
      fact: mem.fact,
      type: mem.type ?? '',
      tags: mem.tags ?? [],
      linkEntities: (mem.linkEntities ?? []).join(', '),
      description: mem.description ?? '',
      properties: this.store.buildPropertiesObject('fact', mem.properties ?? {}, mem.type),
    };
    this.editedFrom = JSON.stringify(this.editMemory);
  }

  saveEditMemory(id: string): void {
    this.recordList.editSaving.set(true);
    this.recordList.clearEditFailure();
    const sentProps = this.store.stripEmptyOptionalProps(this.editMemory.properties,this.store.memorySchema(this.editMemory.type));
    const body: Parameters<BrainApi['updateFact']>[2] = {
      fact: this.editMemory.fact.trim(),
      // Sent even when empty, as the drawer does: on an UPDATE an absent field means "leave it alone", so a cleared type has to
      // reach the API as an explicit empty value or the type could be set and never unset.
      ...(this.editMemory.type !== undefined ? { type: this.editMemory.type.trim() } : {}),
      tags: this.editMemory.tags,
      linkEntities: this.editMemory.linkEntities.split(',').map(s => s.trim()).filter(Boolean),
      description: this.editMemory.description.trim(),
      ...(Object.keys(sentProps).length ? { properties: sentProps } : {}),
    };
    saveWithRetype(this.retype, b => this.brainApi.updateFact(this.spaceId(), id, b), body, (body.type ?? this.editOriginalType) !== this.editOriginalType,
      { stored: this.editStored }).subscribe({
      next: (answer) => {
        const updated = this.takeWarnings(answer);
        this.recordList.editSaving.set(false);
        this.recordList.editingId.set('');
        this.store.facts.update(list => list.map(m => m._id === id ? updated : m));
      },
      error: (err) => {
        this.recordList.editSaving.set(false);
        // Declining the removal puts the type back, and the properties with it: nothing was sent.
        if (isRetypeCancelled(err)) { this.onMemoryTypeChange(this.editOriginalType, 'inline'); return; }
        this.recordList.failEdit(err);
      },
    });
  }

  deleteFact(id: string): void {
    this.recordList.confirmDeleteId.set('');
    this.recordList.deleteError.set('');
    this.brainApi.deleteFact(this.spaceId(), id).subscribe({
      next: () => { this.store.facts.update(list => list.filter(m => m._id !== id)); this.mutated.emit(); },
      // Said out loud. All four record tabs answered a failed delete with `error: () => {}`,
      // so the row stayed on screen and nothing explained why — the operator's own click
      // looked like it had not registered.
      error: (e) => this.recordList.deleteError.set(refusalText(this.transloco, e, 'refusal.failed.delete')),
    });
  }
}
