/**
 * The names of the months in each language of the client, full and short, and the month a name stands for.
 *
 * Read by `util/clear-date.ts`, whose list of accepted dates is FROZEN for all of 7.x: a name added here makes this instance store another text
 * than a 7.0 member for the same entry at the same version (see that module's docblock). So a name waits for the next major release too.
 *
 * Kept as one list per language, not one map, so that a test can hold each language to the client's own and see a name that would stand for two
 * different months. There is none today.
 */
import { MONTHS } from './english.js';

/** The letters of an English month's short name. */
const ENGLISH_SHORT = 3;

/** Per language, January first: every name a writer uses for the month, lower case. Polish has the form of a date (`grudnia`) beside the plain one (`grudzień`). */
export const MONTH_NAMES: Readonly<Record<'en' | 'de' | 'pl', ReadonlyArray<readonly string[]>>> = {
  en: MONTHS.map(name => (name === 'september' ? [name, 'sep', 'sept'] : [name, name.slice(0, ENGLISH_SHORT)])),
  de: [
    ['januar', 'jänner', 'jan', 'jän'], ['februar', 'feber', 'feb'], ['märz', 'mär', 'mrz'], ['april', 'apr'], ['mai'], ['juni', 'jun'],
    ['juli', 'jul'], ['august', 'aug'], ['september', 'sept', 'sep'], ['oktober', 'okt'], ['november', 'nov'], ['dezember', 'dez'],
  ],
  pl: [
    ['stycznia', 'styczeń', 'sty'], ['lutego', 'luty', 'lut'], ['marca', 'marzec', 'mar'], ['kwietnia', 'kwiecień', 'kwi'], ['maja', 'maj'],
    ['czerwca', 'czerwiec', 'cze'], ['lipca', 'lipiec', 'lip'], ['sierpnia', 'sierpień', 'sie'], ['września', 'wrzesień', 'wrz'],
    ['października', 'październik', 'paź'], ['listopada', 'listopad', 'lis'], ['grudnia', 'grudzień', 'gru'],
  ],
};

const MONTH_OF_NAME: ReadonlyMap<string, number> = new Map(
  Object.values(MONTH_NAMES).flatMap(months => months.flatMap((names, i) => names.map((name): [string, number] => [name, i + 1]))),
);

/** The month (1-12) `name` stands for in any of the languages, or `undefined`. Case does not matter, nor how an accent is encoded. */
export function monthOfName(name: string): number | undefined {
  return MONTH_OF_NAME.get(name.normalize('NFC').toLowerCase());
}
