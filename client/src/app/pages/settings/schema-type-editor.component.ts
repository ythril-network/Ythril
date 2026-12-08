/**
 * The per-type schema editor — one component, two hosts.
 *
 * ## Why it exists
 *
 * This body lived inside `space-schema-tab.component.ts`, bound to `SpaceSettingsState` through
 * `state.typeState(kt, name)` on roughly thirty template expressions. That made it unreachable from
 * anywhere else, and the Brain Overview's data-model panel needs exactly this editor in place — sending an
 * operator to Space Settings to change one field, and then back, is the flow this whole feature exists to
 * remove.
 *
 * `SpaceSettingsState` is `@Injectable()` with no `providedIn`, so it is provided by the settings page and
 * the Brain page cannot inject it. Root-providing it would turn per-space editing state into a cross-page
 * singleton, which is worse than the problem. So this component takes a DRAFT and edits it.
 *
 * ## What it deliberately does NOT do
 *
 * **It does not save.** The two hosts persist differently and must keep doing so: Space Settings is STAGED
 * (edit several types, then Save) while the Overview panel is IMMEDIATE (edit one type, write it now). A
 * save in here would force one host to adopt the other's model. The panel's write goes through
 * `PATCH /api/spaces/:id` rather than `PUT /:id/schema`, because PATCH merges the one type it names while PUT
 * replaces the whole map and would drop every other type the panel did not have in view. Both open a
 * `meta_change` vote round on a networked space (202 `vote_pending`, or 200 where this instance's own yes
 * carries it); neither skips it.
 *
 * **It does not own the library actions.** Export, save-to-library, unlink and remove stay with the settings
 * tab's header. Those are about the schema LIBRARY and about deleting a type, not about editing one, and the
 * Overview panel has no business offering them — a dialog that could delete a type would be answerable for
 * something no caller asked it to do. `unlink` is emitted rather than performed, because the read-only
 * notice that offers it lives in this body while the action belongs to the host.
 *
 * **It does not read the space config.** The inherited retention window arrives as an input; the component
 * has no opinion about where a space keeps its defaults.
 *
 * ## What it DOES own
 *
 * Which property rows are expanded. That is view state, not schema — the settings tab kept one set spanning
 * every type it had open, and a dialog editing a single type has no use for that. It is also why
 * `addProp` in `type-schema-edits.ts` returns the key it added rather than a boolean: the caller expands the
 * row it just created.
 */
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { PhIconComponent } from '../../shared/ph-icon.component';
import { HscrollTopDirective } from '../../shared/hscroll-top.directive';
import type { KnowledgeType, PropertySchema } from '../../core/api.types';
import type { RuleRow, TypeSchemaState } from './space-settings-state.service';
import { RuleRowsComponent, type RuleRowRefusal } from '../../shared/rule-rows.component';
import { RULE_LIMITS } from '../../shared/rule-limits';
import { SchemaTypeNameComponent } from './schema-type-name.component';
import {
  addProp, removeProp, renameProp, addEnumVal, removeEnumVal, removedEnumVals, restoreEnumVal,
  toggleEndpoint, endpointsFor, isAnyEnd, endpointPairs, endNamesFor, isStaleEndName, UNTYPED_END, type EndpointSide,
} from './type-schema-edits';
import { SCHEMA_MD_STYLES } from './schema-styles';
import { CHIP_STYLES } from '../../shared/chip.styles';
import { PROP_TABLE_STYLES } from '../../shared/prop-table.styles';
import { mergeFnsFor, mergeFnAfterTypeChange } from '../../shared/merge-fns';
import { CompanionRulesService } from '../../core/companion-rules.service';
import { carriesAfterTypeChange, typeAllowedByMark } from './type-schema-edits';
import { SchemaCarriesFieldComponent, type LayerUnit } from './schema-carries-field.component';
import type { Observable } from 'rxjs';
import type { UnitStampNotice } from '../../core/conversion.types';
import { HelpToggleComponent } from '../../shared/help-toggle.component';
import { fieldIssueText, markId, marksDescribedBy, type DeclarationMark } from '../../core/declaration-refusal-words';
import { draftMarks, type DraftMap } from './type-declarations';
import { SchemaTypeDeclarationsComponent } from './schema-type-declarations.component';

export type { LayerUnit };

type PropEntry = TypeSchemaState['propertySchemas'][number];

/** A type's declared properties by key, as the companion rules read a type. */
const schemaMapOf = (state: TypeSchemaState): Record<string, PropertySchema> => Object.fromEntries(state.propertySchemas.map(e => [e.key, e.s]));

/** Numbers each editor, so the ids that tie its marks to their controls are its own. */
let editorSeq = 0;

/** A property whose definition a network layer supplies: the network that applies, and the networks holding another definition. */
export interface LayerMark {
  networkId: string;
  networkLabel: string;
  others: { networkId: string; networkLabel: string }[];
}

