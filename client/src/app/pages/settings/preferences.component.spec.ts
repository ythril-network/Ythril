/**
 * PreferencesComponent — CHARACTERIZATION tests.
 *
 * The Preferences page shipped with no coverage and is a design-system laggard (hand-rolled `.card` +
 * `.lang-btn`). PR-U12 rebuilds it on `SettingsCard` and groups MFA under a "Security" heading. The page's
 * only logic is the language switch, so these pin exactly that — green against the ORIGINAL code — so the
 * redesign (purely presentational for this component) is a reviewable diff, not a silent behaviour change.
 */
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { of } from 'rxjs';
import { TranslocoService } from '@jsverse/transloco';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { PreferencesComponent } from './preferences.component';
import { AuthApi } from '../../core/auth-api.service';
import { DateFormatService } from '../../core/date-format.service';
import { ActiveLanguage } from '../../core/active-language';
import { HelpModeService } from '../../core/help-mode.service';

function make() {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    // de is loaded too: the page's language follows ActiveLanguage, which switches only once a language's words are here (Q-574).
    imports: [PreferencesComponent, getTranslocoModule({
      langs: { en: {}, de: {} },
      translocoConfig: { availableLangs: ['en', 'de'], defaultLang: 'en' },
    })],
    // The template embeds <app-mfa/>, which calls AuthApi.getMfaStatus() on init.
    providers: [{ provide: AuthApi, useValue: { getMfaStatus: () => of({ enabled: false }) } }],
  });
  const fixture = TestBed.createComponent(PreferencesComponent);
  return { fixture, c: fixture.componentInstance, transloco: TestBed.inject(TranslocoService) };
}

describe('PreferencesComponent — language switch', () => {
  beforeEach(() => { TestBed.resetTestingModule(); localStorage.clear(); });

  it('offers exactly en / de / pl', () => {
    const { c } = make();
    expect(c.languages.map(l => l.code)).toEqual(['en', 'de', 'pl']);
  });

  it('setLang switches the active language, updates the signal, and persists to localStorage', () => {
    const { c, transloco } = make();
    const spy = vi.spyOn(transloco, 'setActiveLang');
    c.setLang('de');
    expect(spy).toHaveBeenCalledWith('de');
    expect(c.activeLang()).toBe('de');
    expect(localStorage.getItem('lang')).toBe('de');
  });

  it('a language whose words are still loading shows as switching on its button, and the old one stays current', () => {
    const { fixture } = make();
    fixture.detectChanges();
    const active = TestBed.inject(ActiveLanguage);
    vi.spyOn(active, 'switchingTo').mockReturnValue('de');
    fixture.componentRef.changeDetectorRef.markForCheck();
    fixture.detectChanges();

    const button = (label: string) =>
      [...fixture.nativeElement.querySelectorAll('.lang-btn')].find((b: HTMLElement) => b.textContent!.trim() === label) as HTMLElement;
    expect(button('Deutsch').getAttribute('aria-busy'), 'the click shows at once that a switch is under way').toBe('true');
    expect(button('Deutsch').classList.contains('switching')).toBe(true);
    expect(button('English').getAttribute('aria-current'), 'the page is still in English until the words arrive').toBe('true');
    expect(button('English').getAttribute('aria-busy')).toBeNull();
  });

  it('Date and time: picking a format and a zone sets the one preference every date reads (Q-146)', () => {
    const { fixture } = make();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const styles = el.querySelectorAll<HTMLInputElement>('.date-style input[type=radio]');
    const zones = el.querySelectorAll<HTMLInputElement>('.date-zone input[type=radio]');
    expect([...styles].map(i => i.value)).toEqual(['auto', 'iso', 'dmy24']);
    expect([...zones].map(i => i.value)).toEqual(['local', 'utc']);
    expect(styles[0]!.checked).toBe(true);   // Automatic, local: the default

    styles[1]!.click();
    zones[1]!.click();
    fixture.detectChanges();
    expect(TestBed.inject(DateFormatService).preference()).toEqual({ style: 'iso', zone: 'utc' });
    // Each option shows what picking it does, in the zone chosen.
    expect(el.querySelectorAll('.date-style .example')[1]!.textContent).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC$/);
  });

  // U12 arrangement: language on a SettingsCard, MFA under a Security section.
  it('renders the language SettingsCard, a Security section, and the MFA component', () => {
    const { fixture } = make();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('app-settings-card')).not.toBeNull();
    expect(el.querySelectorAll('.lang-btn').length).toBe(3);
    expect(el.querySelector('.section-label')).not.toBeNull();
    expect(el.querySelector('app-mfa')).not.toBeNull();
  });
});

