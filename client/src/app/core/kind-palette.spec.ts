/**
 * The kind colours of the Graph tab's cloud repeat the CSS tokens (bundle-443, design D-F5 and the testing note on the palette). WebGL cannot read
 * a CSS variable, so `KIND_HEX` in `kind-palette.ts` repeats the three `--kind-*` tokens of `styles.scss`; a kind is one colour in every view of the
 * app, and this fails when the two differ. The expected colours are read from the stylesheet here, never copied into the case.
 * It sits beside `graph-cloud-palette.spec.ts`, which does the same for the ten type colours.
 *
 * `KIND_HEX` is indexed by the kind's index in `RECORD_KINDS`, as the r2 mockup holds it: the entity entry is null (an entity is coloured by its
 * type), the others are `#rrggbb`.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { KIND_HEX } from './graph-cloud/kind-palette';
import { RECORD_KINDS } from './graph-cloud/record-kinds';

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

  it('is the only place outside the stylesheet that spells a kind colour: every other source reads the token or KIND_HEX', () => {
    // a kind colour that is also a type colour (#3fb950 is --graph-type-3) is left out: the type palette spells it as a type's
    const typeHexes = new Set((css.match(/--graph-type-\d+:\s*#[0-9a-f]{6}/gi) ?? []).map((t) => t.slice(-7).toLowerCase()));
    const own = KIND_HEX.filter((h): h is string => h !== null).map((h) => h.toLowerCase()).filter((h) => !typeHexes.has(h));
    expect(own.length, 'kind colours of their own to look for').toBeGreaterThan(0);
    const spelled: string[] = [];
    for (const entry of readdirSync('src/app', { recursive: true, encoding: 'utf8' })) {
      const file = entry.replace(/\\/g, '/');
      if (!/\.(ts|html|scss)$/.test(file) || /\.spec\.ts$/.test(file) || file === 'core/graph-cloud/kind-palette.ts') continue;
      const text = readFileSync(`src/app/${file}`, 'utf8').toLowerCase();
      for (const hex of own) if (text.includes(hex)) spelled.push(`${file}: ${hex}`);
    }
    expect(spelled, 'use var(--kind-*) or KIND_HEX instead').toEqual([]);
  });

  it('gives the three kinds three different colours', () => {
    const kinds = KIND_HEX.filter((h): h is string => h !== null).map((h) => h.toLowerCase());
    expect(kinds).toHaveLength(RECORD_KINDS.length - 1);
    expect(new Set(kinds).size).toBe(kinds.length);
  });
});
