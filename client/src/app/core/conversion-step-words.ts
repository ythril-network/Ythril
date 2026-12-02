import type { KeyTranslator } from './translated-text';
import type { ConversionStep } from './conversion.types';
import { isPlainObject } from './plain-object';

/**
 * The words of a conversion step, and of a step the run refused (bundle-285, Q-747, plan sections 5 D8 and 8).
 *
 * ## What it prevents
 *
 * A step names things a PEER wrote: a vote carries it, and any member of a network may have named a type `<img src=x onerror=...>`. So a
 * sentence is made from a translation key out of a CLOSED set ({@link CONVERSION_STEP_KEYS}) and the names go in as parameters, which the
 * translation layer fills in as text; nothing here concatenates a name into a key, joins it into markup, or asks the language for a key the
 * name chose. The same holds for a refusal's code: a code that is not on {@link STEP_REFUSAL_CODES} is asked as the generic sentence with the
 * code as a parameter, never as `conversion.stepRefusal.<code>`; and the list is asked by membership, so `constructor` is not a code.
 *
 * The page binds the sentence as text (interpolation), never as HTML.
 */

/** Every translation key {@link stepSentence} asks for. The words themselves are in the locale files (`conversion.step.*`). */
export const CONVERSION_STEP_KEYS = [
  'conversion.step.renameType',
  'conversion.step.renameProperty',
  'conversion.step.mapEnum',
  'conversion.step.mapPair',
  'conversion.step.splitType',
  'conversion.step.splitTypeOpen',
  'conversion.step.splitCase',
  'conversion.step.stampUnit',
  'conversion.step.unknown',
] as const;

/** The longest an operation name is shown in the sentence of a step this client has no words for: a peer chose it. */
const OP_SHOWN_MAX = 60;

/** The separator between the pairs of a map and between the cases of a split: as the drawing writes them ("change a to b, c to d"). */
const PAIRS_SEPARATOR = ', ';
const CASES_SEPARATOR = '; ';

const isText = (v: unknown): v is string => typeof v === 'string';

/**
 * The operation name a step with no words is said by: the name as given, cut short and with its control characters taken out (the vote row
 * wraps names in two of them to set them in the code face, so a name must not carry its own); `?` where there is no text to show.
 */
function opShown(step: unknown): string {
  const op = isPlainObject(step) ? step['op'] : undefined;
  const shown = isText(op) ? Array.from(op).filter(ch => ch.charCodeAt(0) > 0x1f && ch !== '\u007f').slice(0, OP_SHOWN_MAX).join('') : '';
  return shown || '?';
}

/** True when every field the sentence of this step reads is there and is text (or the list of text it should be). */
function isSayable(step: unknown): step is ConversionStep {
  if (!isPlainObject(step)) return false;
  switch (step['op']) {
    case 'renameType':
    case 'renameProperty':
      return isText(step['from']) && isText(step['to']);
    case 'mapEnum':
      return isText(step['property']) && isPlainObject(step['values']) && Object.values(step['values']).every(isText);
    case 'splitType':
      return isText(step['from']) && Array.isArray(step['cases'])
        && step['cases'].every(c => isPlainObject(c) && isText(c['when']) && isText(c['to']))
        && (step['otherwise'] === undefined || isText(step['otherwise']));
    case 'stampUnit':
      return isText(step['type']) && isText(step['property']) && isText(step['unit']);
    default:
      return false;
  }
}

/**
 * One step as a sentence in the translator's active language, names interpolated as given. A split with no `otherwise` does not say where
 * the others go (the server leaves such a record unconverted), so it does not make a destination up.
 *
 * It always answers a sentence and never throws: a step this client has no words for (an operation a newer member added), one with a field
 * missing or of the wrong kind (a peer wrote it), or no object at all is `conversion.step.unknown` with the operation as given (see
 * {@link opShown}), so the page that words a step needs no guard of its own and no caller can drop it.
 */
