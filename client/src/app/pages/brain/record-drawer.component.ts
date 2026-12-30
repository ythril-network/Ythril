import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { CommonModule } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { ActiveLanguage } from '../../core/active-language';
import type { Edge, Entity } from '../../core/api.types';
import { BrainApi } from '../../core/brain-api.service';
import { LatestWins } from '../../core/latest-wins';
import { formatList } from '../../core/list-format';
import { PluralPipe } from '../../core/plural.pipe';
import { RELATIONS_PAGE_SIZE, RelationGroup, recordIsGone, relationEndKind, type Relation, type RelationEndKind } from '../../core/record-relations';
import { InstantComponent } from '../../shared/instant.component';
import { FormsModule } from '@angular/forms';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { ModalDirective } from '../../shared/modal.directive';
import { TagInputComponent } from '../../shared/tag-input.component';
import { PropertiesEditorComponent } from '../../shared/properties-editor.component';
import { EntityRefFieldComponent } from './entity-ref-field.component';
import { ChronoDateFieldComponent } from './chrono-date-field.component';
import { FactRefFieldComponent } from './fact-ref-field.component';
import { PhIconComponent } from '../../shared/ph-icon.component';
import { RefusalAlertComponent } from '../../shared/refusal-alert.component';
import { WriteWarningsComponent } from '../../shared/write-warnings.component';
import { propertyErrorsOf, propertyReasonsOf, refusalViewOf } from '../../core/refusal-signals';
import { refusalText } from '../../core/refusal-text';
import { ToastService } from '../../core/toast.service';
import { injectIsView } from '../../core/views.store';
import { BrainStore } from './brain-store.service';
import { EntityRefPicker } from './entity-ref-picker.service';
import { RecordDrawerState, type DrawerRecord } from './record-drawer-state.service';
import { RecordTypeDefinitionComponent } from './record-type-definition.component';
import { SchemaTypeHistoryComponent } from '../settings/schema-type-history.component';
import { typeNameOf } from '../../core/type-field';
import { namedMessage } from '../../core/named-message';
import { holdUnsavedEdits } from '../../core/unsaved-edits';
import { BRAIN_CHIP_STYLES, BRAIN_DRAWER_STYLES, RECORD_RELATIONS_STYLES } from './brain-form.styles';

/**
 * The record detail drawer — edits one memory/entity/edge/chrono record, opened from every record tab.
 *
 * Extracted from BrainComponent (A17.9b-5). OnPush from birth: it renders `RecordDrawerState`'s plain
 * edit models via ngModel, which show only because `open()` writes the `drawerRecord` SIGNAL in the
 * same turn (marking this view dirty). That coupling is load-bearing and pinned by the spec.
 *
 * All three collaborators are provided by the parent shell (`RecordDrawerState`, `BrainStore`,
 * `EntityRefPicker`), so this component just injects and renders them.
 */
