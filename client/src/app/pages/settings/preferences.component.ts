import { Component, computed, inject } from '@angular/core';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { MfaComponent } from './mfa.component';
import { SettingsCardComponent } from '../../shared/settings-card.component';
import { ActiveLanguage } from '../../core/active-language';
import { DateFormatService } from '../../core/date-format.service';
import { HelpModeService, type HelpState } from '../../core/help-mode.service';
import { writeStored } from '../../core/guarded-storage';
import { browserTimeZone, DATE_STYLES, DATE_ZONES, formatInstant, type DateStyle, type DateZone } from '../../core/date-format';

@Component({
  selector: 'app-preferences',
  standalone: true,
  imports: [TranslocoPipe, MfaComponent, SettingsCardComponent],
  styles: [`
    .prefs-page { display: flex; flex-direction: column; gap: 16px; max-width: 720px; }
    .section-label { margin: 12px 0 0; font-size: 12px; font-weight: 700; letter-spacing: .06em;
      text-transform: uppercase; color: var(--text-muted); }

    .lang-grid {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
    }

    .lang-btn {
      padding: 7px 18px;
      border-radius: var(--radius-sm);
      border: 1px solid var(--border);
      background: var(--bg-elevated);
      color: var(--text-secondary);
      font-size: 13px;
      font-weight: 500;
      font-family: var(--font);
      cursor: pointer;
      transition: color var(--transition), background var(--transition), border-color var(--transition);
    }
    .lang-btn:hover { color: var(--text-primary); background: var(--bg-primary); }
    .lang-btn.active {
      border-color: var(--accent);
      background: var(--nav-active-dim);
      color: var(--text-primary);
    }
    /* Asked for, words still loading: the page has not switched yet, so the button says it is on its way. */
    .lang-btn.switching { border-style: dashed; border-color: var(--accent); color: var(--text-primary); cursor: progress; }

    /* Date and time (Q-146). Two radio groups rather than selects: each option shows what it looks like, and a
       choice between three formats is easier to make by seeing them than by reading their names. */
    .date-groups, .help-groups { display: flex; flex-direction: column; gap: 14px; margin-top: 10px; }
    fieldset { border: 0; margin: 0; padding: 0; min-width: 0; }
    legend { padding: 0; margin: 0 0 6px; font-size: 12px; font-weight: 600; color: var(--text-secondary); }
    .opts { display: flex; flex-direction: column; gap: 6px; }
    .opt { display: flex; align-items: baseline; gap: 8px; font-size: 13px; cursor: pointer; }
    .opt input { margin: 0; accent-color: var(--accent); flex: none; }
    /* The label and its example wrap TOGETHER, so on a phone the example lands under the label, not under the dot. */
    .opt-text { display: flex; flex-wrap: wrap; align-items: baseline; column-gap: 8px; min-width: 0; }
    .example { font-variant-numeric: tabular-nums; color: var(--text-muted); font-size: 12px; }
    .hint { margin: 2px 0 0; font-size: 12px; color: var(--text-muted); }
  `],
  template: `
    <div class="prefs-page">
      <app-settings-card icon="globe" [heading]="'prefs.language.title' | transloco" [purpose]="'prefs.language.subtitle' | transloco">
        <div class="lang-grid">
          @for (lang of languages; track lang.code) {
            <button
              class="lang-btn"
              [class.active]="activeLang() === lang.code" [attr.aria-current]="activeLang() === lang.code ? 'true' : null"
              [class.switching]="switchingTo() === lang.code" [attr.aria-busy]="switchingTo() === lang.code ? 'true' : null"
              (click)="setLang(lang.code)">
              {{ lang.label }}
            </button>
          }
        </div>
      </app-settings-card>

      <app-settings-card icon="timer" [heading]="'prefs.dates.title' | transloco" [purpose]="'prefs.dates.subtitle' | transloco">
        <div class="date-groups">
          <fieldset class="date-style" aria-describedby="prefs-dates-hint">
            <legend>{{ 'prefs.dates.format' | transloco }}</legend>
            <div class="opts">
              @for (s of styles; track s) {
                <label class="opt">
                  <input type="radio" name="date-style" [value]="s" [checked]="dates.preference().style === s" (change)="setStyle(s)" />
                  <span class="opt-text">
                    <span>{{ ('prefs.dates.style.' + s) | transloco: { locale: dates.locale() } }}</span>
                    <span class="example">{{ example(s) }}</span>
                  </span>
                </label>
              }
            </div>
          </fieldset>
          <fieldset class="date-zone" aria-describedby="prefs-dates-hint">
            <legend>{{ 'prefs.dates.zone' | transloco }}</legend>
            <div class="opts">
              @for (z of zones; track z) {
                <label class="opt">
                  <input type="radio" name="date-zone" [value]="z" [checked]="dates.preference().zone === z" (change)="setZone(z)" />
                  <span>{{ ('prefs.dates.zone.' + z) | transloco: { zone: localZone } }}</span>
                </label>
              }
            </div>
          </fieldset>
          <p class="hint" id="prefs-dates-hint">{{ 'prefs.dates.hoverHint' | transloco }}</p>
        </div>
      </app-settings-card>

      <!-- Help explanations (F-47): the reader's own start state for every "?" toggle, beside the other display choices. -->
      <app-settings-card icon="question" [heading]="'prefs.help.title' | transloco" [purpose]="'prefs.help.subtitle' | transloco">
        <div class="help-groups">
          <fieldset class="help-mode" aria-describedby="prefs-help-hint">
            <legend>{{ 'prefs.help.legend' | transloco }}</legend>
            <div class="opts">
              @for (c of helpChoices; track c) {
                <label class="opt">
                  <input type="radio" name="help" [value]="c" [checked]="helpChoice() === c" (change)="setHelp(c)" />
                  <span>{{ ('prefs.help.' + c) | transloco }}</span>
                </label>
              }
            </div>
          </fieldset>
          <p class="hint" id="prefs-help-hint">{{ helpHint() | transloco }}</p>
        </div>
      </app-settings-card>

      <h2 class="section-label">{{ 'prefs.security.title' | transloco }}</h2>
      <app-mfa />
    </div>
  `,
})
export class PreferencesComponent {
  private transloco = inject(TranslocoService);
  protected readonly dates = inject(DateFormatService);
  private readonly help = inject(HelpModeService);

