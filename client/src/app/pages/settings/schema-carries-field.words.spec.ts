/**
 * The words the carries field and the unit-change lines say in each language (bundle-392, drive D6 / lens sweep A S-A1, and the "could not count" row).
 *
 * ## The rule
 *
 * - A stored quantity's usual unit CAN be changed (the save stamps the old unit onto the values, Q-1002); only the kind of mark (a quantity
 *   to languages, or none) is fixed. The line under a locked choice says "changed to another kind", never "cannot be changed yet", in en, de and pl.
 * - A count the server could not make says so: "Could not count ...", never a number and never "none", in en, de and pl.
 *
 * ## Seen red
 *
 * Red on 96f9e3273: `spaces.schema.carries.fixed` still reads "The mark cannot be removed or changed yet" (and its de and pl twins), and
 * `spaces.schema.unitChange.leavesBoundsUnknown` does not exist.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const words = (lang: string): Record<string, string> =>
  JSON.parse(readFileSync(resolve(__dirname, `../../../../public/assets/i18n/${lang}.json`), 'utf8')) as Record<string, string>;

const FIXED = {
  en: 'The mark cannot be removed or changed to another kind yet: values stored under it would lose their meaning.',
  de: 'Die Markierung kann noch nicht entfernt oder in eine andere Art geändert werden: Gespeicherte Werte würden ihre Bedeutung verlieren.',
  pl: 'Oznaczenia nie można jeszcze usunąć ani zmienić na inny rodzaj: zapisane wartości straciłyby znaczenie.',
} as const;

const UNKNOWN = {
  en: 'Could not count how many {{type}} records now lie outside the bounds of {{property}}, read in {{unit}}; they are kept as they are.',
  de: 'Es konnte nicht gezählt werden, wie viele Datensätze des Typs {{type}} jetzt außerhalb der Grenzen von {{property}} liegen, gelesen in {{unit}}; sie bleiben, wie sie sind.',
  pl: 'Nie udało się policzyć, ile rekordów typu {{type}} leży teraz poza granicami {{property}}, odczytanych w {{unit}}; zostają bez zmian.',
} as const;

describe('the carries field and unit-change words', () => {
  for (const lang of ['en', 'de', 'pl'] as const) {
    it(`${lang}: a locked mark says the KIND cannot change yet, not the unit`, () => {
      expect(words(lang)['spaces.schema.carries.fixed']).toBe(FIXED[lang]);
    });

    it(`${lang}: a count that could not be made is worded "could not count"`, () => {
      expect(words(lang)['spaces.schema.unitChange.leavesBoundsUnknown']).toBe(UNKNOWN[lang]);
    });
  }
});