@Component({
  selector: 'app-record-drawer',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule, InstantComponent, FormsModule, TranslocoPipe, TagInputComponent, PropertiesEditorComponent, EntityRefFieldComponent, FactRefFieldComponent, ChronoDateFieldComponent, PhIconComponent, ModalDirective, RefusalAlertComponent, WriteWarningsComponent, RecordTypeDefinitionComponent, SchemaTypeHistoryComponent, PluralPipe],
  styles: [BRAIN_CHIP_STYLES, BRAIN_DRAWER_STYLES, RECORD_RELATIONS_STYLES],
  template: `
      @if (state.drawerRecord(); as dr) {
        <div class="drawer-overlay">
          <div class="drawer" [appModal]="'brain.drawer.recordDetailsAriaLabel' | transloco" (dismiss)="requestClose()" (click)="$event.stopPropagation()">
            <div class="drawer-header">
              <div style="flex:1; min-width:0;">
                @if (dr.kind === 'fact') { <span class="badge badge-blue" style="margin-bottom:6px; display:inline-block;">{{ 'brain.drawer.badge.fact' | transloco }}</span> }
                @if (dr.kind === 'entity') { <span class="badge badge-purple" style="margin-bottom:6px; display:inline-block;">{{ 'brain.drawer.badge.entity' | transloco }}</span> }
                @if (dr.kind === 'edge') { <span class="badge badge-blue" style="margin-bottom:6px; display:inline-block;">{{ 'brain.drawer.badge.edge' | transloco }}</span> }
                @if (dr.kind === 'chrono') { <span class="badge" style="margin-bottom:6px; display:inline-block;">{{ 'brain.drawer.badge.chrono' | transloco }}</span> }
                <div class="drawer-title">
                  @if (dr.kind === 'fact') { {{ state.drawerEditMemory.fact.length > 80 ? (state.drawerEditMemory.fact | slice:0:80) + '\u2026' : state.drawerEditMemory.fact }} }
                  @if (dr.kind === 'entity') { {{ state.drawerEditEntity.name || dr.record.name }} }
                  @if (dr.kind === 'edge') { {{ (dr.record.fromName || dr.record.from) + ' \u2192 ' + (dr.record.toName || dr.record.to) }} }
                  @if (dr.kind === 'chrono') { {{ state.drawerEditChrono.title || dr.record.title }} }
                </div>
              </div>
              <div style="display:flex; gap:8px; flex-shrink:0; align-items:flex-start; padding-top:2px;">
                @if (!isView()) {
                  <button class="btn btn-sm btn-primary" [disabled]="state.drawerSaving()" (click)="save()">
                    @if (state.drawerSaving()) { <span class="spinner" style="width:11px;height:11px;border-width:2px;"></span> } {{ 'common.save' | transloco }}
                  </button>
                }
                <button class="icon-btn" [attr.title]="'common.close' | transloco" [attr.aria-label]="'brain.drawer.closeDetailsAriaLabel' | transloco" (click)="requestClose()"><ph-icon name="x" [size]="16"/></button>
              </div>
            </div>
            <app-refusal-alert [view]="refusal()" idPrefix="drw-refusal" />
            <!-- Tracked by the object, so the same sentence again is a new alert and is read aloud again. -->
            @for (h of held(); track h) { <div class="alert alert-error" role="alert">{{ h.key | transloco: { field: h.field } }}</div> }
            <app-write-warnings [warnings]="state.drawerWarnings()" [truncated]="state.drawerWarningsTruncated()" (dismissed)="state.dismissWarnings()" />

            <!-- A record opened through a personal view is read, not edited: the fieldset disables every field under it, and there is no Save. -->
            @if (isView()) { <p class="drawer-view-notice" role="note">{{ 'brain.drawer.viewNotice' | transloco }}</p> }
            <form><fieldset [disabled]="isView()" style="border:0;margin:0;padding:0;min-width:0;">
              <!-- ── MEMORY ── -->
              @if (dr.kind === 'fact') {
                <div class="drawer-field">
                  <div class="drawer-label">{{ 'common.form.fact' | transloco }} <span style="color:var(--error)">*</span></div>
                  <textarea [(ngModel)]="state.drawerEditMemory.fact" name="drwMemFact" rows="4"></textarea>
                </div>
                <div class="drawer-field">
                  <div class="drawer-label">{{ 'common.form.description' | transloco }}</div>
                  <textarea [(ngModel)]="state.drawerEditMemory.description" name="drwMemDesc" rows="3" style="resize:vertical;"></textarea>
                </div>
                <div class="drawer-field">
                  <!-- Matches the create form exactly, and for the same reason: since P-24 a space declaring
                       typeSchemas.fact restricts memory types, so free text there would submit a value the
                       server refuses. A space declaring none is unrestricted and keeps the free-text input.
                       The two controls must agree — one door offering a type the other cannot write is the
                       shape this whole item was about. -->
                  <div class="drawer-label">{{ 'common.form.type' | transloco }}</div>
                  @if (store.memoryTypesAreRestricted()) {
                    <select [ngModel]="state.drawerEditMemory.type" (ngModelChange)="state.onMemoryTypeChange($event)" name="drwMemType">
                      <option value=""></option>
                      @for (t of store.memoryAllowedTypes(); track t) { <option [value]="t">{{ t }}</option> }
                    </select>
                  } @else {
                    <input type="text" [ngModel]="state.drawerEditMemory.type" (ngModelChange)="state.onMemoryTypeChange($event)" name="drwMemType" list="drwMemTypeOptions" />
                    <datalist id="drwMemTypeOptions">
                      @for (t of store.memoryTypeOptions(); track t) { <option [value]="t"></option> }
                    </datalist>
                  }
                </div>
                <div class="drawer-field">
                  <div class="drawer-label">{{ 'common.form.tags' | transloco }}</div>
                  <app-tag-input [(value)]="state.drawerEditMemory.tags" [suggestions]="store.memoryTagSuggestions()" inputName="drwMemTags" />
                </div>
                <div class="drawer-field">
                  <div class="drawer-label">{{ 'common.linkEntities' | transloco }}</div>
                  <app-entity-ref-field [target]="state.drawerEditMemory" [spaceId]="state.spaceId()" />
                </div>
                <div class="drawer-field">
                  <div class="drawer-label">{{ 'common.form.properties' | transloco }}</div>
                  <app-properties-editor [schema]="store.memorySchema(state.drawerEditMemory.type)" [required]="store.requiredProps(store.memorySchema(state.drawerEditMemory.type))" [errors]="propertyErrors()" [reasons]="propertyReasons()" [(value)]="state.drawerEditMemory.properties" />
                </div>
              }

              <!-- ── ENTITY ── -->
              @if (dr.kind === 'entity') {
                <div class="drawer-field">
                  <div class="drawer-label">{{ 'brain.entities.table.name' | transloco }} <span style="color:var(--error)">*</span></div>
                  <input type="text" [(ngModel)]="state.drawerEditEntity.name" name="drwEntName" />
                </div>
                <div class="drawer-field">
                  <div class="drawer-label">{{ 'common.form.type' | transloco }} @if (store.entityTypeNames().length) { <span style="color:var(--error)">*</span> }</div>
                  @if (store.entityTypeNames().length) {
                    <select [ngModel]="state.drawerEditEntity.type" name="drwEntType" (ngModelChange)="state.onEntityTypeChange($event)">
                      @for (t of store.entityTypeNames(); track t) {
                        <option [value]="t">{{ t }}</option>
                      }
                    </select>
                  } @else {
                    <input type="text" [ngModel]="state.drawerEditEntity.type" (ngModelChange)="state.onEntityTypeChange($event)" name="drwEntType" />
                  }
                </div>
                <div class="drawer-field">
                  <div class="drawer-label">{{ 'common.form.description' | transloco }}</div>
                  <textarea [(ngModel)]="state.drawerEditEntity.description" name="drwEntDesc" rows="3" style="resize:vertical;"></textarea>
                </div>
                <div class="drawer-field">
                  <div class="drawer-label">{{ 'common.form.tags' | transloco }}</div>
                  <app-tag-input [(value)]="state.drawerEditEntity.tags" [suggestions]="store.entityTagSuggestions()" inputName="drwEntTags" />
                </div>
                <div class="drawer-field">
                  <div class="drawer-label">{{ 'common.form.properties' | transloco }}</div>
                  <app-properties-editor [schema]="store.entitySchema(state.drawerEditEntity.type)" [required]="store.requiredProps(store.entitySchema(state.drawerEditEntity.type))" [errors]="propertyErrors()" [reasons]="propertyReasons()" [(value)]="state.drawerEditEntity.properties" />
                </div>
              }

              <!-- ── EDGE ── -->
              @if (dr.kind === 'edge') {
                <div class="drawer-field">
                  <div class="drawer-label">{{ 'common.form.from' | transloco }} <span class="drawer-muted">{{ 'common.readOnly' | transloco }}</span></div>
                  <div class="drawer-readonly-value">{{ dr.record.fromName || dr.record.from }}<span style="font-size:11px;"> ({{ dr.record.from }})</span></div>
                </div>
                <div class="drawer-field">
                  <div class="drawer-label">{{ 'brain.edges.table.relation' | transloco }} <span style="color:var(--error)">*</span></div>
                  @if (store.edgeLabelNames().length) {
                    <select [ngModel]="state.drawerEditEdge.label" (ngModelChange)="state.onEdgeLabelChange($event)" name="drwEdgeLabel">
                      @for (l of store.edgeLabelNames(); track l) {
                        <option [value]="l">{{ l }}</option>
                      }
                    </select>
                  } @else {
                    <input type="text" [ngModel]="state.drawerEditEdge.label" (ngModelChange)="state.onEdgeLabelChange($event)" name="drwEdgeLabel" />
                  }
                </div>
                <div class="drawer-field">
                  <div class="drawer-label">{{ 'common.form.to' | transloco }} <span class="drawer-muted">{{ 'common.readOnly' | transloco }}</span></div>
                  <div class="drawer-readonly-value">{{ dr.record.toName || dr.record.to }}<span style="font-size:11px;"> ({{ dr.record.to }})</span></div>
                </div>
                <div class="drawer-field">
                  <div class="drawer-label">{{ 'common.form.type' | transloco }}</div>
                  <input type="text" [(ngModel)]="state.drawerEditEdge.type" name="drwEdgeType" />
                </div>
                <div class="drawer-field">
                  <div class="drawer-label">{{ 'common.form.weight' | transloco }}</div>
                  <input type="number" [(ngModel)]="state.drawerEditEdge.weight" name="drwEdgeWeight" step="0.1" [attr.aria-label]="'common.form.weight' | transloco" />
                </div>
                <div class="drawer-field">
                  <div class="drawer-label">{{ 'common.form.description' | transloco }}</div>
                  <textarea [(ngModel)]="state.drawerEditEdge.description" name="drwEdgeDesc" rows="3" style="resize:vertical;"></textarea>
                </div>
                <div class="drawer-field">
                  <div class="drawer-label">{{ 'common.form.tags' | transloco }}</div>
                  <app-tag-input [(value)]="state.drawerEditEdge.tags" [suggestions]="store.edgeTagSuggestions()" inputName="drwEdgeTags" />
                </div>
                <div class="drawer-field">
                  <div class="drawer-label">{{ 'common.form.properties' | transloco }}</div>
                  <app-properties-editor [schema]="store.edgeSchema(state.drawerEditEdge.label)" [required]="store.requiredProps(store.edgeSchema(state.drawerEditEdge.label))" [errors]="propertyErrors()" [reasons]="propertyReasons()" [(value)]="state.drawerEditEdge.properties" />
                </div>
              }

              <!-- ── CHRONO ── -->
              @if (dr.kind === 'chrono') {
                <div class="drawer-field">
                  <div class="drawer-label">{{ 'common.form.title' | transloco }} <span style="color:var(--error)">*</span></div>
                  <input type="text" [(ngModel)]="state.drawerEditChrono.title" name="drwChronoTitle" />
                </div>
                <div class="drawer-field">
                  <div class="drawer-label">{{ 'common.form.type' | transloco }} <span style="color:var(--error)">*</span></div>
                  <select [ngModel]="state.drawerEditChrono.kind" name="drwChronoKind" (ngModelChange)="state.onChronoKindChange($event)">
                    @for (k of store.chronoTypeOptions(); track k) { <option [value]="k">{{ k }}</option> }
                  </select>
                </div>
                <div class="drawer-field">
                  <div class="drawer-label">{{ 'brain.chrono.table.status' | transloco }}</div>
                  <select [(ngModel)]="state.drawerEditChrono.status" name="drwChronoStatus">
                    @for (s of store.chronoStatusOptions; track s) { <option [value]="s">{{ s }}</option> }
                  </select>
                </div>
                <div class="drawer-field">
                  <div class="drawer-label">{{ 'common.form.startsAt' | transloco }} <span style="color:var(--error)">*</span></div>
                  <app-chrono-date-field name="drwChronoStarts" [label]="'common.form.startsAt' | transloco" [stored]="dr.record.startsAt" [(value)]="state.drawerEditChrono.startsAt" />
                </div>
                <div class="drawer-field">
                  <div class="drawer-label">{{ 'common.form.endsAt' | transloco }}</div>
                  <app-chrono-date-field name="drwChronoEnds" [label]="'common.form.endsAt' | transloco" [stored]="dr.record.endsAt" [(value)]="state.drawerEditChrono.endsAt" />
                </div>
                <div class="drawer-field">
                  <div class="drawer-label">{{ 'common.confidence' | transloco }} <span class="drawer-muted">(0-1)</span></div>
                  <input type="number" [(ngModel)]="state.drawerEditChrono.confidence" name="drwChronoConf" min="0" max="1" step="0.01" [attr.aria-label]="'common.confidence' | transloco" />
                </div>
                <div class="drawer-field">
                  <div class="drawer-label">{{ 'common.form.description' | transloco }}</div>
                  <textarea [(ngModel)]="state.drawerEditChrono.description" name="drwChronoDesc" rows="3"></textarea>
                </div>
                <div class="drawer-field">
                  <div class="drawer-label">{{ 'common.form.tags' | transloco }}</div>
                  <app-tag-input [(value)]="state.drawerEditChrono.tags" [suggestions]="store.chronoTagSuggestions()" inputName="drwChronoTags" />
                </div>
                <div class="drawer-field">
                  <div class="drawer-label">{{ 'common.linkEntities' | transloco }}</div>
                  <app-entity-ref-field [target]="state.drawerEditChrono" [spaceId]="state.spaceId()" />
                </div>
                <div class="drawer-field">
                  <div class="drawer-label">{{ 'common.linkFacts' | transloco }}</div>
                  <app-fact-ref-field [target]="state.drawerEditChrono" />
                </div>
                <div class="drawer-field">
                  <div class="drawer-label">{{ 'brain.chrono.table.properties' | transloco }}</div>
                  <app-properties-editor [schema]="store.chronoSchema(state.drawerChronoKind())" [required]="store.requiredProps(store.chronoSchema(state.drawerChronoKind()))" [errors]="propertyErrors()" [reasons]="propertyReasons()" [(value)]="state.drawerEditChrono.properties" />
                </div>
              }
            </fieldset></form>

            <!-- Relations (Q-949): outside the form, so a personal view's disabled fieldset leaves them followable. -->
            @if (dr.kind === 'edge') {
              <section class="rel-section" aria-labelledby="drw-rel-heading">
                <h3 class="rel-heading" id="drw-rel-heading">{{ 'brain.drawer.relations.ends' | transloco }} <span class="rel-count">{{ edgeEnds(dr.record).length }}</span></h3>
                <ul class="rel-list">
                  @for (end of edgeEnds(dr.record); track end.key) {
                    <li class="rel-row">
                      <span class="rel-self">{{ end.key | transloco }}</span>&ngsp;
                      @if (end.kind === 'file') { <span class="rel-name">{{ end.name }}</span> }
                      @else { <button type="button" class="rel-name" [attr.aria-label]="'brain.drawer.relations.openRecord' | transloco: { name: end.name }" (click)="openEnd(end.kind, end.id, dr.record._id + end.key)">{{ end.name }}</button> }
                      @if (end.kind !== 'entity') { <span class="rel-kind">{{ 'brain.drawer.relations.kind.' + end.kind | transloco }}</span> }
                      <ng-container [ngTemplateOutlet]="endNote" [ngTemplateOutletContext]="{ $implicit: noteOf(dr.record._id + end.key) }" />
                    </li>
                  }
                </ul>
                <p class="rel-none" style="margin-top:6px">{{ 'brain.drawer.relations.edgeNote' | transloco }}</p>
              </section>
            } @else {
              <section class="rel-section" aria-labelledby="drw-rel-heading">
                <h3 class="rel-heading" id="drw-rel-heading">{{ 'brain.drawer.relations.heading' | transloco }} @if (relationsTotal() !== null) { <span class="rel-count">{{ relationsTotal() }}</span> }</h3>
                @if (relationsTotal() === 0) {
                  <p class="rel-empty">{{ 'brain.drawer.relations.empty' | transloco }}</p>
                } @else if (reading()) {
                  <p class="rel-none" role="status">{{ 'brain.drawer.relations.loading' | transloco }}</p>
                } @else {
                  @for (g of groups; track g.direction) {
                    <section class="rel-group" [attr.aria-label]="groupKey(g) | transloco">
                      <h4 class="rel-group-title"><span aria-hidden="true">{{ g.direction === 'out' ? '→' : '←' }}</span>{{ groupKey(g) | transloco }} @if (g.total() !== null) { <span class="rel-count">{{ g.total() }}</span> }</h4>
                      @if (g.failed()) {
                        <p class="rel-none" role="alert">{{ 'brain.drawer.relations.failed' | transloco }}</p>
                      } @else if (g.total() === 0) {
                        <p class="rel-none">{{ 'brain.drawer.relations.none' | transloco }}</p>
                      } @else if (g.relations().length) {
                        <ul class="rel-list">
                          @for (r of g.relations(); track r.edge._id) {
                            <li class="rel-row">
                              @if (g.direction === 'out') {
                                <ng-container [ngTemplateOutlet]="chip" [ngTemplateOutletContext]="{ $implicit: r, dr: dr, out: true }" />
                                <span class="rel-arrow" aria-hidden="true">{{ '→' }}</span>
                                <ng-container [ngTemplateOutlet]="name" [ngTemplateOutletContext]="{ $implicit: r }" />
                              } @else {
                                <ng-container [ngTemplateOutlet]="name" [ngTemplateOutletContext]="{ $implicit: r }" />
                                <span class="rel-arrow" aria-hidden="true">{{ '→' }}</span>
                                <ng-container [ngTemplateOutlet]="chip" [ngTemplateOutletContext]="{ $implicit: r, dr: dr, out: false }" />
                              }
                              @if (r.otherKind !== 'entity') { <span class="rel-kind">{{ 'brain.drawer.relations.kind.' + r.otherKind | transloco }}</span> }
                              <ng-container [ngTemplateOutlet]="endNote" [ngTemplateOutletContext]="{ $implicit: noteOf(r.edge._id + ':end', r.edge._id + ':edge') }" />
                            </li>
                          }
                        </ul>
                        @if (g.notShown() > 0) {
                          <div class="rel-more">
                            <button type="button" class="btn btn-sm btn-secondary" [disabled]="g.loading()" (click)="g.more()">{{ moreCount(g) | plural:'brain.drawer.relations.more' }}</button>
                            <span>{{ g.notShown() | plural:'brain.drawer.relations.notShown' }}</span>
                          </div>
                          @if (g.moreFailed()) { <p class="rel-none" role="alert">{{ 'brain.drawer.relations.failed' | transloco }}</p> }
                        }
                      }
                    </section>
                  }
                }
              </section>
            }
            <ng-template #endNote let-note>
              @if (note === 'gone') { <span class="rel-gone" role="status">{{ 'brain.drawer.relations.gone' | transloco }}</span> }
              @else if (note === 'openFailed') { <span class="rel-gone" role="alert">{{ 'brain.drawer.relations.openFailed' | transloco }}</span> }
            </ng-template>
            <ng-template #name let-r>
              @if (r.otherKind === 'file') { <span class="rel-name">{{ r.otherName }}</span> }
              @else { <button type="button" class="rel-name" [attr.aria-label]="'brain.drawer.relations.openRecord' | transloco: { name: r.otherName }" (click)="openEnd(r.otherKind, r.otherId, r.edge._id + ':end')">{{ r.otherName }}</button> }
            </ng-template>
            <ng-template #chip let-r let-dr="dr" let-out="out">
              <button type="button" class="rel-label" [attr.aria-label]="'brain.drawer.relations.openRelation' | transloco: relationWords(r, dr, out)" (click)="openEnd('edge', r.edge._id, r.edge._id + ':edge')">{{ r.edge.label }}</button>
            </ng-template>

            <!-- The record's own identity rows: read-only, and disabled with the form on a view as before. -->
            <form><fieldset [disabled]="isView()" style="border:0;margin:0;padding:0;min-width:0;">
              <hr class="drawer-hr">
              @if (dr.kind === 'fact') {
                <div class="drawer-field">
                  <div class="drawer-label">_id</div>
                  <div class="drawer-readonly-value" style="font-family:var(--font-mono,monospace); font-size:11px;">{{ dr.record._id }}</div>
                </div>
                <div class="drawer-field">
                  <div class="drawer-label">{{ 'common.seq' | transloco }}</div>
                  <div class="drawer-readonly-value">{{ dr.record.seq }}</div>
                </div>
                <app-record-type-definition [spaceId]="state.spaceId()" kind="fact" [type]="recordType(dr)" [fp]="dr.record.schemaFingerprint" (compare)="openCompare($event)" />
                @if (dr.record.author) {
                  <div class="drawer-field">
                    <div class="drawer-label">{{ 'common.authorInstanceId' | transloco }}</div>
                    <div class="drawer-readonly-value">{{ dr.record.author.instanceId }}</div>
                  </div>
                }
                <div class="drawer-field" style="margin-bottom:0;">
                  <div class="drawer-label">{{ 'common.createdAt' | transloco }}</div>
                  <div class="drawer-readonly-value"><app-instant [value]="dr.record.createdAt" variant="datetimeSeconds"/></div>
                </div>
              }
              @if (dr.kind === 'entity' || dr.kind === 'edge') {
                <div class="drawer-field">
                  <div class="drawer-label">_id</div>
                  <div class="drawer-readonly-value" style="font-family:var(--font-mono,monospace); font-size:11px;">{{ dr.record._id }}</div>
                </div>
                <div class="drawer-field">
                  <div class="drawer-label">{{ 'common.seq' | transloco }}</div>
                  <div class="drawer-readonly-value">{{ dr.record.seq }}</div>
                </div>
                <app-record-type-definition [spaceId]="state.spaceId()" [kind]="dr.kind" [type]="recordType(dr)" [fp]="dr.record.schemaFingerprint" (compare)="openCompare($event)" />
                <div class="drawer-field" style="margin-bottom:0;">
                  <div class="drawer-label">{{ 'common.createdAt' | transloco }}</div>
                  <div class="drawer-readonly-value"><app-instant [value]="dr.record.createdAt" variant="datetimeSeconds"/></div>
                </div>
              }
              @if (dr.kind === 'chrono') {
                <div class="drawer-field">
                  <div class="drawer-label">{{ 'common.spaceId' | transloco }}</div>
                  <div class="drawer-readonly-value">{{ dr.record.spaceId }}</div>
                </div>
                @if (dr.record.recurrence) {
                  <div class="drawer-field">
                    <div class="drawer-label">{{ 'common.recurrence' | transloco }}</div>
                    <div class="drawer-readonly-value" style="font-family:var(--font-mono,monospace); font-size:11px;">{{ dr.record.recurrence | json }}</div>
                  </div>
                }
                @if (dr.record.author; as author) {
                  <div class="drawer-field">
                    <div class="drawer-label">{{ 'common.author' | transloco }}</div>
                    <div class="drawer-readonly-value">{{ authorLabel(author) }} ({{ author.instanceId }})</div>
                  </div>
                }
                <div class="drawer-field">
                  <div class="drawer-label">{{ 'common.seq' | transloco }}</div>
                  <div class="drawer-readonly-value">{{ dr.record.seq }}</div>
                </div>
                <app-record-type-definition [spaceId]="state.spaceId()" kind="chrono" [type]="recordType(dr)" [fp]="dr.record.schemaFingerprint" (compare)="openCompare($event)" />
                <div class="drawer-field">
                  <div class="drawer-label">_id</div>
                  <div class="drawer-readonly-value" style="font-family:var(--font-mono,monospace); font-size:11px;">{{ dr.record._id }}</div>
                </div>
                <div class="drawer-field">
                  <div class="drawer-label">{{ 'common.createdAt' | transloco }}</div>
                  <div class="drawer-readonly-value"><app-instant [value]="dr.record.createdAt" variant="datetimeSeconds"/></div>
                </div>
                <div class="drawer-field" style="margin-bottom:0;">
                  <div class="drawer-label">{{ 'common.updatedAt' | transloco }}</div>
                  <div class="drawer-readonly-value"><app-instant [value]="dr.record.updatedAt" variant="datetimeSeconds"/></div>
                </div>
              }
            </fieldset></form>

          </div>
        </div>
        <!-- Compare: the record's type's history, opened on the record's definition (r4 §7.7). -->
        @if (compareRep(); as rep) {
          @if (recordType(dr); as type) {
            <app-schema-type-history [spaceId]="state.spaceId()" [kind]="dr.kind" [type]="type" [chosen]="rep"
              (closed)="compareRep.set(null)" (left)="compareRep.set(null); requestClose()" />
          }
        }
      }
  `,
})
export class RecordDrawerComponent {
  readonly state = inject(RecordDrawerState);
  readonly store = inject(BrainStore);
  readonly picker = inject(EntityRefPicker);
  private readonly transloco = inject(TranslocoService);
  private readonly language = inject(ActiveLanguage).language;
  /** THE flag: the record was opened through a personal view, which never writes (`injectIsView`). */
  readonly isView = injectIsView(() => this.state.spaceId());

