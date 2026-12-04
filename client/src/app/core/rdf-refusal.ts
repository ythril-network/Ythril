import { answerCode, refusalCauses, refusalText, withRequestId, type RefusalSource, type RefusalTranslator } from './refusal-text';
import { RDF_REFUSAL_CODES, RDF_SWITCH_OFF_REFUSED } from './rdf-names';
import { switchOffParts, type RelationTargets } from './rdf-switch-off-words';
import { TYPE_RELATION_REFUSED, typeRelationParts } from './type-relation-words';

/** The key family the RDF doors' refusals are worded under. */
export const RDF_REFUSAL_PREFIX = 'rdf.refusal';

/** The words of an answer with no code this family words, by its HTTP status: a refused body, the rights guard, an unknown space. */
const BAD_REQUEST = 400;
const FORBIDDEN = 403;
const NOT_FOUND = 404;
const STATUS_WORDS: Readonly<Record<number, string>> = {
  [BAD_REQUEST]: 'rdf.refusal.badRequest', [FORBIDDEN]: 'rdf.refusal.forbidden', [NOT_FOUND]: 'rdf.refusal.notFound',
};

/**
 * The words for a refusal of an RDF door on the RDF screens (Q-942): the settings save, the accept of an offered base, a base change, the
 * schema export and the records export.
 *
 * ## What it prevents
 *
 * The server's English on a screen in German or Polish. A code the RDF doors answer is worded under `rdf.refusal.<code>` through
 * `refusal-text.ts` (the one reader of a refusal body); an answer with a code this family does not word, or with none (the rights guard's
 * 403, an unknown space's 404, a lost connection), is worded by its status, never by the prose the server wrote. The second factor's lock
 * keeps its own words, which `refusal-text.ts` gives in every family.
 */
export function rdfRefusalText(t: RefusalTranslator, err: unknown, targetsOf?: RelationTargets): string {
  const code = answerCode(err);
  if (code === RDF_SWITCH_OFF_REFUSED) {
    // The headline, then each cause and how to clear it: worded from `causes`, never from the server's sentence with its ids.
    const language = t.getActiveLang?.() ?? 'en';
    const headline = refusalText(t, err as RefusalSource, 'rdf.refusal.failed', RDF_REFUSAL_PREFIX);
    return [headline, ...switchOffParts((k, p) => t.translate(k, p), language, refusalCauses(err), targetsOf)].join(' ');
  }
  if (code === TYPE_RELATION_REFUSED) {
    // The headline, then each refused relation in plain words from `causes`: never the server's sentence with its ids.
    const headline = refusalText(t, err as RefusalSource, 'rdf.refusal.failed', RDF_REFUSAL_PREFIX);
    return [headline, ...typeRelationParts((k, p) => t.translate(k, p), refusalCauses(err))].join(' ');
  }
  if ((RDF_REFUSAL_CODES as readonly string[]).includes(code) || code === 'MFA_LOCKED') {
    return refusalText(t, err as RefusalSource, 'rdf.refusal.failed', RDF_REFUSAL_PREFIX);
  }
  const status = (err as RefusalSource | null)?.status;
  const byStatus = STATUS_WORDS[status ?? 0];
  // A server fault (a 5xx) and a request that got no answer carry the request id their log line is filed under, as every refusal does.
  if (byStatus) return withRequestId(t.translate(byStatus), err);
  if (status === 0 || status === undefined) return withRequestId(t.translate('rdf.refusal.unreachable'), err);
  return withRequestId(t.translate('rdf.refusal.failed'), err);
}

/**
 * Whether the answer is one only this family words: a refusal of the RDF setting (`rdf_base_shared`, `rdf_base_nested`, ...). A screen
 * that words its refusals under another family (the Settings dialog's Save) asks this first, so these are never the server's English.
 */
export function isRdfRefusal(err: unknown): boolean {
  const code = answerCode(err);
  return (code.startsWith('rdf_') || code === TYPE_RELATION_REFUSED) && (RDF_REFUSAL_CODES as readonly string[]).includes(code);
}

/**
 * Whether the answer is the refusal of a switch-off the space still uses: an EXPECTED answer (the owner's rule), so a screen shows it as
 * advice, in the info style, never in the error style.
 */
export function isSwitchOffRefusal(err: unknown): boolean {
  return answerCode(err) === RDF_SWITCH_OFF_REFUSED;
}
