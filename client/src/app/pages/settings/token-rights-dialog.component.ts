import { ChangeDetectionStrategy, Component, inject, input, output, signal } from '@angular/core';
import { withInstanceFlag } from '../../core/token-capability';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { PhIconComponent } from '../../shared/ph-icon.component';
import { ModalDirective } from '../../shared/modal.directive';
import { AuthApi } from '../../core/auth-api.service';
import { RightsMatrixComponent } from './rights-matrix.component';
import { DIALOG_STYLES } from './dialog.styles';
import { FormsModule } from '@angular/forms';
import type { TokenRights } from './rights-glyph.component';
import type { Space, TokenRecord } from '../../core/api.types';
import { refusalText } from '../../core/refusal-text';
import { TokenViewCopyComponent } from './token-view-copy.component';
import { holdUnsavedEdits } from '../../core/unsaved-edits';
import { utcMidnightInstantOf } from '../../core/utc-midnight-instant';

/** The length of the date part (`YYYY-MM-DD`) that opens an ISO instant. */
const ISO_DATE_LENGTH = 'YYYY-MM-DD'.length;
/** One day in milliseconds: the input's earliest date is today plus this, in UTC. */
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

/** The UTC calendar date (`YYYY-MM-DD`) of an ISO instant: the value a date input shows for the expiry the create form sent. */
function utcDateOf(iso: string): string {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? '' : new Date(ms).toISOString().slice(0, ISO_DATE_LENGTH);
}

/**
 * Edit an existing token's rights.
 *
 * ## Why the server's refusals are surfaced verbatim
 *
 * Two guards can reject this save, and both are decisions the operator needs the reason for:
 *
 *  - **the cap** — a token may not grant rights it does not hold, and the 403 names every level that was
 *    over the line;
 *  - **the floor** — a token may not raise its OWN floor, and the 403 names the areas that would have gone
 *    up.
 *
 * Replacing either with a generic "could not save" would leave the operator guessing between "I asked for
 * too much" and "I am not allowed to do this to myself", which are different problems with different next
 * steps. So the message is shown as it arrives.
 *
 * ## Why the draft starts from what the token has
 *
 * Starting from an empty matrix would make every save a silent narrowing of everything the operator did not
 * happen to re-enter.
 */