  /** The last refused save, in words and rows; the properties editors mark the rows it names. */
  readonly refusal = refusalViewOf(this.transloco, this.state.drawerFailure, 'refusal.failed.save');
  readonly propertyErrors = propertyErrorsOf(this.refusal);
  /** The same, the sentence alone: what a language line or a unit shows under itself (Q-1004). */
  readonly propertyReasons = propertyReasonsOf(this.refusal);

  // The state is the page's (provided by the Brain or the Graph page), so the check goes away with this drawer, not with the session.
  private readonly draft = holdUnsavedEdits(() => this.state.isDirty());

  /** Escape, the X: close the drawer, asking first while the record's edit draft is dirty. */
  protected requestClose(): void {
    void this.draft.closeIfConfirmed(() => this.state.close());
  }

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  /** The field that held the last save back, with the sentence that says why; empty otherwise. */
  protected readonly held = signal<readonly { key: string; field: string }[]>([]);

  /**
   * Save, unless a number or a date is half typed. The browser gives such a field an empty value, the same as a field the person emptied, and
   * an emptied field is removed from the record. An emptied start holds the save back too: a chrono entry cannot be without one. So does a tag
   * taken off that the server would keep.
   */
  protected save(): void {
    const inputs = Array.from(this.host.nativeElement.querySelectorAll<HTMLInputElement>('.drawer input'));
    const halfTyped = inputs.find(input => input.validity.badInput);
    const input = halfTyped ?? (this.state.startIsEmptied() ? inputs.find(i => i.name === 'drwChronoStarts') : undefined);
    if (!input) {
      const tags = this.state.tagsThatStay();
      this.held.set(tags.length ? [{ key: 'brain.drawer.tagsStay', field: formatList(tags, this.language()) }] : []);
      if (tags.length) this.host.nativeElement.querySelector<HTMLInputElement>('.drawer app-tag-input input')?.focus();
      else this.state.save();
      return;
    }
    // A property is called by its key, which stands in its row; every other field has its label as its name.
    const field = input.closest('.prop-row')?.querySelector<HTMLInputElement>('.prop-key')?.value ?? input.getAttribute('aria-label') ?? '';
    this.held.set([{ key: halfTyped ? 'brain.drawer.fieldHalfTyped' : 'brain.drawer.fieldNeeded', field }]);
    input.focus();
  }

