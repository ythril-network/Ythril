/**
 * A token's expiry, edited on the token (Q-122).
 *
 * ## What this is about
 *
 * The expiry could be set only while minting, so extending or ending a token's life meant revoking it and minting a
 * replacement, rotating a secret every client holds. The server now takes `expiresAt` on PATCH (an ISO datetime, or
 * `null` for never); this is the client half. The decisions held here:
 *
 *  1. **Prefilled with the stored expiry**, as the date the create form would have sent; a token that never expires opens
 *     with "never" ticked and an empty date.
 *  2. **"Never" sends `null`**, the only way to say "no expiry" again.
 *  3. **A picked date sends the ISO value create sends for it** (`new Date('YYYY-MM-DD').toISOString()`).
 *  4. **Only a change is sent**: an untouched expiry is absent from the body, so a stored time of day is not rewritten to midnight.
 *  5. **The unsaved-edits guard counts a changed expiry**, so closing after changing only the date asks first.
 *  6. **A past date is refused**: the input's `min` is tomorrow (a picked date is its UTC midnight, so today is past), and the server's past-date refusal (the edit refuses one; revoke ends
 *     a token now) is shown verbatim with the dialog left open.
 *
 * Run: npx vitest run src/app/pages/settings/token-editor-expiry.spec.ts
 */
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { of, throwError } from 'rxjs';
import { AuthApi } from '../../core/auth-api.service';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { TokenRightsDialogComponent } from './token-rights-dialog.component';

const RIGHTS = { instanceAdmin: false, createSpaces: false, floor: null, perSpace: {} };

function make(token: Record<string, unknown>) {
  const updateSpy = vi.fn().mockReturnValue(of({ token: { id: 't1', name: 'CI', ...token } }));
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [TokenRightsDialogComponent, getTranslocoModule()],
    providers: [{ provide: AuthApi, useValue: { updateToken: updateSpy } as any }],
  });
  const fixture = TestBed.createComponent(TokenRightsDialogComponent);
  fixture.componentRef.setInput('token', { id: 't1', name: 'CI', rights: RIGHTS, ...token });
  fixture.componentRef.setInput('availableSpaces', []);
  fixture.detectChanges();
  return { fixture, c: fixture.componentInstance as any, updateSpy };
}

const dateInput = (fixture: any) => fixture.nativeElement.querySelector('#tokenExpiry') as HTMLInputElement;
const neverBox = (fixture: any) => fixture.nativeElement.querySelector('#tokenExpiryNever') as HTMLInputElement;

/** Type a date into the real input, the way an operator does. */
async function pickDate(fixture: any, value: string): Promise<void> {
  await fixture.whenStable();
  const input = dateInput(fixture);
  input.value = value;
  input.dispatchEvent(new Event('input'));
  fixture.detectChanges();
  await fixture.whenStable();
}

async function toggleNever(fixture: any, on: boolean): Promise<void> {
  await fixture.whenStable();
  const box = neverBox(fixture);
  box.checked = on;
  box.dispatchEvent(new Event('change'));
  fixture.detectChanges();
  await fixture.whenStable();
}

const sentBody = (spy: ReturnType<typeof vi.fn>) => spy.mock.calls[0][1] as { expiresAt?: string | null };

