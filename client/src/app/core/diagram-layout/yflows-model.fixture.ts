/**
 * The y-flows space's type model as the Data model tab lays it out: its type names (most joined first), its type pairs (each unordered pair
 * once, a type joined to itself included) and the height of each type's card. Types, pairs and card heights only: no record content.
 *
 * Derived from the y-flows space meta (`actualSchema`) of 2026-12-03; a card is 26 px of head, 8 px of padding, one 15 px row per declared
 * property (at most 8, and one more row saying how many are left out; one row when none is declared) and 4 px below. The data is in
 * `yflows-model.fixture.json`, so the source holds no number that is not named.
 */
import data from './yflows-model.fixture.json';

export interface DiagramModelFixture {
  readonly names: readonly string[];
  readonly pairs: readonly (readonly [string, string])[];
  readonly heights: readonly number[];
}

export const YFLOWS_MODEL: DiagramModelFixture = data as unknown as DiagramModelFixture;