@Component({
  selector: 'app-schema-type-editor',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, TranslocoPipe, PhIconComponent, HscrollTopDirective, RuleRowsComponent, SchemaTypeNameComponent, SchemaCarriesFieldComponent,
    HelpToggleComponent, SchemaTypeDeclarationsComponent],
  // Neither of these is decoration, and BOTH came loose when this editor was extracted out of the schema tab.
  // Angular scopes styles, so a class this template renders and this array does not define gets browser
  // defaults — with no error, in a component that still works perfectly.
  //
  // CHIP_STYLES: `.chip-wrap`/`.chip`/`.chip-rm`/`.chip-field`, the oversized enum remove button
  // the canary operator reported.
  //
  // PROP_TABLE_STYLES: `.prop-table`/`.prop-row`/`.prop-caret`/`.pdet`/`.pdet-fields`/`.req-toggle`. Missing
  // for longer and reported by the owner on 2026-08-15 with a screenshot — the Required pill rendered as a
  // raw checkbox with its label wrapped under it, and the detail card lost both its column grid and its
  // padding, so every field ran edge to edge with its label against the dialog border.
  //
  // The key cell is the name control (`app-schema-type-name`), whose text sits in the child's template where this component's styles do not
  // reach: the host element carries the key's look (mono, small, primary colour) and the child's text inherits it.
  styles: [SCHEMA_MD_STYLES, CHIP_STYLES, PROP_TABLE_STYLES, '.prop-rename { display:inline-flex; align-items:center; min-width:0; font-family:var(--font-mono); font-size:12px; color:var(--text-primary); }',
    // A removed value must stay readable (the user reads which one they took out): no fill and a dashed outline set it apart from a live chip,
    // the strike says removed, and the text is --text-secondary (6.85:1 on the field's --bg-surface), never dimmed. Its put-back sign keeps the
    // live remove sign's colour (.chip-rm, --text-muted, 5.09:1).
    '.chip-gone { background:transparent; border:1px dashed var(--text-muted); color:var(--text-secondary); } .chip-gone s { color:var(--text-secondary); text-decoration-thickness:1px; }',
    // What a value carries (Q-1005): native radios styled as the mockup's segments; the mark's badge in the accent border.
    '.carries-clash { display:block; font-size:11px; color:var(--error); } .badge-mark { border:1px solid var(--accent); background:transparent; color:var(--text-primary); }'
      + ' .badge-unit { font-family:var(--font-mono); } @media (forced-colors: active) { .badge-mark { border-style:solid; } }'
      // At phone width the Constraints column is hidden, as designed, and the table keeps to its wrapper: fixed columns, the property's name
      // and Required pill wrapping under each other, so an open detail card (the carries group) never widens it past the wrapper.
      + ' @media (max-width: 520px) { .prop-table .col-constraints { display:none; } .prop-table { table-layout:fixed; } .prop-table th.col-prop { width:auto !important; }'
      + ' .prop-name { flex-wrap:wrap; } .pdet { min-width:0; } }',
    // Q-775: a control and its help button on one wrapping line; the opened help box and a field's issue take a line of their own under it.
    '.ctl-line { display:flex; flex-wrap:wrap; align-items:center; gap:4px 8px; margin-top:6px; } .ctl-line > .sch-msg { flex-basis:100%; margin:2px 0 0; }'
      + ' .ends-count { font-weight:normal; color:var(--text-secondary); margin-inline-start:6px; }'],
  template: `
@if (libRef(); as libRef) {
  <!-- Linked library schema — editable only after unlinking; shown read-only meanwhile. -->
  <div style="display:flex;align-items:center;gap:10px;padding:4px 0;color:var(--text-secondary);font-size:13px;">
    <ph-icon name="bookmarks" [size]="16" style="color:var(--accent);flex-shrink:0;"/>
    <span>{{ 'spaces.schema.libRef.linkedHint' | transloco: {name: libRefName() || libRef} }}</span>
    <button class="btn btn-secondary btn-sm" type="button" style="margin-left:auto;flex-shrink:0;"
      (click)="unlink.emit()" [attr.title]="'spaces.schema.libRef.unlinkTitle' | transloco">{{ 'spaces.schema.libRef.unlinkButton' | transloco }}</button>
  </div>
  <!-- Read-only view of the linked entry's properties, so you can see what the type enforces
       without unlinking first. -->
  @if (linkedProps(); as props) {
    @if (props.length) {
      <div class="sch-section-label" style="margin-top:12px;">{{ 'spaces.schema.propertySchemas' | transloco }}</div>
      <div class="tablewrap">
        <table>
          <thead>
            <tr>
              <th style="width:150px;">{{ 'spaces.schema.propTable.property' | transloco }}</th>
              <th style="width:80px;">{{ 'spaces.schema.propTable.type' | transloco }}</th>
              <th>{{ 'spaces.schema.propTable.constraints' | transloco }}</th>
            </tr>
          </thead>
          <tbody>
            @for (p of props; track p.key) {
              <tr>
                <td style="font-family:var(--font-mono);font-size:12.5px;">{{ p.key }}</td>
                <td>{{ p.s.type || '—' }}</td>
                <td style="color:var(--text-secondary);font-size:12.5px;">{{ propConstraintSummary(p.s) }}</td>
              </tr>
            }
          </tbody>
        </table>
      </div>
    } @else {
      <div class="sch-hint" style="margin-top:8px;">{{ 'spaces.schema.libRef.noProps' | transloco }}</div>
    }
  }
  <!-- The linked entry's rules, read-only like its properties: they are enforced on this type, and unlinking is how they become editable. -->
  @if (linkedRules().length) {
    <div class="sch-section-label" style="margin-top:12px;">{{ 'rules.title' | transloco }}
      <span class="sch-hint">{{ 'rules.linkedHint' | transloco }}</span></div>
    <div data-testid="rules-section">
      <app-rule-rows [rules]="linkedRules()" [readOnly]="true" idPrefix="linked-rules" />
    </div>
  }
} @else {
  <!-- WHAT THIS TYPE IS FOR, in the operator's own words. F-24, and it is deliberately prose: the
       reader is a model, and everything a model needs from a semantic layer is satisfied by a
       sentence. What is NOT satisfied is anything the engine must act on, which is why this is not
       an ontology and does not pretend to be one.
       First in the pane because it is what somebody opening an unfamiliar type wants to read. -->
  <div class="field" style="margin:0 0 12px;">
    <label>{{ 'spaces.schema.typeDescription' | transloco }} <span class="sch-hint">{{ 'spaces.schema.typeDescriptionHint' | transloco }}</span></label>
    <textarea rows="2" [(ngModel)]="d().description" [placeholder]="'spaces.schema.typeDescriptionPlaceholder' | transloco"></textarea>
  </div>
  <!-- Naming pattern (entity only) -->
  @if (knowledgeType() === 'entity') {
    <div class="field" style="margin:0 0 12px;">
      <label>{{ 'spaces.schema.namingPattern' | transloco }} <span class="sch-hint">{{ 'spaces.schema.namingPatternHint' | transloco }}</span></label>
      <input type="text" [(ngModel)]="d().namingPattern" [placeholder]="'spaces.schema.namingPatternPlaceholder' | transloco" style="max-width:320px;" />
    </div>
  }
  <!-- Retention — the SCHEMA tier of record > schema > space, and the control the Danger Zone, the
       integration guide and the API have all been pointing at. It belongs here, beside the type's
       other rules, rather than in a second parallel map an operator has to know exists.

       The hint names what an empty field inherits, with the space default's actual number in it: the
       operator who asked for this said the old arrangement was a convention they had to know, and
       "inherit" without saying inherit-WHAT is the same failure one level down.

       NOTE: no backticks anywhere in this comment — one kills the whole template string and the
       error then points at @Component. -->
  <div class="sch-section-label">{{ 'spaces.schema.retention.label' | transloco }}
    <!-- The inherited number is THIS collection's bucket, not one space-wide figure: the space tier is
         five windows, and naming the wrong one would be worse than naming none. -->
    <span class="sch-hint">
      @if (spaceWindowDays(); as days) {
        {{ 'spaces.schema.retention.hintSpace' | transloco: { days } }}
      } @else {
        {{ 'spaces.schema.retention.hintNoSpace' | transloco }}
      }
    </span>
  </div>
  <div class="ret-row">
    <div class="field" style="margin:0;">
      <label>{{ 'spaces.schema.retention.days' | transloco }}</label>
      <input type="number" min="1" step="1" [(ngModel)]="d().retentionDays"
        [placeholder]="'spaces.schema.retention.inherit' | transloco" />
    </div>
    <!-- chrono only, because that is the only collection whose sweep implements it. Offering it on
         the others would store a number that never fires. -->
    @if (knowledgeType() === 'chrono') {
      <div class="field" style="margin:0;">
        <label>{{ 'spaces.schema.retention.contentDays' | transloco }}</label>
        <input type="number" min="1" step="1" [(ngModel)]="d().retentionContentDays"
          [placeholder]="'spaces.schema.retention.never' | transloco" />
        <div class="sch-hint" style="margin-top:3px;">{{ 'spaces.schema.retention.contentDaysHint' | transloco }}</div>
      </div>
    }
  </div>
  <!-- The server CLAMPS a content window that is not strictly inside the delete window (it would
       never fire), so without this the field would accept a number and silently do nothing. -->
  @if (contentWindowNeverFires(); as total) {
    <div class="sch-msg err">{{ 'spaces.schema.retention.contentTooLate' | transloco: { total } }}</div>
  }
  <!-- chrono only, and three states for the same reason the suppression control below has three: "inherit"
       is the space setting, and the other two are deliberate overrides in each direction. A type that says
       nothing must reach the space tier, which a two-state control could not express. -->
  @if (knowledgeType() === 'chrono') {
    <div class="field">
      <label>{{ 'spaces.schema.whenDuePasses.label' | transloco }}</label>
      <select [ngModel]="whenDueValue()" (ngModelChange)="setWhenDue($event)" style="max-width:320px;">
        <option value="inherit">{{ 'spaces.schema.whenDuePasses.inherit' | transloco }}</option>
        <option value="overdue">{{ 'spaces.schema.whenDuePasses.overdue' | transloco }}</option>
        <option value="nothing">{{ 'spaces.schema.whenDuePasses.nothing' | transloco }}</option>
      </select>
      <div class="sch-hint" style="margin-top:3px;">{{ 'spaces.schema.whenDuePasses.hint' | transloco }}</div>
    </div>
  }
  <!-- Three states, not a checkbox. "Inherit" is the space setting and is the DEFAULT; the other two are
       deliberate overrides in each direction. A two-state control could not express "embed this type even
       though the space suppresses", and it would write a value on every save for types nobody touched. -->
  <div class="field">
    <label [attr.for]="suppressId">{{ 'spaces.schema.suppressEmbeddings.label' | transloco }}</label>
    <select [id]="suppressId" [attr.aria-describedby]="d().suppressEmbeddings === true ? suppressId + '-notice' : null" [ngModel]="suppressValue()" (ngModelChange)="setSuppress($event)" style="max-width:320px;">
      <option value="inherit">{{ 'spaces.schema.suppressEmbeddings.inherit' | transloco }}</option>
      <option value="on">{{ 'spaces.schema.suppressEmbeddings.on' | transloco }}</option>
      <option value="off">{{ 'spaces.schema.suppressEmbeddings.off' | transloco }}</option>
    </select>
    <div class="sch-hint" style="margin-top:3px;">{{ 'spaces.schema.suppressEmbeddings.hint' | transloco }}</div>
    @if (d().suppressEmbeddings === true) {
      <div class="sch-msg warn" role="status" [id]="suppressId + '-notice'">
        @if (!savedSuppress()) {
          <strong>{{ 'spaces.schema.suppressEmbeddings.removes' | transloco }}</strong>
          {{ 'spaces.schema.suppressEmbeddings.wayBack' | transloco: { button: ('spaces.dangerZone.embeddingsBackfill' | transloco), tab: ('spaces.popup.tab.dangerZone' | transloco), section: ('spaces.dangerZone.embeddingsTitle' | transloco) } }}
        }
        {{ 'spaces.schema.suppressEmbeddings.noBackfill' | transloco }}</div>
    }
  </div>
  <!-- An edge label's permitted ENDS and its cardinality.
       Two fields both API doors have accepted since S-1, both reported by the space validator, and both
       carried safely through a save — with no control to set either one until now. Filed as G-12 and named
       by that change's two NO_CONTROL entries, so the exemption could not become permanent by neglect.

       Edge only: the API refuses both on the other three collections.

       The pair preview is not decoration. Two lists mean the CROSS PRODUCT and not pairing by position
       (owner ruling, 2026-08-31), and two lists side by side imply pairs to almost everybody. Two names on
       the left and three on the right is SIX permitted edges, and a control that leaves the reader to work
       that out from the layout says something the API does not do.

       NOTE: no backticks in this comment — one ends the template string and the error points at
       @Component instead of at the line. -->
  @if (knowledgeType() === 'edge') {
   <!-- Q-775, the owner's green-lit variant 1: each "at most one" check stands under the list it counts, and every explainer sits behind
        its own help button, never as hint text under a control. -->
   <div data-testid="edge-pane">
    <div class="ctl-line"><span class="sch-section-label">{{ 'spaces.schema.ends.label' | transloco }}</span>
      <app-help-toggle label="spaces.schema.ends.helpAria"><p>{{ 'spaces.schema.ends.hint' | transloco }}</p></app-help-toggle>
    </div>
    @if (!entityTypeNames().length) {
      <div class="sch-msg info" style="margin-bottom:6px;">{{ 'spaces.schema.ends.noEntityTypes' | transloco }}</div>
    }
    <div class="ends-row">
      @for (side of SIDES; track side) {
        <div class="field" style="margin:0;">
          <label>{{ (side === 'from' ? 'spaces.schema.ends.from' : 'spaces.schema.ends.to') | transloco }}
            <span class="ends-count">{{ isAnyEnd(side) ? ('spaces.schema.ends.anyType' | transloco) : ('spaces.schema.ends.restricted' | transloco: { count: picked(side).length }) }}</span></label>
          <div class="ends-list">
            @for (name of endNames(); track name) {
              <label class="ends-opt">
                <input type="checkbox" [checked]="isPicked(side, name)" (change)="onToggleEnd(side, name)" />
                @if (name === UNTYPED_END) {
                  <span class="any">{{ 'spaces.schema.ends.untyped' | transloco }}</span>
                } @else if (isStaleEnd(name)) {
                  <!-- Declared on this edge and no longer a type the space has. Ticked, enforced, and
                       until B-16 there was no checkbox for it at all — so it could not be removed. -->
                  <span class="nm">{{ name }}</span>
                  <span class="sch-hint">{{ 'spaces.schema.ends.deletedType' | transloco }}</span>
                } @else {
                  <span class="nm">{{ name }}</span>
                }
              </label>
            }
          </div>
          @if (side === 'from') {
            <div class="ctl-line" data-field="functional">
              <label class="ends-opt"><input type="checkbox" data-testid="end-check-from" [checked]="d().functional === true" (change)="onToggleFunctional()"
                [attr.aria-invalid]="marksAt('functional').length ? true : null" [attr.aria-describedby]="describedBy('functional')" />
                <span>{{ 'spaces.schema.ends.functional' | transloco }}</span></label>
              <app-help-toggle label="spaces.schema.ends.functionalAria"><p>{{ 'spaces.schema.ends.functionalHint' | transloco }}</p></app-help-toggle>
              @for (m of marksAt('functional'); track m.reason) { <div class="sch-msg err" [id]="msgId('functional', $index)" [attr.data-reason]="m.reason">{{ issueText(m) }}</div> }
            </div>
          } @else {
            <div class="ctl-line" data-field="inverseFunctional">
              <label class="ends-opt"><input type="checkbox" data-testid="end-check-to" [checked]="d().inverseFunctional === true" (change)="onToggleInverseFunctional()"
                [attr.aria-invalid]="marksAt('inverseFunctional').length ? true : null" [attr.aria-describedby]="describedBy('inverseFunctional')" />
                <span>{{ 'spaces.schema.ends.inverseFunctional' | transloco }}</span></label>
              <app-help-toggle label="spaces.schema.ends.inverseFunctionalAria"><p>{{ 'spaces.schema.ends.inverseFunctionalHint' | transloco }}</p></app-help-toggle>
              @for (m of marksAt('inverseFunctional'); track m.reason) { <div class="sch-msg err" [id]="msgId('inverseFunctional', $index)" [attr.data-reason]="m.reason">{{ issueText(m) }}</div> }
            </div>
          }
        </div>
      }
    </div>
    @if (pairs().length) {
      <div class="sch-msg info">
        {{ 'spaces.schema.ends.pairs' | transloco: { count: pairs().length } }}
        <div class="ends-pairs">
          @for (p of shownPairs(); track p) { <span class="badge badge-gray">{{ p }}</span> }
          @if (pairs().length > shownPairs().length) {
            <span class="sch-hint">{{ 'spaces.schema.ends.morePairs' | transloco: { count: pairs().length - shownPairs().length } }}</span>
          }
        </div>
      </div>
    }
    @if (closureLoading()) { <div class="sch-msg info" data-testid="closure-loading">{{ 'spaces.schema.closureLoading' | transloco }}</div> }
    <app-schema-type-declarations [knowledgeType]="knowledgeType()" [draft]="d()" [typeName]="typeName()" [typeMap]="draftMap()" [rdfOn]="rdfOn()"
      [marks]="marks()" (changed)="declEdited()" />
   </div>
  } @else if (rdfOn()) {
    <!-- The type hierarchy and what it brings in (layout A). With RDF off the pane starts at the property schemas: nothing here. -->
    @if (closureLoading()) { <div class="sch-msg info" data-testid="closure-loading">{{ 'spaces.schema.closureLoading' | transloco }}</div> }
    <app-schema-type-declarations [knowledgeType]="knowledgeType()" [draft]="d()" [typeName]="typeName()" [typeMap]="draftMap()" [rdfOn]="rdfOn()"
      [marks]="marks()" (changed)="declEdited()" />
  }
  <!-- Per-type tag suggestions were retired here. The editor reached nothing: not the Brain
       record forms (they suggest from tags already in use) and not the schema guidance sent to
       MCP clients. Offering a control that does nothing is the dishonesty the Models rebuild
       spent four PRs removing, and it is the same reasoning that retired the space-wide list
       in #365. Stored values are preserved — see the note on TypeSchema.tagSuggestions. -->
  <!-- Property schemas -->
  <!-- Every other section in this pane explains itself; this one did not, and it is the one
       doing the most work. The hint also points at the control that decides enforcement,
       which is a whole panel away at the top of the tab. -->
  <div class="sch-section-label">{{ 'spaces.schema.propertySchemas' | transloco }}
    <span class="sch-hint">{{ 'spaces.schema.propertySchemasHint' | transloco }}</span></div>
  <div class="table-wrapper" hscrollTop style="margin-bottom:0;">
    <table class="prop-table" style="margin-bottom:0;">
      <thead>
        <tr>
          <th style="width:30px;"></th>
          <th class="col-prop" style="width:150px;">{{ 'spaces.schema.propTable.property' | transloco }}</th>
          <th style="width:80px;">{{ 'spaces.schema.propTable.type' | transloco }}</th>
          <th class="col-constraints">{{ 'spaces.schema.propTable.constraints' | transloco }}</th>
          <th style="width:40px;"></th>
        </tr>
      </thead>
      <tbody>
        @for (p of d().propertySchemas; track p.key) {
          <tr class="prop-row" [class.prow-open]="isOpen(p.key)"
            (click)="toggleOpen(p.key)">
            <td>
              <!-- The row's click toggles it for the mouse; the BUTTON is how a keyboard reaches it. -->
              <button type="button" class="prop-caret prop-toggle" [attr.aria-expanded]="isOpen(p.key)"
                [attr.aria-label]="'spaces.schema.propDetail.toggle' | transloco: { key: p.key }"
                (click)="$event.stopPropagation(); toggleOpen(p.key)"><ph-icon [name]="isOpen(p.key) ? 'caret-up' : 'caret-down'" [size]="13"/></button>
            </td>
            <td>
              <div class="prop-name">
                <!-- The key, its pencil and, after a rename that is not saved yet, "was <old name>": one control, the one the type name uses. -->
                <app-schema-type-name class="prop-rename" nameClass="prop-name-key" [name]="p.key" [rename]="renamerFor(p.key)" [was]="p._was ?? null"
                  labelKey="spaces.schema.renamePropAria" [labelParams]="{ key: p.key }" titleKey="spaces.schema.renameProp"
                  errorKeyPrefix="spaces.schema.renamePropError." />
                @if (clashOf(p.key); as marked) {
                  <span class="carries-clash">{{ 'spaces.schema.carries.clash' | transloco: { declared: p.key, marked } }}</span>
                }
                @if (layerMarks()[p.key]; as mark) {
                  <!-- A network layer supplies this property's definition (a clash it wins): said by name, and the other networks can be
                       offered it as a proposal - a vote there, never a direct write. Siblings of each other, not nested in the row's
                       disclosure, so a keyboard reaches them. -->
                  <span class="layer-mark" data-testid="layer-marker" [attr.title]="'spaces.schema.layerMarker.title' | transloco: { network: mark.networkLabel }">
                    <ph-icon name="link" [size]="11"/> {{ mark.networkLabel }}</span>
                  @for (other of mark.others; track other.networkId) {
                    <button type="button" class="btn btn-ghost btn-sm layer-propose" data-testid="propose-to-network"
                      [attr.title]="'spaces.schema.layerMarker.proposeTitle' | transloco: { network: other.networkLabel }"
                      [attr.aria-label]="'spaces.schema.layerMarker.proposeTitle' | transloco: { network: other.networkLabel }"
                      (click)="$event.stopPropagation(); proposeTo.emit({ key: p.key, networkId: other.networkId })">{{ 'spaces.schema.layerMarker.propose' | transloco }}</button>
                  }
                }
                <label class="req-toggle" [class.is-req]="p.s.required" (click)="$event.stopPropagation()">
                  <input type="checkbox" [checked]="p.s.required" (change)="p.s.required = !p.s.required" />
                  {{ 'spaces.schema.propDetail.required' | transloco }}
                </label>
              </div>
            </td>
            <td><span class="badge badge-gray">{{ p.s.type ?? 'any' }}</span></td>
            <td class="col-constraints" style="font-size:11px;color:var(--text-muted);">
              @if (p.s.carries?.kind === 'languages') {
                <span class="badge badge-mark" style="margin-inline-end:3px">{{ 'spaces.schema.summary.languages' | transloco }}</span>
              } @else if (unitOf(p)) {
                <span class="badge badge-mark badge-unit" style="margin-inline-end:3px"
                  [attr.title]="'spaces.schema.summary.unitTitle' | transloco: { unit: unitOf(p) }"
                  [attr.aria-label]="'spaces.schema.summary.unitTitle' | transloco: { unit: unitOf(p) }">{{ unitOf(p) }}</span>
              }
              @if (p.s.enum?.length) { <span class="badge badge-gray" style="margin-inline-end:3px">{{ 'spaces.schema.summary.enum' | transloco: { count: p.s.enum!.length } }}</span> }
              @if (p.s.minimum!==undefined) { <span style="margin-inline-end:4px;">{{ 'spaces.schema.summary.min' | transloco: { value: p.s.minimum } }}</span> }
              @if (p.s.maximum!==undefined) { <span style="margin-inline-end:4px;">{{ 'spaces.schema.summary.max' | transloco: { value: p.s.maximum } }}</span> }
              @if (p.s.pattern) { <span style="margin-inline-end:4px;">{{ 'spaces.schema.summary.pattern' | transloco }}</span> }
              @if (p.s.default!==undefined) { <span style="margin-inline-end:4px;">{{ 'spaces.schema.summary.default' | transloco: { value: p.s.default } }}</span> }
              @if (p.s.mergeFn) { <span class="badge badge-blue">{{ p.s.mergeFn }}</span> }
            </td>
            <td (click)="$event.stopPropagation()">
              <button class="icon-btn danger" type="button" (click)="onRemoveProp(p.key)" [attr.title]="'common.remove' | transloco" [attr.aria-label]="'propertiesEditor.removeFor' | transloco: { key: p.key }"><ph-icon name="x" [size]="14"/></button>
            </td>
          </tr>
          @if (isOpen(p.key)) {
            <tr class="prop-expand-row" (click)="$event.stopPropagation()">
              <td colspan="5" style="padding:0;">
                <div class="pdet">
                  <!-- The card has an accent bar down its left edge and no padding of its own: the full-width fields sit in the padded wrapper the card's
                       other full-width block uses, so no line starts against the bar (drive, D4). -->
                  <div class="pdet-full" style="padding-top:14px; padding-bottom:0;">
                  <!-- WHAT THE PROPERTY MEANS (F-24). The type says a value is a number; this says it
                       is the retry BUDGET rather than the retry count. Full width above the grid
                       because it is a sentence, not a field. -->
                  <div class="field" style="margin:0 0 8px;">
                    <label>{{ 'spaces.schema.propDetail.description' | transloco }}</label>
                    <input type="text" [(ngModel)]="p.s.description"
                      [placeholder]="'spaces.schema.propDetail.descriptionPlaceholder' | transloco" />
                  </div>
                  <!-- WHAT A VALUE CARRIES (Q-1005): the first field of the card. -->
                  <app-schema-carries-field [entry]="p" [typeName]="typeName()" [countHolding]="countHolding()" [layerUnit]="layerUnitOf(p.key)"
                    [stamp]="stampOf(p.key)" />
                  </div>
                  <div class="pdet-fields">
                    <div class="field" style="margin:0;">
                      <label>{{ 'spaces.schema.propDetail.type' | transloco }}</label>
                      <select [(ngModel)]="p.s.type" (ngModelChange)="onTypeChange(p)">
                        <option [ngValue]="undefined" [disabled]="!typeAllowed(p, undefined)">{{ 'spaces.schema.summary.any' | transloco }}</option>
                        <option value="string" [disabled]="!typeAllowed(p, 'string')">string</option>
                        <option value="number" [disabled]="!typeAllowed(p, 'number')">number</option>
                        <option value="boolean" [disabled]="!typeAllowed(p, 'boolean')">boolean</option>
                        <option value="date" [disabled]="!typeAllowed(p, 'date')">date</option>
                      </select>
                    </div>
                    <div class="field" style="margin:0;">
                      <label>{{ 'spaces.schema.propDetail.default' | transloco }}</label>
                      <input type="text" [(ngModel)]="p.s.default" placeholder="—" />
                    </div>
                    <!-- Only the functions the API accepts for this type. Offering all seven is what let a
                         date + min be chosen and then refused at save with a wall of zod JSON. -->
                    <div class="field" style="margin:0;">
                      <label>{{ 'spaces.schema.propDetail.mergeFn' | transloco }}</label>
                      <select [(ngModel)]="p.s.mergeFn" [disabled]="!mergeFnsFor(p.s.type).length">
                        <option [ngValue]="undefined">—</option>
                        @for (fn of mergeFnsFor(p.s.type); track fn) { <option [value]="fn">{{ fn }}</option> }
                      </select>
                      @if (!mergeFnsFor(p.s.type).length) {
                        <span class="sch-hint">{{ 'spaces.schema.propDetail.mergeFnUnavailable' | transloco }}</span>
                      }
                    </div>
                    @if (p.s.type==='string'||p.s.type===undefined) {
                      <div class="field" style="margin:0;">
                        <label>{{ 'spaces.schema.propDetail.pattern' | transloco }} <span class="sch-hint">{{ 'spaces.schema.propDetail.patternHint' | transloco }}</span></label>
                        <input type="text" [(ngModel)]="p.s.pattern" placeholder="^[A-Z].*" />
                      </div>
                    }
                    @if (p.s.type==='number'||p.s.type===undefined) {
                      <div class="field" style="margin:0;">
                        <label>{{ 'spaces.schema.propDetail.min' | transloco }}</label>
                        <input type="number" [(ngModel)]="p.s.minimum" placeholder="—" />
                      </div>
                      <div class="field" style="margin:0;">
                        <label>{{ 'spaces.schema.propDetail.max' | transloco }}</label>
                        <input type="number" [(ngModel)]="p.s.maximum" placeholder="—" />
                      </div>
                    }
                  </div>
                  @if (p.s.type !== 'boolean') {
                    <div class="pdet-full">
                      <div class="field" style="margin:0;">
                        <label>{{ 'spaces.schema.propDetail.enumValues' | transloco }} <span class="sch-hint">{{ 'spaces.schema.propDetail.enumHint' | transloco }}</span></label>
                        <div class="chip-wrap">
                          @for (ev of (p.s.enum??[]); track ev) {
                            <span class="chip">{{ ev }}<button type="button" class="chip-rm" (click)="onRemoveEnum(p.key,ev)" [attr.aria-label]="'spaces.schema.propDetail.removeEnumValue' | transloco: { value: ev }"><ph-icon name="x" [size]="12"/></button></span>
                          }
                          @for (gone of removedEnum(p); track gone) {
                            <span class="chip chip-gone"><s>{{ gone }}</s><span class="sr-only">{{ 'spaces.schema.propDetail.enumValueRemoved' | transloco }}</span><button type="button" class="chip-rm" (click)="onRestoreEnum(p.key, gone)" [attr.aria-label]="'spaces.schema.propDetail.restoreEnumValue' | transloco: { value: gone }"><ph-icon name="plus" [size]="12"/></button></span>
                          }
                          <input type="text" class="chip-field" [(ngModel)]="p._enumInput"
                            [placeholder]="'spaces.schema.propDetail.enumPlaceholder' | transloco" (keydown)="onEnumKey($event,p.key)" />
                        </div>
                      </div>
                    </div>
                  }
                </div>
              </td>
            </tr>
          }
        } @empty {
          <tr>
            <td colspan="5" style="padding:24px 0;text-align:center;color:var(--text-muted);font-size:13px;font-style:italic;">
              {{ 'spaces.schema.noProps' | transloco }}
            </td>
          </tr>
        }
      </tbody>
    </table>
  </div>
  <!-- add property — the same inline [input][+] affordance as the add-type row, so the two
       "add something" controls on this tab read and behave identically. -->
  <div class="sch-add-row sch-add-prop">
    <input type="text" [(ngModel)]="d()._newPropInput" [placeholder]="'spaces.schema.newPropNamePlaceholder' | transloco"
      [attr.aria-label]="'spaces.schema.addPropertyButton' | transloco"
      (keydown.enter)="$event.preventDefault();onAddProp()" />
    <button class="sch-add-btn" type="button"
      (click)="onAddProp()" [disabled]="!d()._newPropInput.trim()"
      [attr.title]="'spaces.schema.addPropertyButton' | transloco" [attr.aria-label]="'spaces.schema.addPropertyButton' | transloco">
      <ph-icon name="plus-circle" [size]="18"/>
    </button>
  </div>
  <!-- RULES (F-46): an expression over the record that a write must satisfy, after the property table because a property declares
       what may be stored and a rule says how values must relate. -->
  <div class="sch-section-label">{{ 'rules.title' | transloco }}
    <span class="sch-hint">{{ 'rules.hint' | transloco }}</span></div>
  <div data-testid="rules-section">
    <app-rule-rows [rules]="d().rules" [max]="limits.perType" [refusal]="ruleRefusal()" idPrefix="type-rules" />
    <details class="rules-help">
      <summary>{{ 'rules.help.title' | transloco }}</summary>
      <p>{{ 'rules.help.fields' | transloco }}</p>
      <p>{{ 'rules.help.absent' | transloco }}</p>
      <pre class="rules-example">{{ 'rules.help.example' | transloco }}</pre>
    </details>
  </div>
  @if (applicableRules().length) {
    <!-- The space-wide rules that also apply to this kind of record: read-only here, edited under the validation bar. -->
    <div class="sch-section-label">{{ 'rules.applicable.title' | transloco }}
      <span class="sch-hint">{{ 'rules.applicable.hint' | transloco }}</span></div>
    <ul class="applicable-rules" data-testid="applicable-rules">
      @for (r of applicableRules(); track r.name) {
        <li><span class="rule-name">{{ r.name }}</span> <span class="sch-hint">{{ r.message }}</span></li>
      }
    </ul>
  }
}
  `,
})
export class SchemaTypeEditorComponent {
  private readonly transloco = inject(TranslocoService);

