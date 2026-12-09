/**
 * The kind colours of the Graph tab's cloud repeat the CSS tokens (bundle-443, design D-F5 and the testing note on the palette). WebGL cannot read
 * a CSS variable, so `KIND_HEX` in `kind-palette.ts` repeats the three `--kind-*` tokens of `styles.scss`; a kind is one colour in every view of the
 * app, and this fails when the two differ. The expected colours are read from the stylesheet here, never copied into the case.
 * It sits beside `graph-cloud-palette.spec.ts`, which does the same for the ten type colours.
 *
 * `KIND_HEX` is indexed by the kind's index in `RECORD_KINDS`, as the r2 mockup holds it: the entity entry is null (an entity is coloured by its
 * type), the others are `#rrggbb`.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { KIND_HEX } from './kind-palette';
import { RECORD_KINDS } from './record-kinds';

/** The token of each non-entity kind, by the kind's index in `RECORD_KINDS`: `--kind-facts`, `--kind-chrono`, `--kind-files`. */
const TOKEN = ['', '--kind-facts', '--kind-chrono', '--kind-files'];

const tokenHex = (css: string, token: string): string | undefined =>
  new RegExp(`${token}:\\s*(#[0-9a-f]{6})\\b`, 'i').exec(css)?.[1].toLowerCase();

describe('the kind palette repeats the CSS', () => {
  const css = readFileSync('src/styles.scss', 'utf8');

  it('holds one entry per kind, and none for the entity, which its type colours', () => {
    expect(KIND_HEX).toHaveLength(RECORD_KINDS.length);
    expect(KIND_HEX[0]).toBeNull();
  });

  it('is the --kind-facts, --kind-chrono and --kind-files tokens of styles.scss, kind by kind', () => {
    for (let k = 1; k < RECORD_KINDS.length; k++) {
      const wanted = tokenHex(css, TOKEN[k]);
      expect(wanted, `${TOKEN[k]} is a #rrggbb colour in styles.scss`).toBeDefined();
      expect(KIND_HEX[k]?.toLowerCase(), `${RECORD_KINDS[k]} is ${TOKEN[k]}`).toBe(wanted);
    }
  });

  it('gives the three kinds three different colours', () => {
    const kinds = KIND_HEX.filter((h): h is string => h !== null).map((h) => h.toLowerCase());
    expect(kinds).toHaveLength(RECORD_KINDS.length - 1);
    expect(new Set(kinds).size).toBe(kinds.length);
  });
});
