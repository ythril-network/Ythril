/**
 * What is out of sight on a page is still told to a screen reader (Q-1121).
 *
 * ## What went wrong
 *
 * The long lists of the Data model tab left out the rows nobody sees, by `content-visibility: auto`: the browser then lays out only what is in
 * view, and a list of thousands of rows opens at once. Tab and the browser's search reach such a row all the same, so the lists looked right. But
 * the browser tells a screen reader nothing of a row it leaves out: of a list of thousands it told the few rows in view, and of a list that is
 * visually hidden for the keyboard none at all.
 *
 * ## The rule
 *
 * No style of the client uses `content-visibility`, in a sheet, a binding or a script. A list that is too long for one turn of the page is filled
 * a part at a time (`data-model/one-a-turn.ts`): every row is there in the end, for every reader. Read over every tracked source.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CLIENT_ROOT, trackedAppSources } from './tracked-sources';
import { stripComments } from './strip-comments';

/** Each place in a source, its comments aside, that leaves content out of what the browser renders. */
const leftOut = (src: string): string[] => [...stripComments(src).matchAll(/content-?visibility[^;`'"\n]*/gi)].map((m) => m[0].trim());

describe('what is out of sight is still told to a screen reader', () => {
  it('finds the property in a sheet, a binding and a script, and not in a comment (a positive control)', () => {
    expect(leftOut('li { content-visibility: auto; contain-intrinsic-size: auto 20px; }')).toEqual(['content-visibility: auto']);
    expect(leftOut('<li [style.content-visibility]="how()"></li>')).toHaveLength(1);
    expect(leftOut('row.style.contentVisibility = how;')).toHaveLength(1);
    expect(leftOut('/* no content-visibility here */ li { padding: 0; } // nor contentVisibility')).toEqual([]);
  });

  it('no source of the client uses it', () => {
    const sources = [...trackedAppSources(), 'src/styles.scss', 'src/index.html'].map((file) => ({ file, src: readFileSync(resolve(CLIENT_ROOT, file), 'utf8') }));
    expect(sources.filter((s) => /\bstyles: \[/.test(s.src)).length, 'premise: the components\' sheets are among the sources read').toBeGreaterThan(50);
    expect(sources.flatMap((s) => leftOut(s.src).map((d) => `${s.file}: ${d}`)), 'fill the list a part at a time instead (data-model/one-a-turn.ts)').toEqual([]);
  });
});
