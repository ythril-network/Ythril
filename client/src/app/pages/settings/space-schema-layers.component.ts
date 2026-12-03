import { ChangeDetectionStrategy, Component, effect, inject, input, signal, untracked } from '@angular/core';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { SchemaApi, type SchemaLayersView } from '../../core/schema-api.service';
import { ToastService } from '../../core/toast.service';
import { refusalText } from '../../core/refusal-text';
import { SpaceSettingsState } from './space-settings-state.service';
import { PluralText } from '../../core/plural-text.service';
import { holdUnsavedEdits } from '../../core/unsaved-edits';

/** The code of Angular's RuntimeError for a required input read before it is bound (NG0950). */
const REQUIRED_INPUT_UNSET = -950;
type Clash = SchemaLayersView['clashes'][number];
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});

/**
 * The meta patch that gives `target` the definition that applies now — the clash's first value (F-39.5).
 *
 * A named type is replaced WHOLE by a schema merge, so the patch carries the target layer's own definition of the
 * type with the one clashing part swapped in. Sending the part alone would drop the rest of that network's type.
 */
export function proposalFor(c: Clash, targetLayer: Record<string, unknown>): Record<string, unknown> {
  const winning = c.values[0]?.value;
  if (c.field) return { [c.field]: winning };
  const own = obj(obj(obj(targetLayer['typeSchemas'])[c.kind!])[c.type!]);
  const def = c.property
    ? { ...own, propertySchemas: { ...obj(own['propertySchemas']), [c.property]: winning } }
    : { ...own, [c.typeField!]: winning };
  return { typeSchemas: { [c.kind!]: { [c.type!]: def } } };
}

/**
 * Where a space's schema comes from once networks send it (`F-39.3`): each network's layer in the order it applies,
 * the clashes between them, and up/down to change which network wins.
 *
 * Shown only when the space HAS a network layer — a space in no schema-sending network has nothing to show, and an
 * empty panel would suggest something is missing. Its own component because the schema tab is on the god-file
 * ratchet. The rule it presents is F-39.2's: the network first in the list wins a clash, and a clash never stops
 * either network's records. A clash can be settled by proposing the winning definition to a network that holds
 * another (F-39.5) — a vote on that network, never a direct write.
 */
