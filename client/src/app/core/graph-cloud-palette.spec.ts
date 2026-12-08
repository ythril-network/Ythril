/**
 * The cloud renderer's type palette repeats the ten `--graph-type-N` colours of `styles.scss` (WebGL cannot read a CSS variable). A type is
 * one colour in every view of the app, so this fails when the two differ.
 * It sits beside the layout cache's wiring, not in `graph-cloud/`, whose files import nothing of the file system.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TYPE_PALETTE } from './graph-cloud/renderer';

const hexes = (text: string): string[] => text.match(/#[0-9a-f]{6}/gi)?.map((h) => h.toLowerCase()) ?? [];

describe('the renderer palette repeats the CSS', () => {
  it('is the ten --graph-type colours of styles.scss, in order', () => {
    const css = readFileSync('src/styles.scss', 'utf8').split('\n').filter((l) => /--graph-type-\d+:/.test(l)).join('\n');
    expect(hexes(css)).toHaveLength(TYPE_PALETTE.length);
    expect([...TYPE_PALETTE]).toEqual(hexes(css));
  });
});