export function stepSentence(transloco: KeyTranslator, step: ConversionStep): string {
  const t = (key: (typeof CONVERSION_STEP_KEYS)[number], params: Record<string, string>): string => transloco.translate(key, params);
  const said = step as unknown;
  if (!isSayable(said)) return t('conversion.step.unknown', { op: opShown(said) });
  switch (said.op) {
    case 'renameType':
      return t('conversion.step.renameType', { from: said.from, to: said.to });
    case 'renameProperty':
      return t('conversion.step.renameProperty', { from: said.from, to: said.to });
    case 'mapEnum': {
      const pairs = Object.entries(said.values).map(([from, to]) => t('conversion.step.mapPair', { from, to })).join(PAIRS_SEPARATOR);
      return t('conversion.step.mapEnum', { property: said.property, pairs });
    }
    case 'splitType': {
      const cases = said.cases.map(c => t('conversion.step.splitCase', { when: c.when, to: c.to })).join(CASES_SEPARATOR);
      return said.otherwise === undefined
        ? t('conversion.step.splitTypeOpen', { type: said.from, cases })
        : t('conversion.step.splitType', { type: said.from, cases, otherwise: said.otherwise });
    }
    case 'stampUnit':
      return t('conversion.step.stampUnit', { type: said.type, property: said.property, unit: said.unit });
  }
}

/**
 * Every reason a run records for a step it does not apply: the codes of `ConversionIssueCode` (`schema/src/conversion-steps.ts`), the three a
 * round's check adds (`RoundConvertRefusal`, `sync/governance.ts`), `replaced` (a later step on the same source took its place) and
 * `no_longer_recorded` (a step taken from the schema's recorded renames that the schema no longer bears out, Q-1011).
 * `testing/conversion-contract.spec.ts` compares this list with the server's, so a code added there fails here with its name.
 */
export const STEP_REFUSAL_CODES = [
  'malformed_step', 'too_many_steps', 'too_many_values', 'too_many_cases', 'no_cases', 'type_name_too_long', 'condition_too_long',
  'same_name', 'duplicate_property_rename', 'duplicate_enum_map', 'duplicate_type_step', 'type_not_reached',
  'property_not_declared_before', 'property_not_declared_after', 'property_still_declared',
  'enum_not_declared_before', 'enum_key_not_in_before', 'enum_not_declared_after', 'enum_value_not_in_after', 'value_equals_key',
  'type_not_declared_before', 'type_not_declared_after', 'condition_refused', 'conditions_over_budget',
  'stamp_unit_not_before', 'property_not_quantity_after', 'usual_unit_not_comparable', 'duplicate_unit_stamp',
  'steps_not_signed', 'step_target_not_in_round', 'property_still_declared_here',
  'replaced', 'no_longer_recorded', 'earlier_unit_kept',
] as const;

/** The code of a save refused for a usual unit that does not compare with the one the stored values are in (kg to m), as the server answers it. */
export const UNIT_NOT_COMPARABLE_CODE = 'usual_unit_not_comparable';

/**
 * The sentence for a changed usual unit that does not compare (kg to m), whether the editor says it before Save or the save's refusal does:
 * the client's row for `usual_unit_not_comparable`, set as a sentence. Never the converter's own sentence, which quotes the codes and names a
 * unit the person did not pick; `''` when the language has no row (the caller then keeps the server's sentence).
 */
export function unitNotComparableSentence(transloco: KeyTranslator, language: string): string {
  const { key, params } = stepRefusalWords(UNIT_NOT_COMPARABLE_CODE);
  const row = transloco.translate(key, params);
  if (!row || row === key) return '';
  return `${row.charAt(0).toLocaleUpperCase(language || 'en')}${row.slice(1)}.`;
}

/** The words of a refusal reason: a key and its parameters. A code off the list is the generic sentence, `{{code}}` the code as given. */
export function stepRefusalWords(code: string): { key: string; params: Record<string, string> } {
  return (STEP_REFUSAL_CODES as readonly string[]).includes(code)
    ? { key: `conversion.stepRefusal.${code}`, params: {} }
    : { key: 'conversion.stepRefusal.unknown', params: { code } };
}