  /** The definition Compare opened the type's history on; null while the history is closed. */
  protected readonly compareRep = signal<string | null>(null);

  protected openCompare(rep: string): void { this.compareRep.set(rep); }

  /** The record's type name, read from the field its kind keeps it in (an edge's is its label). */
  protected recordType(dr: DrawerRecord): string | undefined { return typeNameOf(dr.kind, dr.record); }

  // ── Relations (Q-949) ───────────────────────────────────────────────────────────────────────────────────────────────

  private readonly http = inject(HttpClient);
  private readonly brainApi = inject(BrainApi);
  private readonly destroyRef = inject(DestroyRef);
  /** "Starts here" and "Ends here": one read each, through the one module that answers a record's relations. */
  protected readonly groups = [new RelationGroup(this.http, 'out', this.destroyRef), new RelationGroup(this.http, 'in', this.destroyRef)] as const;
  /** Both groups' counts together, once both answered; null while either is still read or failed. */
  protected readonly relationsTotal = computed(() => {
    const [out, into] = this.groups.map(g => g.total());
    return out == null || into == null ? null : out + into;
  });
  /** True until every group has answered or failed: the section says it is reading instead of drawing groups with nothing in them. */
  protected readonly reading = computed(() => this.groups.some(g => g.total() === null && !g.failed()));
  /**
   * What reading the record a row opens found (`<edge id>:end`, `<edge id>:edge`, or an edge's id with its end's key): `gone` when the
   * record was deleted since, `openFailed` when the read itself failed (refused, server error, network), which says nothing about the record.
   */
  private readonly notes = signal<ReadonlyMap<string, 'gone' | 'openFailed'>>(new Map());
  /** The read of the record a row opens: one slot, so a second click replaces the first. */
  private readonly opening = new LatestWins(this.destroyRef);