@Component({
  selector: 'app-token-rights-dialog',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslocoPipe, PhIconComponent, ModalDirective, RightsMatrixComponent, FormsModule, TokenViewCopyComponent],
  styles: [DIALOG_STYLES, `
    /* The matrix is areas x rungs, once per space. At the shared 600px default it renders as a column of
       squeezed cells and the space rows wrap — reported as "too narrow". The --dialog-max-width variable exists
       precisely so a host can say this; sizing was always the caller's decision. */
    :host { --dialog-max-width: min(1400px, 94vw); }
    /* .danger-zone, .danger-title and .permission-help moved to DIALOG_STYLES when the CREATE dialog
       gained the same instance-level flags — its markup used these names and rendered unstyled, because
       per-component encapsulation means this copy could not reach it. The rows below stay here: rotate and
       revoke exist in this dialog only. */
    .danger-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
    }
    .danger-row + .danger-row {
      margin-top: 10px;
      padding-top: 10px;
      border-top: 1px solid var(--border);
    }
    .danger-label { font-size: 13px; font-weight: 500; }
    .danger-hint { font-size: 11.5px; color: var(--text-muted); margin-top: 2px; }
  `],
  template: `
    <div class="dialog-backdrop">
      <div class="dialog" [appModal]="'tokens.rights.title' | transloco"
           (dismiss)="requestClose()" (click)="$event.stopPropagation()">
        <div class="dialog-header">
          <h3>{{ 'tokens.rights.title' | transloco }} — {{ token().name }}</h3>
          <button class="icon-btn" [attr.aria-label]="'common.close' | transloco" (click)="requestClose()">
            <ph-icon name="x" [size]="14"/>
          </button>
        </div>

        @if (error()) {
          <!-- Verbatim: the server names the areas or levels that were refused, and a generic message would
               leave the operator guessing which of the two guards fired. -->
          <p class="form-error" role="alert" style="white-space:pre-wrap;">{{ error() }}</p>
        }

        <!-- The label, editable here and nowhere else. This dialog used to edit the rights matrix ALONE, so a
             token's name was write-once: it could be set while minting and never corrected afterwards, even
             though PATCH has always accepted it. The two travel in one request, so a rename and a rights
             change are one audited edit rather than two that can half-fail. -->
        <div class="field" style="margin-bottom:14px;">
          <label for="tokenLabel">{{ 'tokens.create.label' | transloco }}</label>
          <input id="tokenLabel" type="text" [(ngModel)]="draftName" name="name"
                 [placeholder]="'tokens.create.labelPlaceholder' | transloco" maxlength="200" />
        </div>

        <!-- The quota, editable here as well as while minting: lowering a bulk client's limit used to mean
             revoking the token and minting another. Same keys and attributes as the create form, because it is
             the same control. Empty means inherit the instance value. -->
        <div class="field" style="margin-bottom:14px;">
          <label for="tokenRateLimit">{{ 'tokens.create.rateLimit' | transloco }}</label>
          <input id="tokenRateLimit" type="number" class="styled-input" [(ngModel)]="draftRateLimit" name="rateLimit"
                 min="1" step="1" [placeholder]="'tokens.create.rateLimitInherit' | transloco" />
          <div class="hint">{{ 'tokens.create.rateLimitHint' | transloco }}</div>
        </div>

        <!-- The expiry, editable here as well as while minting (Q-122): extending or ending a token's life used to mean
             revoking it and minting another, rotating a secret every client holds. The same date input as the create form,
             plus "never", which sends null. A past date is refused here (min is tomorrow, since a picked date means its UTC midnight) and by the server, whose refusal shows
             verbatim: it would cut every client off at once, and Revoke is the way to end a token now. -->
        <div class="field" style="margin-bottom:14px;">
          <label for="tokenExpiry">{{ 'tokens.edit.expires' | transloco }}</label>
          <input id="tokenExpiry" type="date" class="styled-input" [(ngModel)]="draftExpiry" name="expiry"
                 [min]="minExpiry" [disabled]="draftNever" aria-describedby="tokenExpiryHint" />
          <label style="display:flex;align-items:center;gap:8px;margin-top:6px;">
            <input id="tokenExpiryNever" type="checkbox" [checked]="draftNever"
                   (change)="setNever($any($event.target).checked)" />
            <span>{{ 'tokens.edit.expiresNever' | transloco }}</span>
          </label>
          <div class="hint" id="tokenExpiryHint">{{ 'tokens.edit.expiresHint' | transloco }}</div>
        </div>

        <label style="display:block;margin-bottom:6px;">{{ 'tokens.create.permission' | transloco }}</label>
        <app-rights-matrix [rights]="draft()" [spaces]="spaceIds()" (changed)="draft.set($event)"/>

        <!-- A copy of the caller's own personal views for THIS token: offered where the token is managed, to a caller who may. -->
        <app-token-view-copy [targetTokenId]="token().id" [mayManage]="mayManage()" />


        <!-- Danger zone. Present because this editor is where a token is managed, and rotate/revoke were
             reachable only as two small icons on the list row — so the whole token was managed in two places.
             Both EMIT rather than acting: the page owns the confirmation, the failure toast, the list removal,
             and the copy-once banner that a rotated secret appears in. It also closes this dialog first,
             because that banner renders behind it. -->
        <div class="danger-zone">
          <div class="danger-title">{{ 'tokens.danger.title' | transloco }}</div>
          <div class="danger-title">{{ 'tokens.rights.instanceLevel' | transloco }}</div>
          <p class="permission-help" style="margin-top:6px;">
            <ph-icon name="info" [size]="14" />
            <span>{{ 'tokens.rights.instanceLevelHint' | transloco }}</span>
          </p>
          <label style="display:flex;align-items:center;gap:8px;margin-top:10px;">
            <input type="checkbox" [checked]="draft().instanceAdmin"
                   (change)="setFlag('instanceAdmin', $any($event.target).checked)" />
            <span>{{ 'tokens.rights.instanceAdmin' | transloco }}</span>
          </label>
          <label style="display:flex;align-items:center;gap:8px;margin-top:8px;">
            <input type="checkbox" [checked]="draft().createSpaces"
                   (change)="setFlag('createSpaces', $any($event.target).checked)" />
            <span>{{ 'tokens.rights.createSpaces' | transloco }}</span>
          </label>

          <div class="danger-row">
            <div>
              <div class="danger-label">{{ 'tokens.rotateButton' | transloco }}</div>
              <div class="danger-hint">{{ 'tokens.danger.rotateHint' | transloco }}</div>
            </div>
            <button class="btn btn-secondary btn-sm" type="button" (click)="rotate.emit()">
              {{ 'tokens.rotateButton' | transloco }}
            </button>
          </div>
          <div class="danger-row">
            <div>
              <div class="danger-label">{{ 'common.revoke' | transloco }}</div>
              <div class="danger-hint">{{ 'tokens.danger.revokeHint' | transloco }}</div>
            </div>
            <button class="btn btn-danger btn-sm" type="button" (click)="revoke.emit()">
              {{ 'common.revoke' | transloco }}
            </button>
          </div>
        </div>

        <div class="form-grid-bottom" style="margin-top:12px;">
          <button class="btn-secondary btn" type="button" (click)="requestClose()">
            {{ 'common.cancel' | transloco }}
          </button>
          <button class="btn-primary btn" type="button" style="margin-left:auto;"
                  [disabled]="saving()" (click)="save()">
            {{ 'common.save' | transloco }}
          </button>
        </div>
      </div>
    </div>
  `,
})
export class TokenRightsDialogComponent {
  private authApi = inject(AuthApi);
  private transloco = inject(TranslocoService);

