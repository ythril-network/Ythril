/**
 * The webhook editor asks before leaving while its form differs from what it opened with (Q-701; the editor holds its own draft since
 * Q-149 moved it out of the page).
 *
 * The editor registers its draft, so a sidebar click or a reload asks; its own close (X, Escape, Cancel) asking first is held in
 * settings-dialogs.dismiss.spec.ts (Q-713).
 */
import { TestBed } from '@angular/core/testing';
import { describe, it, expect } from 'vitest';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { WebhookEditorComponent } from './webhook-editor.component';
import type { WebhookCatalogue, WebhookSubscription } from '../../core/webhook.types';
import { UnsavedEdits } from '../../core/unsaved-edits';

const CATALOGUE: WebhookCatalogue = {
  groups: [{ id: 'crud', label: 'CRUD' }],
  events: [
    { id: 'file.created', group: 'crud', displayName: 'File written', description: 'd', kind: 'for_the_record', scope: 'space' },
    { id: 'file.deleted', group: 'crud', displayName: 'File deleted', description: 'd', kind: 'for_the_record', scope: 'space' },
  ],
};
const hook = (over: Partial<WebhookSubscription> = {}): WebhookSubscription => ({
  id: 'w1', url: 'https://x.example.com/h', spaces: [], events: [], enabled: true,
  createdAt: '', updatedAt: '', status: 'active', consecutiveFailures: 0, ...over,
});

function open(webhook: WebhookSubscription | null) {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({ imports: [WebhookEditorComponent, getTranslocoModule()] });
  const fixture = TestBed.createComponent(WebhookEditorComponent);
  fixture.componentRef.setInput('catalogue', CATALOGUE);
  fixture.componentRef.setInput('webhook', webhook);
  fixture.detectChanges();
  const el = fixture.nativeElement as HTMLElement;
  const type = (testId: string, value: string) => {
    const input = el.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`)!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  };
  const tick = (event: string) => { el.querySelector<HTMLInputElement>(`input[data-event="${event}"]`)!.click(); fixture.detectChanges(); };
  return { fixture, type, tick, edits: TestBed.inject(UnsavedEdits) };
}

describe('the webhook editor holds its draft (Q-701)', () => {
  it('a freshly opened create dialog is clean', () => {
    expect(open(null).edits.any()).toBe(false);
  });

  it('a typed url in the create dialog is held, and released when the editor closes', () => {
    const { fixture, type, edits } = open(null);
    type('webhook-url', 'https://hook.example.com/x');
    expect(edits.any()).toBe(true);
    fixture.destroy();
    expect(edits.any()).toBe(false);
  });

  it('an unticked event is held', () => {
    const { tick, edits } = open(null);
    tick('file.created');
    expect(edits.any()).toBe(true);
  });

  it('an edit dialog is clean until a field changes', () => {
    const { type, edits } = open(hook());
    expect(edits.any()).toBe(false);
    type('webhook-secret', 'a-new-secret');
    expect(edits.any()).toBe(true);
  });
});