  private readonly toast = inject(ToastService);

  constructor() {
    // A save that failed after its record was left has no drawer to say so in. That holds for a page that was left too, so this outlives
    // the drawer (it ends with the state, which the page provides), and a drawer that goes away closes its record.
    this.destroyRef.onDestroy(() => this.state.close());
    this.state.failedElsewhere.subscribe(({ record, error }) => {
      this.toast.error(namedMessage(this.selfName(record), refusalText(this.transloco, error, 'refusal.failed.save')));
    });
    // A record opened (or another one opened from a row) reads its relations afresh; an edge has none of its own.
    effect(() => {
      const dr = this.state.drawerRecord();
      const spaceId = this.state.spaceId();
      untracked(() => {
        // A read for the record that was open must not answer into the one open now (or into a closed drawer).
        this.opening.cancel();
        this.notes.set(new Map());
        this.held.set([]);
        for (const g of this.groups) {
          if (dr && dr.kind !== 'edge') g.load(spaceId, dr.record._id, dr.kind); else g.clear();
        }
      });
    });
  }

  protected groupKey(g: RelationGroup): string {
    return g.direction === 'out' ? 'brain.drawer.relations.outgoing' : 'brain.drawer.relations.incoming';
  }

  /** How many rows "Show more" adds: a page, or what is left when that is less. */
  protected moreCount(g: RelationGroup): number {
    return Math.min(RELATIONS_PAGE_SIZE, g.notShown());
  }