  token = input.required<TokenRecord>();
  availableSpaces = input<Space[]>([]);
  /** The caller may manage tokens (the host's token list answered): the guard behind "Copy personal views to this token". */
  mayManage = input(false);
  close = output<void>();
  saved = output<TokenRecord>();
  /**
   * The danger actions, as requests rather than deeds.
   *
   * Neither is performed here. The host owns the confirm dialog, the failure toast, the list removal, and the
   * copy-once banner a rotated secret appears in — and it closes this dialog before acting, because that
   * banner renders behind the modal. Doing either here would mean a second confirmation flow and, for rotate,
   * a second place a credential is shown once.
   */
  rotate = output<void>();
  revoke = output<void>();

  saving = signal(false);
  error = signal('');

  /** Starts from what the token HAS — an empty start would make every save narrow everything not re-entered. */
  draft = signal<TokenRights>({ instanceAdmin: false, createSpaces: false, floor: null, perSpace: {} });
  /** Same reasoning for the label: prefilled, so saving without touching it is not a rename to empty. */
  draftName = '';
  /**
   * The token's OWN requests-per-minute limit, `null` when it inherits the instance value.
   *
   * Prefilled from `rateLimitPerMinute`, never from `rateLimitEffective`: the effective value of a token that
   * inherits is the instance's, and prefilling it would turn "inherit" into a pinned number on the next save.
   * An emptied number input yields `null` (or '' in some browsers), which {@link save} reads as "inherit".
   */
  draftRateLimit: number | null = null;
  /**
   * The expiry as the date input holds it (`YYYY-MM-DD`, the UTC date of the stored instant), and whether "never" is ticked.
   *
   * The UTC date because the create form sends `utcMidnightInstantOf('YYYY-MM-DD')`, UTC midnight of the date picked, so a token
   * minted for a date opens on that date in every time zone. {@link save} sends the expiry only when the date or "never" changed,
   * so a stored time of day is not rewritten to midnight by a save made for another reason.
   */
  draftExpiry = '';
  draftNever = true;
  /**
   * The earliest date the input offers: tomorrow, in UTC like the dates it holds. A picked date is sent as its UTC midnight, so
   * today is already past and the server would refuse it; offering it would invite that refusal. The server refuses a past date anyway.
   */
  readonly minExpiry = new Date(Date.now() + ONE_DAY_MS).toISOString().slice(0, ISO_DATE_LENGTH);

  setNever(on: boolean): void {
    this.draftNever = on;
  }

  /** The expiry the draft would store: `null` for never or an empty date, else the ISO instant create would send for the date. */
  private expiryNow(): string | null {
    return this.draftNever || !this.draftExpiry ? null : utcMidnightInstantOf(this.draftExpiry);
  }

  /** Whether the draft's expiry differs from the stored one, read at the date's resolution the input has. */
  private expiryChanged(): boolean {
    const was = this.token().expiresAt ?? null;
    const now = this.expiryNow();
    if (now === null || was === null) return now !== was;
    return this.draftExpiry !== utcDateOf(was);
  }
  /**
   * The two instance-level flags, which had no control at all until now.
   *
   * They are part of the matrix the server already stores and PATCH already accepts — `migrateToken` sets
   * `instanceAdmin` from the legacy admin flag — so tokens HELD them while the editor could neither grant
   * nor revoke one. An instance admin could not be demoted from the UI.
   *
   * In the danger zone because that is where the owner placed them: they are not a rung on a space, they are
   * the whole instance. The server refuses a space-restricted administrator who tries to grant either, so
   * this control offers what the caller may actually do and the server remains the authority.
   */
  setFlag(key: 'instanceAdmin' | 'createSpaces', on: boolean): void {
    this.draft.update(d => withInstanceFlag(d, key, on));
  }