  private readonly active = inject(ActiveLanguage);

  /** The language the page is shown in. After a failed load that is the fallback, and so is the highlighted button here. */
  readonly activeLang = this.active.language;

  /** The language a click asked for whose words are still loading: its button shows the wait until the page switches. */
  switchingTo(): string | null { return this.active.switchingTo(); }

  readonly languages = [
    { code: 'en', label: 'English' },
    { code: 'de', label: 'Deutsch' },
    { code: 'pl', label: 'Polski' },
  ];

  readonly styles = DATE_STYLES;
  readonly zones = DATE_ZONES;
  /** What "local" means on this machine, named — "Local" alone does not say which zone that is. */
  readonly localZone = browserTimeZone();
  /** The moment the examples render, fixed when the page opens so the options do not tick. */
  private readonly now = Date.now();

  /** The same moment in each format, in the zone currently chosen — so each option shows what picking it does. */
  readonly examples = computed(() => {
    const o = this.dates.options();
    return Object.fromEntries(DATE_STYLES.map(s => [s, formatInstant(this.now, 'datetimeSeconds', { ...o, style: s })])) as Record<DateStyle, string>;
  });

  example(s: DateStyle): string { return this.examples()[s]; }

  setLang(lang: string): void {
    this.transloco.setActiveLang(lang);
    writeStored('local', 'lang', lang);
  }

  /** Help explanations (F-47): Default (no choice of the reader's), Start open, Start closed. */
  readonly helpChoices = ['default', 'shown', 'hidden'] as const;
  readonly helpChoice = computed(() => this.help.preference() ?? 'default');
  /** Under Default, the hint names the host page's value when it gives one for this tab; otherwise what Default means. */
  readonly helpHint = computed(() => {
    const host = this.help.hostValue();
    return this.help.preference() === null && host !== null ? `prefs.help.host.${host}` : 'prefs.help.default.hint';
  });

  setHelp(choice: 'default' | HelpState): void { this.help.setPreference(choice === 'default' ? null : choice); }

  setStyle(style: DateStyle): void { this.dates.setPreference({ ...this.dates.preference(), style }); }
  setZone(zone: DateZone): void { this.dates.setPreference({ ...this.dates.preference(), zone }); }
}
