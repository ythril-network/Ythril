/**
 * The Data model scene's help words (Q-1118: D5 as amended by V5, and the note after mockup round 6 that removed the routing hairline).
 *
 * Each case is a rule of the design, in en, de and pl alike:
 * - the boxes are drawn on a canvas, so the keyboard reaches a box through the list: the scene's keys (its aria-label, sceneKeys) and the camera
 *   help (cameraHelp) name the list by its label (brain.dataModel.list.label in the same language), instead of Tab moving between the boxes;
 * - the routing help (routingHelp) describes the pulse of the picked box's lines, not the thin line at the foot of the view, which is gone.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const LANGS = ['en', 'de', 'pl'] as const;
const words = (lang: string): Record<string, string> =>
  JSON.parse(readFileSync(`${process.cwd()}/public/assets/i18n/${lang}.json`, 'utf8')) as Record<string, string>;

/** The words each language used for the hairline, and the stem of its word for the pulse. */
const HAIRLINE: Record<(typeof LANGS)[number], RegExp> = { en: /thin line|foot of the view/i, de: /dünne Linie|unteren Rand/i, pl: /cienka linia|u dołu widoku/i };
const PULSE: Record<(typeof LANGS)[number], RegExp> = { en: /puls/i, de: /puls/i, pl: /puls/i };

describe('the scene\'s help names the keyboard list (D5, V5)', () => {
  for (const lang of LANGS) {
    it(`${lang}: the scene's keys and the camera help name the list by its label`, () => {
      const w = words(lang), label = w['brain.dataModel.list.label'];
      expect(label, `${lang}: the list has no label`).toBeTruthy();
      expect(w['brain.dataModel.sceneKeys'], `${lang}: the scene's keys do not name the keyboard list "${label}"`).toContain(label);
      expect(w['brain.dataModel.cameraHelp'], `${lang}: the camera help does not name the keyboard list "${label}"`).toContain(label);
    });
  }
});

describe('the routing help describes the pulse, not the hairline (note after round 6)', () => {
  for (const lang of LANGS) {
    it(`${lang}: routingHelp describes the pulse and not the thin line at the foot of the view`, () => {
      const help = words(lang)['brain.dataModel.routingHelp'];
      expect(help, `${lang}: there is no routing help`).toBeTruthy();
      expect(help, `${lang}: the routing help still describes the thin line at the foot of the view`).not.toMatch(HAIRLINE[lang]);
      expect(help, `${lang}: the routing help does not describe the pulse of the picked box's lines`).toMatch(PULSE[lang]);
    });
  }
});
