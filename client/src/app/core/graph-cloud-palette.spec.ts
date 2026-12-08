/**
 * The cloud renderer's type palette repeats two others (WebGL cannot read a CSS variable): the ten `--graph-type-N` colours of `styles.scss` and
 * the cytoscape view's `DEFAULT_TYPE_COLORS`. A type is one colour in every view of the app, so this fails when any of the three differs.
 * It sits beside the layout cache's wiring, not in `graph-cloud/`, whose files import nothing of the file system.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TYPE_PALETTE } from './graph-cloud/renderer';

const hexes = (text: string): string[] => text.match(/#[0-9a-f]{6}/gi)?.map((h) => h.toLowerCase()) ?? [];

describe('the renderer palette repeats the CSS and the cytoscape view\'s', () => {
  it('is the ten --graph-type colours of styles.scss, in order', () => {
    const css = readFileSync('src/styles.scss', 'utf8').split('\n').filter((l) => /--graph-type-\d+:/.test(l)).join('\n');
    expect(hexes(css)).toHaveLength(TYPE_PALETTE.length);
    expect([...TYPE_PALETTE]).toEqual(hexes(css));
  });

  it('is the cytoscape view\'s default type colours, in order', () => {
    const source = readFileSync('src/app/pages/graph/graph-cytoscape.ts', 'utf8');
    const list = /DEFAULT_TYPE_COLORS = \[([^\]]*)\]/.exec(source)?.[1] ?? '';
    expect([...TYPE_PALETTE]).toEqual(hexes(list));
  });
});