  /** Which collection the type belongs to. Only `chrono` offers a content-retention window. */
  readonly knowledgeType = input.required<KnowledgeType>();
  /** The draft being edited, IN PLACE. The host owns it and decides when it is persisted. */
  readonly draft = input.required<TypeSchemaState>();
  /** The type's suppression as last SAVED: while it is on in the draft and already saved on, Save removes nothing more, so the notice leaves the removal out. */
  readonly savedSuppress = input<boolean>(false);
  /** The library entry this type is linked to, if any — a linked type is read-only until unlinked. */
  readonly libRef = input<string | null>(null);
  /** The name a person reads for that entry (a built-in's readable name, Q-950); the hint falls back to the stored name, which is what `libRef` is. */
  readonly libRefName = input<string | null>(null);
  /** A linked entry's properties, resolved by the host, for the read-only view. */
  readonly linkedProps = input<{ key: string; s: PropertySchema }[]>([]);
  /** A linked entry's rules, resolved by the host, for the read-only view (they are enforced on this type until it is unlinked). */
  readonly linkedRules = input<RuleRow[]>([]);
  /** The space-wide rules that apply to this kind of record, shown read-only: they are edited in the space rules section. */
  readonly applicableRules = input<{ name: string; message: string }[]>([]);
  /** The rule a refused save named, when it is one of THIS type's: its row opens, says why and takes focus. */
  readonly ruleRefusal = input<RuleRowRefusal | null>(null);
  /** The properties a network layer supplies, by key: which network applies, and the others a proposal can go to. */
  readonly layerMarks = input<Record<string, LayerMark>>({});
  /** The type's name, for the sentences about its records. */
  readonly typeName = input<string>('');
  /**
   * Counts the records a changed usual unit of a stored quantity keeps as they are (Q-1005, Q9): the host's function over this type, so the editor
   * stays a view of one draft (the way `renamerFor` is). None given: no count is shown.
   */
  readonly countHolding = input<((property: string) => Observable<number | null>) | null>(null);
  /** The properties whose usual unit a network layer fixes, by key: under one the own unit is not the effective one, so a change stamps nothing. */
  readonly layerUnits = input<Record<string, LayerUnit>>({});
  /** The unit stamps the last accepted save answered that left records out of the new bounds. */
  readonly unitStamps = input<UnitStampNotice[]>([]);
  /** The operator asked to propose a property's applying definition to another network. */
  readonly proposeTo = output<{ key: string; networkId: string }>();
  protected readonly limits = RULE_LIMITS;
  /** The retention window this collection inherits from the space, or null. Shown as the fallback hint. */
  readonly spaceWindowDays = input<number | null>(null);
  /**
   * The entity type names this space declares — the vocabulary for an edge label's permitted ends.
   *
   * An input rather than something read from a service, because this component has two hosts and neither
   * one's state service is injectable from the other. A host that forgets it gets an ends picker offering
   * UNTYPED and nothing else, which is why the gate checks the binding rather than only the serialiser.
   */
  readonly entityTypeNames = input<string[]>([]);

