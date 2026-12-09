/**
 * One navigation asks "Discard unsaved changes?" once, however deep the page it leaves is nested (final drive 2, G3).
 *
 * The drive opened "Show them in Brain" from the settings dialog on `/settings/spaces`, with a draft held, and two guard dialogs stacked.
 * `/settings/spaces` is a page (`SpacesComponent`) inside a page (`SettingsComponent`); `guardEveryPage` put the guard on every route that
 * loads a component, so leaving for `/brain` deactivated both routes and each ran the same question. The router asks per route, the draft is
 * the app's, so a nested page asked as many times as it had levels.
 */
import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router, RouterOutlet } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ConfirmDialogService } from './confirm-dialog.service';
import { getTranslocoModule } from '../testing/transloco-testing';
import { guardEveryPage, holdUnsavedEdits } from './unsaved-edits';

const draft = signal('');

@Component({ selector: 'spec-outer', imports: [RouterOutlet], template: '<router-outlet />' })
class Outer {}
@Component({ selector: 'spec-inner', template: 'inner' })
class Inner { constructor() { holdUnsavedEdits(() => draft() !== ''); } }
@Component({ selector: 'spec-elsewhere', template: 'elsewhere' })
class Elsewhere {}

describe('one navigation asks the discard question once (G3)', () => {
  let confirm: ReturnType<typeof vi.fn>;
  let harness: RouterTestingHarness;

  beforeEach(async () => {
    draft.set('');
    confirm = vi.fn().mockResolvedValue(true);
    TestBed.configureTestingModule({
      imports: [getTranslocoModule()],
      providers: [
        { provide: ConfirmDialogService, useValue: { confirm } },
        provideRouter(guardEveryPage([
          { path: 'settings', component: Outer, children: [
            { path: 'spaces', component: Inner },
            { path: 'tokens', component: Elsewhere },
          ] },
          { path: 'brain', component: Elsewhere },
        ])),
      ],
    });
    harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/settings/spaces');
  });

  it('leaving a nested page for another top-level page with a draft asks once', async () => {
    draft.set('typed');
    await harness.navigateByUrl('/brain');
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(TestBed.inject(Router).url).toBe('/brain');
  });

  it('a declined answer keeps the page, and asks once', async () => {
    draft.set('typed');
    confirm.mockResolvedValue(false);
    await harness.navigateByUrl('/brain');
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(TestBed.inject(Router).url).toBe('/settings/spaces');
  });

  it('a sibling inside the same parent asks once, and a clean page asks nothing', async () => {
    draft.set('typed');
    await harness.navigateByUrl('/settings/tokens');
    expect(confirm).toHaveBeenCalledTimes(1);
    draft.set('');
    await harness.navigateByUrl('/brain');
    expect(confirm).toHaveBeenCalledTimes(1);
  });
});
