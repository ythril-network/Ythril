/**
 * A glyph the stylesheet draws is not read out as part of the text beside it (final drive 2, G4).
 *
 * ## What went wrong
 *
 * A refused `disjointWith` select was described as "A record can't have both types. ✕ Person cannot be disjoint from Org…": the message's
 * mark is `.sch-msg.err::before { content: "\2715" }`, and generated content is part of an element's accessible name and description, so a
 * screen reader said the glyph aloud before every message. The mark is for the reader who cannot see the colour; it must not become noise for
 * the reader who cannot see at all.
 *
 * ## The rule
 *
 * Every non-empty `content` literal in a stylesheet the client writes carries an empty alternative, `content: "\2715" / ""`: the glyph is
 * still drawn, and the accessibility tree is given nothing for it. A stylesheet that must be read (the glyph IS the text) says so with a
 * reason in `READ_ALOUD`; none today. Derived over every tracked source, never from a list of files. Browsers that do not know the
 * alternative drop the declaration, so each site repeats the plain declaration first and the glyph is drawn everywhere.
 *
 * Not claimed: a glyph in markup is the template's business (`aria-hidden="true"` on its own element); an `attr()` or counter content has no
 * literal to read here.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import { CLIENT_ROOT, trackedAppSources } from './tracked-sources';
import { stripComments } from './strip-comments';

/** A source allowed to draw a glyph that is read aloud, with the reason. None today. */
const READ_ALOUD: Readonly<Record<string, string>> = {};

/** A `content: "<glyph>"` declaration (non-empty). The backslash of a CSS escape is doubled in a TS string. */
const CONTENT = /content\s*:\s*("[^"]+"|'[^']+')/g;
/** The declaration with its fallback: the plain one, then the same glyph with the empty alternative `/ ""`. */
const SILENT_PAIR = /content\s*:\s*("[^"]+"|'[^']+')\s*;\s*content\s*:\s*\1\s*\/\s*(?:""|'')/g;

/** The glyph declarations in a (comment-stripped) source that give the accessibility tree something to read. */
export function readAloudGlyphs(src: string): string[] {
  return [...src.replace(SILENT_PAIR, '').matchAll(CONTENT)].map(m => m[0]);
}

describe('a generated glyph is not read out (G4)', () => {
  it('finds a glyph that is read, and passes one with an empty alternative (a positive control: the scan reads what it claims to)', () => {
    expect(readAloudGlyphs('.a::before { content:"\\2715\\00a0"; }')).toEqual(['content:"\\2715\\00a0"']);
    expect(readAloudGlyphs(`.a::after { content:'▾'; }`)).toHaveLength(1);
    expect(readAloudGlyphs('.a::before { content:"\\2715\\00a0" / ""; }'), 'the alternative alone drops the glyph in a browser that does not know it').toHaveLength(1);
    expect(readAloudGlyphs('.a::before { content:"\\2715\\00a0"; content:"\\2715\\00a0" / ""; }')).toEqual([]);
    expect(readAloudGlyphs('.a::before { content:""; } .b::before { content: none; }')).toEqual([]);
  });

  const sources = trackedAppSources().map(file => ({ file, src: stripComments(readFileSync(resolve(CLIENT_ROOT, file), 'utf8')) }));

  it('reads the stylesheets (a floor: the declaration-mark glyphs are among them, drawn and silent)', () => {
    const glyphs = sources.flatMap(s => [...s.src.matchAll(CONTENT)]);
    expect(glyphs.length).toBeGreaterThanOrEqual(5);
    const marks = sources.find(s => s.file.endsWith('pages/settings/schema-styles.ts'))!.src;
    for (const code of ['2715', '26A0', '2713', '2139']) {
      expect(marks, `the mark ${code} is still drawn (the plain declaration), then silent (the same with the empty alternative)`)
        .toContain(`content:"\\\\${code}\\\\00a0"; content:"\\\\${code}\\\\00a0" / "";`);
    }
  });

  it('no stylesheet draws a glyph the accessibility tree reads', () => {
    const offenders = sources.filter(s => !(s.file in READ_ALOUD)).flatMap(s => readAloudGlyphs(s.src).map(d => `${s.file}: ${d}`));
    expect(offenders, 'give each content literal an empty alternative, `content: "x" / ""`, after the plain declaration').toEqual([]);
  });
});