  /** Asked for, not done: the notice lives here, the action belongs to the host. */
  readonly unlink = output<void>();
  /**
   * A property of this type was renamed (the stored schema is untouched until Save): its old key and its new one. The draft already
   * carries the rename and the name it was stored under, so a host needs this only to follow it, not to record it.
   */
  readonly propRenamed = output<{ from: string; to: string }>();

  /** Short alias so the template reads as `d().field` rather than repeating `draft()`. */
  readonly d = this.draft;

  // ── An edge label's ends and cardinality (G-12) ───────────────────────────────────────────────────────
  /** Both ends, in the order they read. A template constant so the two columns cannot drift apart. */
  readonly SIDES: EndpointSide[] = ['from', 'to'];
  readonly UNTYPED_END = UNTYPED_END;

  /**
   * The pickable names: the space's entity types, sorted, with UNTYPED last.
   *
   * Last rather than first deliberately. It is a real choice — "an entity carrying no type at all" — but it
   * is the unusual one, and at the top of the list it reads as a header or as the default.
   */
  readonly endNames = computed<string[]>(() => {
    /*
     * THE UNION OF THE VOCABULARY AND WHAT IS ALREADY PICKED — see `endNamesFor`, which holds the rule
     * and the reason. `B-16`, owner-reported: a name stored on the edge but no longer declared by the
     * space had no checkbox, so the declaration could not be removed.
     *
     * `endsTick()` because the draft is mutated in place, so unticking a stale name drops it from the
     * list for good. That is the intent rather than a wrinkle: it is not a type this space declares,
     * so it was never available to add in the first place.
     */
    this.endsTick();
    return endNamesFor(this.entityTypeNames(), this.draft());
  });