@Component({
  selector: 'app-space-schema-layers',
  standalone: true,
  imports: [TranslocoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (loadFailed()) {
      <!-- A failed load said nothing: the panel simply was not there, so a space governed by networks looked ungoverned. Said, with a way to try again. -->
      <div class="alert alert-error" role="alert" data-testid="layers-error" style="margin:12px 0; display:flex; align-items:center; gap:10px; font-size:13px;">
        <span style="flex:1;">{{ 'spaces.schema.layers.loadFailed' | transloco }}</span>
        <button type="button" class="btn btn-secondary btn-sm" data-testid="layers-retry" (click)="load()">{{ 'spaces.schema.layers.retry' | transloco }}</button>
      </div>
    }
    @if (view(); as v) {
      @if (v.layers.length) {
        <div style="margin:12px 0; padding:10px 12px; border:1px solid var(--border-muted); border-radius:6px;">
          <div class="section-title">{{ 'spaces.schema.layers.title' | transloco }}</div>
          <p style="font-size:12px; color:var(--text-muted); margin:4px 0 8px;">{{ 'spaces.schema.layers.hint' | transloco }}</p>
          @for (l of order(); track l; let i = $index) {
            <div style="display:flex; align-items:center; gap:8px; padding:3px 0;">
              <span class="num" style="width:18px; color:var(--text-muted);">{{ i + 1 }}</span>
              <span style="flex:1;">{{ labelOf(l) }}</span>
              <button class="btn-ghost btn btn-sm" [disabled]="i === 0" (click)="move(i, -1)" [attr.aria-label]="'spaces.schema.layers.up' | transloco: { name: labelOf(l) }">↑</button>
              <button class="btn-ghost btn btn-sm" [disabled]="i === order().length - 1" (click)="move(i, 1)" [attr.aria-label]="'spaces.schema.layers.down' | transloco: { name: labelOf(l) }">↓</button>
            </div>
          }
          @if (dirty()) {
            <button class="btn-secondary btn btn-sm" style="margin-top:6px;" [disabled]="saving()" (click)="save()">{{ 'spaces.schema.layers.save' | transloco }}</button>
          }
          <!-- An edit that was ACCEPTED and is not in effect: a higher-precedence layer overrides the value this instance holds. -->
          @for (h of (v.hidden ?? []); track h.path) {
            <div class="sch-msg info" data-testid="hidden-edit" style="margin:6px 0 0;">
              <code>{{ h.path }}</code> {{ 'spaces.schema.layers.hiddenEdit' | transloco: { path: h.path, network: labelOf(h.networkId) } }}
            </div>
          }
          <!-- A round that is still open stays listed after the dialog that proposed it was closed. -->
          @for (r of (v.rounds ?? []); track r.id) {
            <div class="sch-msg warn" data-testid="pending-round" style="margin:6px 0 0;">
              {{ 'spaces.schema.layers.pendingRound' | transloco: { network: labelOf(r.networkId), paths: r.paths.join(', ') } }}
            </div>
          }
          @if (v.clashes.length) {
            <div class="section-title" style="margin-top:10px;">{{ clashesText(v.clashes.length) }}</div>
            @for (c of v.clashes; track $index) {
              <div style="font-size:12px; padding:3px 0;">
                <code>{{ where(c) }}</code>
                @for (val of c.values; track val.networkId; let first = $first) {
                  <span style="margin-left:8px;" [style.color]="first ? 'var(--text)' : 'var(--text-muted)'">
                    {{ labelOf(val.networkId) }}@if (first) { <strong> · {{ 'spaces.schema.layers.applies' | transloco }}</strong> }
                  </span>
                  @if (!first) {
                    <button class="btn-ghost btn btn-sm" style="margin-left:4px;" [disabled]="proposing()"
                      [title]="'spaces.schema.layers.proposeHint' | transloco: { network: labelOf(val.networkId) }"
                      (click)="propose(c, val.networkId)">{{ 'spaces.schema.layers.propose' | transloco }}</button>
                  }
                }
              </div>
            }
          }
        </div>
      }
    }
  `,
})
export class SpaceSchemaLayersComponent {
  private api = inject(SchemaApi);
  private toast = inject(ToastService);
  private transloco = inject(TranslocoService);
  private readonly plural = inject(PluralText);

  /** "N clashes", in the plural form the reader's language uses for N. */
  protected clashesText(count: number): string {
    return this.plural.text('spaces.schema.layers.clashes', count);
  }

  /** Inside the settings dialog the view is the dialog's ONE copy (the Schema tab marks properties from it); on its own it is local. */
  private shared = inject(SpaceSettingsState, { optional: true });

  spaceId = input.required<string>();
  view = this.shared?.schemaLayers ?? signal<SchemaLayersView | null>(null);
  loadFailed = signal(false);
  order = signal<string[]>([]);
  dirty = signal(false);
  saving = signal(false);
  proposing = signal(false);

  constructor() {
    // A moved network not yet saved; `show()` (after a load or a save) re-takes the order and clears the flag.
    holdUnsavedEdits(() => this.dirty());
    effect(() => {
      if (!this.spaceIdIsBound()) return;
      // The Schema tab asks for a reload after it proposed something.
      this.shared?.layersRefresh();
      untracked(() => this.load());
    });
  }

  /**
   * Whether the template has bound `spaceId` yet. An effect is scheduled the moment the component is created, and the scheduler's next pass can run it before the
   * binding (Angular's NG0950, a required input read before it is set; the client suite failed at random under load, Q-508). The read still registers the dependency
   * before it throws, so the effect runs again once the input is bound.
   */
  private spaceIdIsBound(): boolean {
    try {
      this.spaceId();
      return true;
    } catch (e) {
      if ((e as { code?: unknown }).code === REQUIRED_INPUT_UNSET) return false;
      throw e;
    }
  }

  /** Load the layers (again). A failure is said, with a retry; it no longer hides the panel. */
  load(): void {
    this.loadFailed.set(false);
    this.api.getSchemaLayers(this.spaceId()).subscribe({
      next: v => this.show(v),
      error: () => { this.view.set(null); this.loadFailed.set(true); },
    });
  }

  private show(v: SchemaLayersView): void {
    this.loadFailed.set(false);
    this.view.set(v); this.order.set([...v.precedence]); this.dirty.set(false);
    // The settings dialog edits the space's OWN definitions; the space list answers the effective ones, so the editor is loaded again from `v.own`.
    this.shared?.rebaseOnOwnDefinitions(v);
  }

  labelOf(networkId: string): string {
    return this.view()?.layers.find(l => l.networkId === networkId)?.networkLabel ?? networkId;
  }

  /** `entity person.tier`, `entity person (namingPattern)`, or a top-level field such as `purpose`. */
  where(c: SchemaLayersView['clashes'][number]): string {
    if (c.field) return c.field;
    return `${c.kind} ${c.type}${c.property ? '.' + c.property : c.typeField ? ` (${c.typeField})` : ''}`;
  }

  move(i: number, by: number): void {
    const next = [...this.order()];
    [next[i], next[i + by]] = [next[i + by]!, next[i]!];
    this.order.set(next); this.dirty.set(true);
  }

  /** Offer the definition that applies here to a network that holds another, as a vote on that network (F-39.5). */
  propose(c: Clash, networkId: string): void {
    const layer = this.view()?.layers.find(l => l.networkId === networkId)?.meta ?? {};
    this.proposing.set(true);
    this.api.proposeToNetwork(this.spaceId(), networkId, proposalFor(c, layer)).subscribe({
      next: () => {
        this.proposing.set(false);
        this.toast.success(this.transloco.translate('spaces.schema.layers.proposed', { network: this.labelOf(networkId) }));
        this.load();
      },
      error: err => { this.proposing.set(false); this.toast.error(refusalText(this.transloco, err, 'spaces.schema.layers.proposeFailed')); },
    });
  }

  save(): void {
    this.saving.set(true);
    this.api.setNetworkPrecedence(this.spaceId(), this.order()).subscribe({
      next: v => { this.saving.set(false); this.show(v); this.toast.success(this.transloco.translate('spaces.schema.layers.saved')); },
      error: err => { this.saving.set(false); this.toast.error(refusalText(this.transloco, err, 'spaces.schema.layers.saveFailed')); },
    });
  }
}
