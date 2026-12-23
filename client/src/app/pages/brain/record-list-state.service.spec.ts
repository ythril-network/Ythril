import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach } from 'vitest';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { RecordListState } from './record-list-state.service';

/** Built through the injector: `failLoad` words a refusal, so the state holds the translation service. */
function state(): RecordListState {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({ imports: [getTranslocoModule()], providers: [RecordListState] });
  return TestBed.inject(RecordListState);
}

describe('RecordListState', () => {
  beforeEach(() => TestBed.resetTestingModule());

  it('starts idle', () => {
    const s = state();
    expect(s.loading()).toBe(false);
    expect(s.loadError()).toBeNull();
    expect(s.confirmDeleteId()).toBe('');
    expect(s.deleteError()).toBe('');
  });
});