  /** True for a picked end the space no longer declares. Shown as such — see `isStaleEndName`. */
  isStaleEnd(name: string): boolean { return isStaleEndName(this.entityTypeNames(), name); }

  picked(side: EndpointSide): string[] { return endpointsFor(this.draft(), side); }
  isPicked(side: EndpointSide, name: string): boolean { return this.picked(side).includes(name); }
  isAnyEnd(side: EndpointSide): boolean { return isAnyEnd(this.draft(), side); }

  onToggleEnd(side: EndpointSide, name: string): void {
    toggleEndpoint(this.draft(), side, name);
    this.declEdited();
  }

  /**
   * Unticking says NOT functional rather than declining to say.
   *
   * Unlike `suppressEmbeddings` this field has no inherit tier — the API takes a boolean or nothing — so
   * there is no third state to round-trip and `false` is a statement an operator can make.
   */
  onToggleFunctional(): void {
    const d = this.draft();
    d.functional = d.functional === true ? false : true;
    this.declEdited();
  }
  /** The target end's check (Q-773, Q-775): one edge into each target record; unticking states `false`, as for functional. */
  onToggleInverseFunctional(): void {
    const d = this.draft();
    d.inverseFunctional = d.inverseFunctional !== true;
    this.declEdited();
  }
  /**
   * An edit of the type's ends or declarations: judged again, and the last refusal's marks go from this type, as they are about the draft
   * the server saw, not this one (final review F4). A later refusal is a new list and shows again.
   */
  declEdited(): void {
    this.refusalEdited.set(this.declarationRefusal());
    this.endsTick.update(n => n + 1);
  }
  /** The refusal list this type was edited after: its marks are no longer shown here. */
  private readonly refusalEdited = signal<readonly DeclarationMark[] | null>(null);
  /** The declaration tables are being loaded for a pane that shows declarations (lens L4.1): said, until they arrive or fail. */
  protected readonly closureLoading = computed(() => !this.companions.rules() && !this.companions.rulesFailed());
  private readonly uid = `sch-ed-${++editorSeq}`;
  protected msgId(field: string, n: number): string { return markId(this.uid, field, n); }
  protected describedBy(field: string): string | null { return marksDescribedBy(this.uid, f => this.marksAt(f), [field]); }

