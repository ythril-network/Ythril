/**
 * Whether a merge resolution can be applied to a conflict of a given type: `survivor`, `absorbed`, `custom` with its value, or a merge function
 * (`fn:avg`) the schema offers for numbers or booleans.
 *
 * ## What it prevents
 *
 * A resolution a door accepted and the merge cannot apply: the plan would answer resolved and the merge keep the survivor's value without saying
 * so. The valid functions come from the lists the schema's types are derived from, so a function the schema offers is never refused here. Every
 * merge door asks this one check (`mergeEntities`, through `brain/merge.ts`).
 */
import { NUMERIC_MERGE_FNS, BOOLEAN_MERGE_FNS } from '../config/types-knowledge.js';

/** A merge-function resolution's prefix (`fn:avg`). */
export const FN_PREFIX = 'fn:';

const VALID_NUMERIC_FNS = new Set<string>(NUMERIC_MERGE_FNS);
const VALID_BOOLEAN_FNS = new Set<string>(BOOLEAN_MERGE_FNS);

/**
 * Validate a resolution string for a given property type.
 * Returns an error message if invalid, or null if valid.
 */
export function validateResolution(resolution: string, type: string, hasCustomValue: boolean): string | null {
  if (resolution === 'survivor' || resolution === 'absorbed') return null;
  if (resolution === 'custom') {
    if (!hasCustomValue) return 'resolution "custom" requires a customValue';
    return null;
  }
  if (resolution.startsWith(FN_PREFIX)) {
    const fnName = resolution.slice(FN_PREFIX.length);
    if (type === 'number') {
      if (!VALID_NUMERIC_FNS.has(fnName)) return `unknown numeric merge function: ${fnName}`;
      return null;
    }
    if (type === 'boolean') {
      if (!VALID_BOOLEAN_FNS.has(fnName)) return `unknown boolean merge function: ${fnName}`;
      return null;
    }
    return `${FN_PREFIX} resolutions require type "number" or "boolean", got "${type}"`;
  }
  return `unknown resolution: ${resolution}`;
}
