/**
 * A space that a member of its network does not carry reads `incomplete`, in the warn colour, on the space chip and on the Overview's Networks pill
 * (Q-1123 U1).
 *
 * ## Why
 *
 * Once a member's decline of a space it does not carry stops failing the member, the space would read idle and green on the chip and the pill:
 * both degrade only on a failure counter of 3 or more (`spaces/network-status.ts`), and the counter now resets. The server reports a per-space
 * state `incomplete` for a space a member declined as `not-carried` or `waiting`; this spec holds what the client makes of it:
 *
 * - the Overview pill's status is `incomplete` and its colour `warn` (never `ok`, never the `error` of a failing peer);
 * - the pill and the chip say it in words, in en, de and pl (`brain.overview.net.incomplete`, `brain.spaceChip.network.incomplete`), never a raw key;
 * - the chip's `net-incomplete` class is given the warning colour, beside the other states' classes.
 *
 * Red at d03b04db8: the variant of an unknown status is `ok`, no `incomplete` key exists in any language, and no style names `net-incomplete`.
 */
import { signal } from '@angular/core';
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import type { Space } from '../../core/api.types';
import { dictionary, LOCALES } from '../../testing/i18n-dictionary';
import { networkStatusOf, networkVariantOf } from './overview-network-status';
import { networkChipTitle } from './space-chip';

/** A space whose network status is `incomplete`, as the server sends it (cast: the client's union is the change's to widen). */
const incomplete = { id: 'team-notes', label: 'team-notes', networkStatus: 'incomplete', networks: [{ id: 'n1', label: 'shared network', type: 'club' }] } as unknown as Space;

describe('a space a member does not carry reads incomplete, in the warn colour (Q-1123 U1)', () => {
  it('the Overview pill: status incomplete, colour warn', () => {
    const space = signal(incomplete);
    expect(networkStatusOf(space)()).toBe('incomplete');
    expect(networkVariantOf(space)(), 'a space that never reaches a member read as healthy (ok) or as a failing peer (error)').toBe('warn');
  });

  for (const locale of LOCALES) {
    it(`${locale}: the pill and the chip say incomplete in words`, () => {
      const dict = dictionary(locale);
      const pill = dict['brain.overview.net.incomplete'];
      const chip = dict['brain.spaceChip.network.incomplete'];
      expect(pill, `brain.overview.net.incomplete is missing in ${locale}.json`).toBeTruthy();
      expect(chip, `brain.spaceChip.network.incomplete is missing in ${locale}.json`).toBeTruthy();
      const title = networkChipTitle(incomplete, (key) => dict[key] ?? key);
      expect(title).toContain(chip);
      expect(title).toContain('shared network');
      expect(title).not.toContain('brain.spaceChip');
    });
  }

  it('the words are translated, not the English sentence copied', () => {
    const en = dictionary('en');
    for (const locale of ['de', 'pl'] as const) {
      expect(dictionary(locale)['brain.spaceChip.network.incomplete'], locale).not.toBe(en['brain.spaceChip.network.incomplete']);
      expect(dictionary(locale)['brain.overview.net.incomplete'], locale).not.toBe(en['brain.overview.net.incomplete']);
    }
  });

  it('the chip\'s net-incomplete class is given the warning colour', () => {
    const src = readFileSync('src/app/pages/brain/brain.component.ts', 'utf8');
    expect(src, 'no style gives the chip\'s incomplete state a colour: it shows uncoloured, as idle does').toMatch(/\.net-incomplete[^{}]*\{[^}]*var\(--warning\)/);
  });
});