  // ── D-75 declarations (Q-775) ─────────────────────────────────────────────────────────────────────────────────────────────────────
  /** Every staged type of every kind (the host's map): the declarations are judged with all of them, and the pickers offer the kind's. */
  readonly typeMap = input<DraftMap>({});
  /** Whether RDF is on in the dialog's draft: the type hierarchy means something, and is shown, only then. */
  readonly rdfOn = input<boolean>(false);
  /** The causes of the last refused save, as marks: those about this type show at their fields beside the draft's own. */
  readonly declarationRefusal = input<readonly DeclarationMark[]>([]);
  /** The host's map with this draft in it, so a host that passes no map still has this type judged. */
  protected readonly draftMap = computed<DraftMap>(() => {
    const kt = this.knowledgeType(), map = this.typeMap();
    return { ...map, [kt]: { ...(map[kt] ?? {}), [this.typeName()]: this.draft() } };
  });
  /** The contradictions at this type's fields: the draft's, judged by the package's tables once loaded, and the last refusal's. */
  protected readonly marks = computed<DeclarationMark[]>(() => {
    this.endsTick();
    const kt = this.knowledgeType(), name = this.typeName(), tables = this.companions.rules();
    const live = tables ? draftMarks(tables, this.draftMap(), this.rdfOn(), kt, name) : [];
    const refusal = this.declarationRefusal();
    const refused = refusal === this.refusalEdited() ? [] : refusal.filter(m => m.kind === kt && m.type === name);
    const seen = new Set<string>();
    return [...live, ...refused].filter(m => { const k = `${m.field}\u0000${m.reason}\u0000${m.other ?? ''}`; return !seen.has(k) && !!seen.add(k); });
  });
  protected marksAt(field: string): DeclarationMark[] { return this.marks().filter(m => m.field === field); }
  protected issueText(m: DeclarationMark): string { return fieldIssueText((k, p) => this.transloco.translate(k, p), m); }

