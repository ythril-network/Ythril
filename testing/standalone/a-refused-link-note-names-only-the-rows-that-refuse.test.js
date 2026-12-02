/**
 * The note a contradiction resolve leaves when the space's edge schema refuses the `supersedes` link names the rows that REFUSED it, not every
 * row the link broke or the record already had (Q-993, plan D-92; bundle-389 review of the fix round, suspicion 1).
 *
 * ## What it prevents
 *
 * `linkRefusedNote` built its `rule` from `check.introduced.concat(check.all)`: in a `warn` or `off` space only a companion row refuses
 * (Q-993), yet the note named a wrong enum value the space deliberately does not refuse, and every row the edge schema already found. The verdict
 * carries the cut (`refusing`, `refusingAll`); a door that builds its own list from `introduced` and `all` says another row refused.
 *
 * Seen red on b5105a997: the note's `rule` is `properties.note@english, properties.since` for a link refused for `note@english` alone.
 *
 * Run: node --test testing/standalone/a-refused-link-note-names-only-the-rows-that-refuse.test.js   (after `npm run build:server`)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const DIST = '../../server/dist/';
const writeValidation = await import(`${DIST}brain/write-validation.js`);
const { linkRefusedNote } = await import(`${DIST}review/contradiction-acts.js`);

const SCHEMA = { propertySchemas: { note: { type: 'string', carries: { kind: 'languages' } }, since: { type: 'string', enum: ['a', 'b'] } } };
const meta = (validationMode) => ({ validationMode, typeSchemas: { edge: { supersedes: SCHEMA } } });
const refused = (validationMode, properties) => {
  const check = writeValidation.classifyEdgeUpsertAgainst(meta(validationMode), null, { from: 'x', to: 'y', label: 'supersedes', properties }, {});
  assert.equal(check.blocked, true, `the fixture is not refused: ${JSON.stringify(check.introduced).slice(0, 300)}`);
  return new writeValidation.EdgeSchemaViolation(check);
};

describe('a refused supersedes link is noted by what refused it', () => {
  for (const mode of ['warn', 'off']) {
    it(`${mode}: a bad tag refuses and a wrong enum value does not, so only the tag is named`, () => {
      const err = refused(mode, { 'note@english': 'x', since: 'zzz' });
      const note = linkRefusedNote(err);
      assert.equal(note.code, 'linkRefused');
      assert.equal(note.rule, 'properties.note@english');
    });
  }
  it('strict: every introduced row refuses, so every one is named, once, in field order of the verdict', () => {
    const note = linkRefusedNote(refused('strict', { 'note@english': 'x', since: 'zzz' }));
    assert.deepEqual(note.rule.split(', ').sort(), ['properties.note@english', 'properties.since']);
  });
});