/**
 * Help explanations (F-47): the reader's own choice whether the explanations behind the "?" buttons start open, kept in this
 * browser. Three choices: Default (closed, unless the page Ythril is embedded in opens them), Start open, Start closed. Picking
 * one sets the one preference every toggle reads; Default removes the reader's choice so the host's value applies again.
 */
describe('PreferencesComponent — help explanations', () => {
  beforeEach(() => { TestBed.resetTestingModule(); localStorage.clear(); sessionStorage.clear(); });
  afterEach(() => { TestBed.resetTestingModule(); localStorage.clear(); sessionStorage.clear(); });

  const radios = (el: HTMLElement) => [...el.querySelectorAll<HTMLInputElement>('input[type=radio][name=help]')];

  it('offers three radios, default, shown and hidden, each labelled through the translate pipe', () => {
    const { fixture } = make();
    fixture.detectChanges();
    const rs = radios(fixture.nativeElement as HTMLElement);
    expect(rs.map(r => r.value)).toEqual(['default', 'shown', 'hidden']);
    // The spec's transloco echoes a missing key, so a label that went through the pipe reads as its key; a hard-coded one does not.
    const labels = rs.map(r => r.closest('label')?.textContent?.trim() ?? '');
    for (const l of labels) expect(l).toMatch(/^prefs\.help\.[\w.]+$/);
    expect(new Set(labels).size, 'each choice has its own words').toBe(3);
  });

  it('with no choice stored, Default is checked; a stored choice is checked', () => {
    let { fixture } = make();
    fixture.detectChanges();
    expect(radios(fixture.nativeElement).map(r => r.checked)).toEqual([true, false, false]);
    localStorage.setItem('ythril.help', 'hidden');
    ({ fixture } = make());
    fixture.detectChanges();
    expect(radios(fixture.nativeElement).map(r => r.checked)).toEqual([false, false, true]);
  });

  const hint = (el: HTMLElement) => el.querySelector('.help-groups .hint')?.textContent?.trim();

  it('under Default the hint names the host page\'s value when it gave one, and says what Default means once the reader chose', () => {
    sessionStorage.setItem('ythril.help.host', 'shown');
    const { fixture } = make();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const [def, shown] = radios(el);
    expect(hint(el), 'no reader choice and a host value: the hint names it').toBe('prefs.help.host.shown');

    shown!.click();
    fixture.detectChanges();
    expect(hint(el), 'the reader chose: the host\'s value no longer applies, so the default hint').toBe('prefs.help.default.hint');

    def!.click();
    fixture.detectChanges();
    expect(hint(el), 'back to Default: the host value again').toBe('prefs.help.host.shown');
  });

  it('with no host value the hint says what Default means', () => {
    const { fixture } = make();
    fixture.detectChanges();
    expect(hint(fixture.nativeElement)).toBe('prefs.help.default.hint');
  });

  it('every hint is tied to the radios it explains: aria-describedby names the hint\'s id', () => {
    const { fixture } = make();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const pairs: Array<[string, string]> = [['.help-mode', '.help-groups .hint'], ['.date-style', '.date-groups .hint'], ['.date-zone', '.date-groups .hint']];
    for (const [group, hintSel] of pairs) {
      const id = el.querySelector(hintSel)?.id;
      expect(id, `${hintSel} has an id`).toBeTruthy();
      expect(el.querySelector(group)?.getAttribute('aria-describedby'), `${group} points at its hint`).toBe(id);
    }
  });

  it('the radios follow a choice made in another tab', () => {
    const { fixture } = make();
    fixture.detectChanges();
    localStorage.setItem('ythril.help', 'hidden'); // what the other tab did
    window.dispatchEvent(new StorageEvent('storage', { key: 'ythril.help', newValue: 'hidden', storageArea: localStorage }));
    fixture.detectChanges();
    expect(radios(fixture.nativeElement).map(r => r.checked)).toEqual([false, false, true]);
  });

  it('picking Start open opens every toggle and keeps the choice; picking Default removes it', () => {
    const { fixture } = make();
    fixture.detectChanges();
    const help = TestBed.inject(HelpModeService);
    const [def, shown, hidden] = radios(fixture.nativeElement);
    expect(help.openByDefault()).toBe(false);

    shown!.click();
    fixture.detectChanges();
    expect(help.openByDefault()).toBe(true);
    expect(help.preference()).toBe('shown');
    expect(localStorage.getItem('ythril.help')).toBe('shown');

    hidden!.click();
    fixture.detectChanges();
    expect(help.openByDefault()).toBe(false);
    expect(localStorage.getItem('ythril.help')).toBe('hidden');

    def!.click();
    fixture.detectChanges();
    expect(help.preference()).toBeNull();
    expect(localStorage.getItem('ythril.help')).toBeNull();
  });
});
