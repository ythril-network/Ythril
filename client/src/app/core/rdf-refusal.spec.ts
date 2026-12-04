/**
 * Q-942 (verify finding L2.3, L4.3): what an RDF door's failure says on the RDF screens.
 *
 * A server fault (a 5xx) is worded by status and carries the request id its log line is filed under, as every other refusal does
 * (`withRequestId`), and never the server's English. The dialog's Save words the RDF codes (`rdf_base_shared`, `rdf_base_nested`, ...)
 * through the RDF family, which the networks family does not hold.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { rdfRefusalText, isRdfRefusal } from './rdf-refusal';

const t = { translate: (k: string) => `T:${k}` };
const headers = (id: string | null) => ({ get: (n: string) => (n.toLowerCase() === 'x-request-id' ? id : null) });

describe('rdfRefusalText, a server fault', () => {
  it('words a 5xx by status and adds the request id', () => {
    expect(rdfRefusalText(t, { status: 502, error: { error: 'upstream exploded' }, headers: headers('req-77') })).toBe('T:rdf.refusal.failed (request req-77)');
  });

  it('a coded 4xx is the family\'s sentence with no request id: the caller caused it', () => {
    expect(rdfRefusalText(t, { status: 409, error: { error: 'x', code: 'rdf_base_shared' }, headers: headers('req-1') })).toBe('T:rdf.refusal.rdf_base_shared');
  });

  it('a 5xx with no request id header is the plain sentence, and a lost connection keeps its own', () => {
    expect(rdfRefusalText(t, { status: 500, error: { error: 'boom' }, headers: headers(null) })).toBe('T:rdf.refusal.failed');
    expect(rdfRefusalText(t, { status: 0 })).toBe('T:rdf.refusal.unreachable');
  });
});

/** The shipped words of one language, as the translation service gives them (`{{param}}` filled in). */
function wordsOf(lang: string) {
  const dict = JSON.parse(readFileSync(join(process.cwd(), 'public', 'assets', 'i18n', `${lang}.json`), 'utf8')) as Record<string, string>;
  return { translate: (k: string, p: Record<string, unknown> = {}) => (dict[k] ?? `MISSING:${k}`).replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, n: string) => String(p[n] ?? `UNFILLED:${n}`)) };
}
const SERVER_ENGLISH = 'RDF cannot be switched off while the space uses it: the type relations entity:Cat.subTypeOf are declared (remove them first)';
const switchOff = (causes: unknown) => ({ status: 422, error: { error: SERVER_ENGLISH, code: 'rdf_switch_off_refused', causes } });
const RAW_ID = /\b(?:entity|fact|chrono|edge):\w+\.\w+/;

describe('the switch-off refusal (rdf_switch_off_refused) is worded from its causes, in en, de and pl (final check V1)', () => {
  const causes = { declarations: ['entity:Cat.subTypeOf', 'entity:Cat.equivalentTo', 'fact:Note.disjointWith'], storedEdges: { sameAs: 3, differentFrom: 0 } };
  const targets = (kind: string, type: string, field: string): string[] | undefined => (kind === 'entity' && type === 'Cat' && field === 'subTypeOf' ? ['Animal', 'Pet'] : undefined);

  it('is an RDF refusal, so the settings save words it in this family', () => {
    expect(isRdfRefusal(switchOff(causes))).toBe(true);
  });

  it.each(['en', 'de', 'pl'])('%s: names each declaration by type and its other side, the stored edges by label and count, and no raw id', (lang) => {
    const shown = rdfRefusalText(wordsOf(lang), switchOff(causes), targets);
    expect(shown).not.toMatch(RAW_ID);
    expect(shown).not.toContain(SERVER_ENGLISH.slice(0, 30));
    expect(shown).not.toMatch(/MISSING:|UNFILLED:/);
    for (const part of ['Cat', 'Note', 'Animal', 'Pet', 'sameAs', '3']) expect(shown, `${lang}: ${part}`).toContain(part);
    expect(shown, 'a label with no stored edge is not a cause').not.toContain('differentFrom');
  });

  it('a declaration whose other side the screen does not hold is said as "another type", never as the id', () => {
    const shown = rdfRefusalText(wordsOf('en'), switchOff({ declarations: ['entity:Cat.subTypeOf'] }));
    expect(shown).toContain('Cat');
    expect(shown).not.toMatch(RAW_ID);
    expect(shown).toContain('another type');
  });

  it('one cause alone is the same shape, and the sentences differ by language', () => {
    const edgesOnly = switchOff({ declarations: [], storedEdges: { differentFrom: 1 } });
    const [en, de, pl] = ['en', 'de', 'pl'].map(l => rdfRefusalText(wordsOf(l), edgesOnly));
    for (const shown of [en, de, pl]) { expect(shown).toContain('differentFrom'); expect(shown).not.toMatch(/MISSING:|UNFILLED:/); }
    expect(new Set([en, de, pl]).size).toBe(3);
    expect(rdfRefusalText(wordsOf('en'), switchOff({ declarations: ['entity:Cat.subTypeOf'] }))).not.toContain('differentFrom');
  });

  it('a body with no causes, or a malformed one, still gives the family sentence and never throws', () => {
    for (const causes of [undefined, null, 'x', 7, [], {}, { declarations: 'x', storedEdges: 4 }, { declarations: [3, null, 'nodot', 'entity:Cat.unknownField'], storedEdges: { sameAs: 'many' } }]) {
      const shown = rdfRefusalText(wordsOf('en'), switchOff(causes));
      expect(shown).toContain(wordsOf('en').translate('rdf.refusal.rdf_switch_off_refused'));
      expect(shown).not.toMatch(/MISSING:|UNFILLED:/);
    }
  });
});

describe('isRdfRefusal', () => {
  it('is true for the codes only the RDF family words, false for any other answer', () => {
    expect(isRdfRefusal({ status: 409, error: { code: 'rdf_base_shared' } })).toBe(true);
    expect(isRdfRefusal({ status: 409, error: { code: 'rdf_base_nested' } })).toBe(true);
    expect(isRdfRefusal({ status: 409, error: { code: 'space_being_wiped' } })).toBe(false);
    expect(isRdfRefusal({ status: 500, error: { error: 'boom' } })).toBe(false);
    expect(isRdfRefusal(null)).toBe(false);
  });
});
