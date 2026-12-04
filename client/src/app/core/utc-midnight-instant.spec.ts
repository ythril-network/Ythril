/**
 * `utcMidnightInstantOf`: the instant a date input's value means, and the one place both token dialogs ask for it (Q-122).
 *
 * The create dialog and the rights dialog each wrote `new Date(value).toISOString()`; a second site is where a helper
 * is extracted. The sources are read so a third copy, or a return to the old spelling, fails here.
 *
 * Run: npx vitest run src/app/core/utc-midnight-instant.spec.ts
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import { utcMidnightInstantOf } from './utc-midnight-instant';

const SETTINGS = resolve(__dirname, '../pages/settings');

describe('utcMidnightInstantOf', () => {
  it('is the UTC midnight of the picked date, in every time zone', () => {
    expect(utcMidnightInstantOf('2028-01-31')).toBe('2028-01-31T00:00:00.000Z');
    expect(utcMidnightInstantOf('2027-12-31')).toBe('2027-12-31T00:00:00.000Z');
  });

  it('throws on a value that is no date, rather than answering an empty or an invalid instant', () => {
    expect(() => utcMidnightInstantOf('not-a-date')).toThrow();
  });

  it.each(['token-create-dialog.component.ts', 'token-rights-dialog.component.ts'])('%s asks the helper and does not spell the conversion itself', file => {
    const src = readFileSync(resolve(SETTINGS, file), 'utf8');
    expect(src, 'imports the helper').toContain('utcMidnightInstantOf');
    expect(src, 'a hand-written date input conversion').not.toMatch(/new Date\(this\.(newExpiry|draftExpiry)\)\.toISOString\(\)/);
  });
});
