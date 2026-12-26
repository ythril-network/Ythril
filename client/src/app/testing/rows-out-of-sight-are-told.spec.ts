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
 *
 * Nor does a style ask for the size of a container (a length in container units, `@container`), the second thing that looks free on such a list:
 * the browser then lays the whole page out before it answers any question of style, such as the one it asks itself when a button that holds the
 * focus is taken away. With 2,000 items on the page that was a third of a second. An observer that tells the size costs nothing of this.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CLIENT_ROOT, trackedAppSources } from './tracked-sources';
import { stripComments } from './strip-comments';

/** Each place in a source, its comments aside, that leaves content out of what the browser renders. */
const leftOut = (src: string): string[] => [...stripComments(src).matchAll(/content-?visibility[^;`'"\n]*/gi)].map((m) => m[0].trim());
/** Each place in a source, its comments aside, whose style depends on the size of a container. */
const sizedByContainer = (src: string): string[] => [...stripComments(src).matchAll(/\d(?:cqw|cqh|cqi|cqb|cqmin|cqmax)\b|@container\b/gi)].map((m) => m[0]);
const sourcesOfTheClient = (): { file: string; src: string }[] =>
  [...trackedAppSources(), 'src/styles.scss', 'src/index.html'].map((file) => ({ file, src: readFileSync(resolve(CLIENT_ROOT, file), 'utf8') }));

describe('what is out of sight is still told to a screen reader', () => {
  it('finds the property in a sheet, a binding and a script, and not in a comment (a positive control)', () => {
    expect(leftOut('li { content-visibility: auto; contain-intrinsic-size: auto 20px; }')).toEqual(['content-visibility: auto']);
    expect(leftOut('<li [style.content-visibility]="how()"></li>')).toHaveLength(1);
    expect(leftOut('row.style.contentVisibility = how;')).toHaveLength(1);
    expect(leftOut('/* no content-visibility here */ li { padding: 0; } // nor contentVisibility')).toEqual([]);
  });

  it('no source of the client uses it', () => {
    const sources = sourcesOfTheClient();
    expect(sources.filter((s) => /\bstyles: \[/.test(s.src)).length, 'premise: the components\' sheets are among the sources read').toBeGreaterThan(50);
    expect(sources.flatMap((s) => leftOut(s.src).map((d) => `${s.file}: ${d}`)), 'fill the list a part at a time instead (data-model/one-a-turn.ts)').toEqual([]);
  });

  it('no style of the client depends on the size of a container', () => {
    expect(sizedByContainer('a { max-height: calc(100cqh - 2px); width: 1.5cqmin; } @container box (width > 1px) { a { top: 0; } }'), 'a positive control').toEqual(['0cqh', '5cqmin', '@container']);
    expect(sizedByContainer('/* 100cqh */ a { height: 100vh; } .container { top: 0; }')).toEqual([]);
    expect(sourcesOfTheClient().flatMap((s) => sizedByContainer(s.src).map((d) => `${s.file}: ${d}`)), 'let an observer tell the size instead (data-model/sr-list.component.ts)').toEqual([]);
  });
});
