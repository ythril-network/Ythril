/**
 * A name as search compares it (bundle-441, Q-1082; design section 2, vet g2 P5 and vet g3 S6).
 *
 * What it prevents: a name missed for how it was typed rather than what it says. Both the search text and every record's name are folded the
 * same way: lowercased, NFC-composed (a decomposed "é" and a composed one are one letter), and every run of whitespace turned into one dash, so
 * "My  Note", "my note" and "my-note" read alike. It is a leaf module, so the cloud's parse and `editRecord` fold names without importing the
 * search that reads them.
 */

/** Any run of whitespace, which folds to one dash. */
const WHITESPACE_RUN = /\s+/g;

/** `name` lowercased, NFC-normalised, every whitespace run one dash. */
export function foldName(name: string): string {
  return name.toLowerCase().normalize('NFC').replace(WHITESPACE_RUN, '-');
}
