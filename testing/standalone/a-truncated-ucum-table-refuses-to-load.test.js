/**
 * A UCUM table that is cut short, empty or of another version refuses to load with a named sentence; it never loads as a smaller or
 * empty table (Q-990).
 *
 * ## The defect this prevents
 *
 * The converter reads the shipped `ucum-essence.xml` at load. A file cut by a failed copy, an image layer or a partial download
 * would otherwise load as a table missing half its units: every unit past the cut then reads as "not a UCUM unit", a write door
 * refuses valid quantities, and nothing says the table is the cause. A file swapped for another version would change what a code
 * means with no sign at all.
 *
 * ## What is held
 *
 * - The whole shipped file loads, with its version and its counts at or above the floors (the control: the reader reads).
 * - Half the file refuses with the floor sentence, which states what it found and what a whole table holds.
 * - An empty string refuses the same way (zero of each): never an empty table.
 * - The same file with another version in its root refuses with the version sentence.
 *
 * Run: node --test testing/standalone/a-truncated-ucum-table-refuses-to-load.test.js
 * (requires a prior `npm --prefix schema run build`)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as schema from '../../schema/dist/index.js';

const XML = readFileSync('schema/ucum/ucum-essence.xml', 'utf8');
const FLOOR_SENTENCE = /^The UCUM table holds (\d+) prefixes, (\d+) base units and (\d+) units; a whole table holds at least 24, 7 and 300, so it is not loaded\.$/;

function refusalOf(xml) {
  try {
    schema.readUcumTable(xml);
  } catch (e) {
    assert.ok(e instanceof schema.UcumTableRefused, `threw ${e}`);
    return e.message;
  }
  return assert.fail('the table loaded');
}

describe('a truncated ucum table refuses to load', () => {
  it('the whole shipped file loads, with its version and counts', () => {
    assert.equal(typeof schema.readUcumTable, 'function', 'the package exports no readUcumTable');
    const table = schema.readUcumTable(XML);
    assert.equal(table.version, '2.2/2024-06-17');
    assert.equal(table.prefixCount, 24);
    assert.deepEqual([...table.baseUnits], ['m', 's', 'g', 'rad', 'K', 'C', 'cd']);
    assert.ok(table.unitCount >= 300, `${table.unitCount} units`);
  });

  it('half the file refuses with the floor sentence', () => {
    const message = refusalOf(XML.slice(0, Math.floor(XML.length / 2)));
    const m = FLOOR_SENTENCE.exec(message);
    assert.ok(m, message);
    assert.ok(Number(m[3]) > 0 && Number(m[3]) < 300, `it counted ${m[3]} units in half the file`);
  });

  it('an empty string refuses: never an empty table', () => {
    assert.equal(refusalOf(''), 'The UCUM table holds 0 prefixes, 0 base units and 0 units; a whole table holds at least 24, 7 and 300, so it is not loaded.');
  });

  it('the file with another version refuses with the version sentence', () => {
    const swapped = XML.replace('version="2.2"', 'version="2.1"');
    assert.notEqual(swapped, XML, 'the fixture changed nothing');
    assert.equal(refusalOf(swapped), 'The UCUM table is version 2.1/2024-06-17; this package reads only version 2.2/2024-06-17, so it is not loaded.');
  });
});
