/**
 * `@ythril-network/schema/units`: the UCUM parser, table reader and converter, for a browser as well as a server (Q-990).
 *
 * The package's main entry is not browser-safe (it imports `node:util`, zod, and `ucum-default.ts`, which reads the shipped table
 * with `node:fs`); this entry and everything it imports use none of them, held by `the-units-entry-imports-no-node-module.test.js`.
 * Here no table is loaded by default: read the shipped `ucum/ucum-essence.xml` with `readUcumTable` and pass the table to each call.
 * The main entry re-exports the same names and loads the shipped table itself, so a server and a client convert by the one rule.
 */
export {
  UCUM_CODE_MAX, UCUM_TABLE_SOURCE, UCUM_TABLE_VERSION, UcumRefused, UcumTableRefused, readUcumTable, readUcum, ucumConvert,
  ucumComparable, suggestUcum, ucumRefusalSentence, describeUcum, type UcumDescription,
  type UcumTable, type UcumUnit, type UcumKind, type UcumRational, type UcumRefusal, type UcumRefusalReason,
} from './ucum.js';