  /**
   * The draft is mutated IN PLACE by the host, so a computed over it would never recompute.
   *
   * The same reason the tree store bumps a signal after mutating its nodes: this component is `OnPush` and
   * the draft is a plain object, so nothing marks the view dirty on its own. Every edit here bumps this, and
   * the pair preview reads it.
   */
  protected readonly endsTick = signal(0);

  /** Every pair this label permits — the cross product, which is the thing the layout does not say. */
  readonly pairs = computed<string[]>(() => { this.endsTick(); return endpointPairs(this.draft()); });

  /**
   * The pairs actually rendered. Capped, because two full sides are 50 x 50.
   *
   * The COUNT above it is never capped: a preview that showed twelve chips and no total would understate
   * the rule by two orders of magnitude, which is worse than showing nothing.
   */
  readonly shownPairs = computed<string[]>(() => this.pairs().slice(0, 12));

  // ── Expanded rows. Local, because it is view state and each host wants its own.
  private readonly openRows = signal<ReadonlySet<string>>(new Set());
  isOpen(key: string): boolean { return this.openRows().has(key); }
  toggleOpen(key: string): void {
    const next = new Set(this.openRows());
    if (!next.delete(key)) next.add(key);
    this.openRows.set(next);
  }

  // ── Edits, delegated to the pure operations so the settings tab and this component cannot diverge.
  onAddProp(): void {
    const key = addProp(this.draft());
    if (key !== null) this.toggleOpen(key);   // expand what was just created
  }
  /**
   * The rename the pencil of one row performs: the pure edit on the draft, and an error KEY or null, as the type name's own rename.
   * The row's open detail card follows the key, and the host is told only when something was renamed.
   */
  renamerFor(from: string): (to: string) => 'empty' | 'exists' | 'missing' | null {
    return (to: string) => {
      const err = renameProp(this.draft(), from, to);
      const key = to.trim();
      if (err !== null || key === from) return err;
      const open = new Set(this.openRows());
      if (open.delete(from)) { open.add(key); this.openRows.set(open); }
      this.propRenamed.emit({ from, to: key });
      return null;
    };
  }
  onRemoveProp(key: string): void {
    removeProp(this.draft(), key);
    const next = new Set(this.openRows());
    next.delete(key);
    this.openRows.set(next);
  }
  /**
   * The merge functions this type may declare — the API's own rule, so the control cannot offer a refusal.
   *
   * A method rather than a pipe because the answer depends on a field the row owns and changes in place.
   */
  mergeFnsFor = mergeFnsFor;