  /** The words of a chip's spoken name: the relation in its own order, from its start to its end. */
  protected relationWords(r: Relation, dr: DrawerRecord, out: boolean): { label: string; from: string; to: string } {
    const self = this.selfName(dr);
    return { label: r.edge.label, from: out ? self : r.otherName, to: out ? r.otherName : self };
  }

  /** How the open record is called in a sentence: its name, title or fact. */
  private selfName(dr: DrawerRecord): string {
    switch (dr.kind) {
      case 'entity': return dr.record.name;
      case 'chrono': return dr.record.title;
      case 'fact': return dr.record.fact;
      case 'edge': return dr.record.label;
    }
  }

  /** An edge record's two ends, each with the words of its row and the kind of record it is. */
  protected edgeEnds(edge: Edge): { key: string; id: string; name: string; kind: RelationEndKind }[] {
    const row = edge as Edge & { fromKind?: string; toKind?: string };
    return [
      { key: 'brain.drawer.relations.from', id: edge.from, name: edge.fromName || edge.from, kind: relationEndKind(row.fromKind) },
      { key: 'brain.drawer.relations.to', id: edge.to, name: edge.toName || edge.to, kind: relationEndKind(row.toKind) },
    ];
  }

  /**
   * Open the record a row names, after one read of it (as Review's unconverted list does), so the drawer shows it as it is now. A
   * record deleted since says so on its row and the drawer stays where it is; unsaved edits are asked about first.
   */
  protected openEnd(kind: RelationEndKind | 'edge', id: string, goneKey: string): void {
    if (kind === 'file') return;
    void this.draft.closeIfConfirmed(() => {
      this.opening.run(this.brainApi.getRecord(this.state.spaceId(), kind, id), {
        next: record => this.state.open(kind as 'entity', record as Entity),
        error: err => this.notes.update(m => new Map(m).set(goneKey, recordIsGone(err) ? 'gone' : 'openFailed')),
      });
    });
  }

  /** What a read of a row's record found, for the first of `keys` that has a note. */
  protected noteOf(...keys: string[]): 'gone' | 'openFailed' | undefined {
    for (const k of keys) { const n = this.notes().get(k); if (n) return n; }
    return undefined;
  }

  /** The instance an author wrote from, by the label it carries (an author that predates labels has the id only). */
  authorLabel(author: { instanceId: string; instanceLabel?: string }): string {
    return author.instanceLabel ?? author.instanceId;
  }
}