  /**
   * Still sent, never shown. The second-factor controls were removed from token management on the owner's
   * instruction — the SERVER behaviour is untouched: `mfa` remains on the PATCH body and granting an
   * exemption still costs a live TOTP code. This dialog simply stops offering to change it, so the value
   * round-trips as whatever the token already had.
   */
  draftMfa: 'inherit' | 'exempt' | 'required' = 'inherit';
  totpCode = '';

  /**
   * Ask for a code only when GRANTING an exemption — not when a token already has one and something else is
   * being edited, and not when moving away from one.
   *
   * Deliberately not conditioned on whether MFA is enabled instance-wide: this component would have to fetch
   * that, and a second source for "is MFA on" is a second answer that can disagree with the server's. When the
   * switch is off the server ignores the code, so offering the field costs nothing; when it is on, the code is
   * required and asking here beats a 403 the operator cannot connect to the field they changed.
   *
   * Save is NOT gated on it for the same reason — the server owns that decision, and gating locally would
   * refuse a save the instance would have accepted.
   */
  needsCode = () => this.draftMfa === 'exempt' && (this.token().mfa ?? 'inherit') !== 'exempt';

  spaceIds = () => this.availableSpaces().map(s => s.id);

  /** The draft as it was opened with (null until `ngOnInit` prefilled it), re-taken after a save the server accepted. */
  private opened: string | null = null;

  private readonly held = holdUnsavedEdits(() => this.opened !== null && this.draftText() !== this.opened);

  /** Escape, the X and Cancel: close, asking first while the rights differ from what the dialog opened with. */
  protected requestClose(): void {
    void this.held.closeIfConfirmed(() => this.close.emit());
  }

  private draftText(): string {
    return JSON.stringify([this.draftName.trim(), this.draftRateLimit, this.draftMfa, this.totpCode, this.expiryNow(), this.draft()]);
  }

  ngOnInit(): void {
    const r = this.token().rights;
    if (r) this.draft.set({ ...r } as TokenRights);
    this.draftName = this.token().name;
    this.draftRateLimit = this.token().rateLimitPerMinute ?? null;
    this.draftMfa = this.token().mfa ?? 'inherit';
    const expires = this.token().expiresAt ?? null;
    this.draftNever = expires === null;
    this.draftExpiry = expires === null ? '' : utcDateOf(expires);
    this.opened = this.draftText();
  }

  save(): void {
    this.saving.set(true);
    this.error.set('');
    // Each field goes only when it actually changed. Sending one unchanged would work — PATCH accepts it — but
    // it would write a `token.update` audit entry claiming an edit that did not happen, and for the second
    // factor that is the entry someone will one day read to find out when an exemption was granted.
    const trimmed = this.draftName.trim();
    const renamed = trimmed && trimmed !== this.token().name;
    const mfaChanged = this.draftMfa !== (this.token().mfa ?? 'inherit');
    // The quota is sent only when it changed: a number when set or changed, `null` when a set value was emptied
    // (the only way to say "inherit again"), absent when untouched so a token that inherits keeps inheriting.
    // An empty input is `null` or '' depending on the browser; both mean empty.
    const rateNow = (this.draftRateLimit as number | string | null) === '' || this.draftRateLimit == null
      ? null : Number(this.draftRateLimit);
    const rateWas = this.token().rateLimitPerMinute ?? null;
    this.authApi.updateToken(this.token().id, {
      rights: this.draft(),
      ...(renamed ? { name: trimmed } : {}),
      ...(mfaChanged ? { mfa: this.draftMfa } : {}),
      ...(rateNow !== rateWas ? { rateLimitPerMinute: rateNow } : {}),
      // The expiry likewise: an ISO instant for a picked date, `null` for "never", absent when untouched.
      ...(this.expiryChanged() ? { expiresAt: this.expiryNow() } : {}),
    }, this.totpCode.trim() || undefined).subscribe({
      next: ({ token }) => { this.saving.set(false); this.opened = this.draftText(); this.saved.emit(token); },
      error: (err) => {
        this.saving.set(false);
        // The exemption refusal is a 403 whose `message` carries the actionable half; `error` is the code
        // `MFA_REQUIRED`, which on its own reads as "you are not allowed" rather than "type your code".
        this.error.set(refusalText(this.transloco, err, 'tokens.error.rightsFailed'));
      },
    });
  }
}
