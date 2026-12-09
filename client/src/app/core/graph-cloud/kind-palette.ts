/**
 * The colour of each kind of record, as `#rrggbb`, for surfaces that cannot read a CSS variable (the Graph tab's WebGL cloud).
 *
 * ## What it prevents
 *
 * A kind drawn in one colour in the cloud and another in the Data model scene: these repeat the `--kind-facts`, `--kind-chrono` and
 * `--kind-files` tokens of styles.scss, and kind-palette.spec.ts reads the stylesheet and fails when the two differ. A surface that can read
 * CSS uses the token itself (`KIND_TOKEN`).
 */
import { RECORD_KINDS } from './record-kinds';

/** By the kind's index in `RECORD_KINDS`; null for an entity, which is coloured by its type. */
export const KIND_HEX: readonly (string | null)[] = [null, '#3fb950', '#22b8cf', '#f778ba'];

/** The CSS token of each kind by its index in `RECORD_KINDS`; null for an entity. */
export const KIND_TOKEN: readonly (string | null)[] = [null, 'var(--kind-facts)', 'var(--kind-chrono)', 'var(--kind-files)'];

if (KIND_HEX.length !== RECORD_KINDS.length || KIND_TOKEN.length !== RECORD_KINDS.length) {
  throw new Error('kind-palette: one colour per record kind is due');
}