  /**
   * Changing the type clears a merge function the new type cannot hold.
   *
   * This component had NO type-change handler at all — the shared `prop-schema-table` had one and this copy
   * did not, which is the same one-rule-two-implementations split that lost its stylesheet. Without it,
   * switching `number` to `date` leaves `min` behind, invisible, until the save is refused for a field the
   * operator was not editing.
   */
  onTypeChange(p: PropEntry): void {
    p.s.mergeFn = mergeFnAfterTypeChange(p.s.type, p.s.mergeFn);
    carriesAfterTypeChange(p);
  }

  // ── What a value carries (Q-1005) ────────────────────────────────────────────────────────────────────────────────────────────────────
  private readonly companions = inject(CompanionRulesService);

  constructor() {
    // The rules (and, for a quantity, the table) load when the type marks a property; a choice of quantity asks for the table then.
    effect(() => { void this.companions.ensure([schemaMapOf(this.draft())]); });
    // The declaration tables (Q-775), when the pane shows declarations: an edge label's, or a type's hierarchy while RDF is on.
    effect(() => { if (this.knowledgeType() === 'edge' || this.rdfOn()) void this.companions.loadClosure(); });
  }

  typeAllowed(p: PropEntry, type: PropertySchema['type']): boolean { return typeAllowedByMark(p, type); }
  /** The layer that fixes this property's usual unit, or null; a property is peer-named, so only an own key of the map is one. */
  layerUnitOf(property: string): LayerUnit | null {
    const units = this.layerUnits();
    return Object.hasOwn(units, property) ? units[property] ?? null : null;
  }
  /** What the last save answered for this property's unit stamp, when it is about this type. */
  stampOf(property: string): UnitStampNotice | null {
    const kind = this.knowledgeType();
    const type = this.typeName();
    return this.unitStamps().find(s => s.kind === kind && s.type === type && s.property === property) ?? null;
  }
  /** The usual unit of a quantity, for the row's badge; empty for anything else. */
  unitOf(p: PropEntry): string { return p.s.carries?.kind === 'quantity' ? p.s.carries.unit : ''; }

  /** The marked property a declared one would be read as a companion of: the save refuses that declaration. */
  clashOf(key: string): string | null {
    const rules = this.companions.rules();
    if (!rules) return null;
    return rules.clashes(schemaMapOf(this.draft())).find(c => c.declared === key)?.marked ?? null;
  }

  onAddEnum(key: string): void { addEnumVal(this.draft(), key); }
  onRemoveEnum(key: string, val: string | number | boolean): void { removeEnumVal(this.draft(), key, val); }
  /** The stored values this sitting removed, shown struck until Save (drawing 1c, 2b): the view only, the staged values do not hold them. */
  protected removedEnum(p: TypeSchemaState['propertySchemas'][number]): (string | number | boolean)[] { return removedEnumVals(p); }
  onRestoreEnum(key: string, val: string | number | boolean): void { restoreEnumVal(this.draft(), key, val); }
  onEnumKey(e: KeyboardEvent, key: string): void {
    if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); this.onAddEnum(key); }
  }

  /**
   * The effective delete window when a chrono type's content window sits at or beyond it — else null.
   *
   * Mirrors `contentDays()` on the server exactly, including its fall-through: a type with no `days` of its
   * own is still deleted at the SPACE default, so a 30-day content window under a 30-day space default never
   * fires either. Returning the number lets the message say which window it lost to, which is the part an
   * operator cannot work out from the two fields in front of them.
   */
  readonly contentWindowNeverFires = computed<number | null>(() => {
    if (this.knowledgeType() !== 'chrono') return null;
    const s = this.draft();
    const content = Number(s.retentionContentDays);
    if (!Number.isFinite(content) || content <= 0) return null;
    const total = Number(s.retentionDays) || this.spaceWindowDays() || 0;
    return total > 0 && content >= total ? total : null;
  });

  /**
   * The tri-state suppression control, as a select value.
   *
   * `null` is "inherit" and must round-trip as `null` — mapping it to `false` would write a decision on every
   * save for every type nobody edited, and pin each of them to embedding regardless of the space setting.
   */
  /** The select's id (and its notice's id prefix): one per editor, because a page lists several types and an id must be unique. */
  private static seq = 0;
  protected readonly suppressId = `sch-suppress-${SchemaTypeEditorComponent.seq++}`;
  readonly suppressValue = computed<'inherit' | 'on' | 'off'>(() => {
    const v = this.draft().suppressEmbeddings;
    return v === null || v === undefined ? 'inherit' : v ? 'on' : 'off';
  });

  setSuppress(v: 'inherit' | 'on' | 'off'): void {
    this.draft().suppressEmbeddings = v === 'inherit' ? null : v === 'on';
  }
  /** `null` is NOT STATED and shows as inherit — the tier below answers. See `TypeSchema.whenDuePasses`. */
  whenDueValue(): 'inherit' | 'overdue' | 'nothing' { return this.draft().whenDuePasses ?? 'inherit'; }
  setWhenDue(v: 'inherit' | 'overdue' | 'nothing'): void {
    this.draft().whenDuePasses = v === 'inherit' ? null : v;
  }
  /**
   * One line summarising a property's constraints, for the collapsed row.
   *
   * Moved here with the body it serves. It reads nothing but the property it is given, so it had no reason
   * to stay behind on the tab once the rows did.
   */
  propConstraintSummary(s: PropertySchema): string {
    const parts: string[] = [];
    // The mark first, in the words of the row's badge (Q-1005).
    if (s.carries?.kind === 'languages') parts.push(this.transloco.translate('spaces.schema.summary.languages'));
    else if (s.carries?.kind === 'quantity' && s.carries.unit) parts.push(this.transloco.translate('spaces.schema.summary.unitTitle', { unit: s.carries.unit }));
    if (s.required) parts.push(this.transloco.translate('spaces.schema.propDetail.required'));
    if (s.enum?.length) parts.push(`${this.transloco.translate('spaces.schema.propDetail.enumValues')}: ${s.enum.join(', ')}`);
    if (s.minimum != null) parts.push(`${this.transloco.translate('spaces.schema.propDetail.min')} ${s.minimum}`);
    if (s.maximum != null) parts.push(`${this.transloco.translate('spaces.schema.propDetail.max')} ${s.maximum}`);
    if (s.pattern) parts.push(`/${s.pattern}/`);
    if (s.default != null) parts.push(`${this.transloco.translate('spaces.schema.propDetail.default')} ${s.default}`);
    return parts.join(' · ') || '—';
  }
}