describe('the token editor: expiry', () => {
  beforeEach(() => TestBed.resetTestingModule());

  it('opens prefilled with the stored expiry, "never" unticked', async () => {
    const { fixture } = make({ expiresAt: '2027-03-15T00:00:00.000Z' });
    await fixture.whenStable();
    expect(dateInput(fixture)).toBeTruthy();
    expect(dateInput(fixture).value).toBe('2027-03-15');
    expect(neverBox(fixture).checked).toBe(false);
  });

  it('opens with "never" ticked and no date for a token that never expires', async () => {
    const { fixture } = make({ expiresAt: null });
    await fixture.whenStable();
    expect(neverBox(fixture)).toBeTruthy();
    expect(neverBox(fixture).checked).toBe(true);
    expect(dateInput(fixture).value).toBe('');
  });

  it('"never" sends null', async () => {
    const { fixture, c, updateSpy } = make({ expiresAt: '2027-03-15T00:00:00.000Z' });
    await toggleNever(fixture, true);
    c.save();
    expect('expiresAt' in sentBody(updateSpy)).toBe(true);
    expect(sentBody(updateSpy).expiresAt).toBeNull();
  });

  it('a picked date sends that date\'s ISO value', async () => {
    const { fixture, c, updateSpy } = make({ expiresAt: '2027-03-15T00:00:00.000Z' });
    await pickDate(fixture, '2028-01-31');
    c.save();
    expect(sentBody(updateSpy).expiresAt).toBe(new Date('2028-01-31').toISOString());
  });

  it('a date picked for a token that never expired sends that date', async () => {
    const { fixture, c, updateSpy } = make({ expiresAt: null });
    await toggleNever(fixture, false);
    await pickDate(fixture, '2028-01-31');
    c.save();
    expect(sentBody(updateSpy).expiresAt).toBe('2028-01-31T00:00:00.000Z');
  });

  it('an untouched expiry is not sent, even with a time of day stored', () => {
    const { c, updateSpy } = make({ expiresAt: '2027-03-15T17:45:00.000Z' });
    c.save();
    expect('expiresAt' in sentBody(updateSpy)).toBe(false);
  });

  it('the date input refuses a past date: its min is tomorrow, since a picked date is sent as its UTC midnight', async () => {
    const { fixture } = make({ expiresAt: '2027-03-15T00:00:00.000Z' });
    await fixture.whenStable();
    const oneDayMs = 24 * 60 * 60 * 1000;
    const tomorrow = new Date(Date.now() + oneDayMs).toISOString().slice(0, 'YYYY-MM-DD'.length);
    expect(dateInput(fixture).getAttribute('min')).toBe(tomorrow);
  });

  it('the date input is described by the expiry hint, so a screen reader reads the hint with the field', async () => {
    const { fixture } = make({ expiresAt: '2027-03-15T00:00:00.000Z' });
    await fixture.whenStable();
    const id = dateInput(fixture).getAttribute('aria-describedby');
    expect(id, 'aria-describedby on the date input').toBeTruthy();
    const hint = fixture.nativeElement.querySelector(`#${id}`) as HTMLElement | null;
    expect(hint, 'the id names an element of the dialog').not.toBeNull();
    expect(hint!.textContent, 'and that element is the expiry hint').toContain('tokens.edit.expiresHint');
  });

  it('the server\'s past-date refusal is shown verbatim and the dialog stays open', async () => {
    const text = 'expiresAt: is in the past; an edit cannot end a token now, revoke it instead';
    const updateSpy = vi.fn().mockReturnValue(throwError(() => ({ status: 400, error: { error: text } })));
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [TokenRightsDialogComponent, getTranslocoModule()],
      providers: [{ provide: AuthApi, useValue: { updateToken: updateSpy } as any }],
    });
    const fixture = TestBed.createComponent(TokenRightsDialogComponent);
    fixture.componentRef.setInput('token', { id: 't1', name: 'CI', rights: RIGHTS, expiresAt: '2027-03-15T00:00:00.000Z' });
    fixture.componentRef.setInput('availableSpaces', []);
    fixture.detectChanges();
    const c = fixture.componentInstance as any;
    const closed: unknown[] = [];
    c.close.subscribe(() => closed.push(1));
    await pickDate(fixture, '2001-01-01');
    c.save();
    fixture.detectChanges();
    expect(updateSpy.mock.calls[0][1].expiresAt).toBe('2001-01-01T00:00:00.000Z');
    expect(fixture.nativeElement.querySelector('.form-error')?.textContent).toContain(text);
    expect(closed).toHaveLength(0);
  });

  it('the unsaved-edits guard counts a changed expiry', async () => {
    const { fixture, c } = make({ expiresAt: '2027-03-15T00:00:00.000Z' });
    await fixture.whenStable();
    expect(c.held.dirty()).toBe(false);
    await pickDate(fixture, '2028-01-31');
    expect(c.held.dirty()).toBe(true);
  });
});
