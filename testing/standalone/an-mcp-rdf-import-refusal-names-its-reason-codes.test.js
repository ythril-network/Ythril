/**
 * The text of an MCP `import_rdf` refusal names the reason codes of the report, so a client that reads only the text knows what to fix (Q-1001,
 * bundle-391: drive of afe7834ce, finding 2).
 *
 * ## The defect this prevents
 *
 * A refused import answered "The import was refused ... (rdf_import_refused)" in the text block and put the reasons only in
 * `structuredContent.report`. A client reading text alone saw the refusal's code and none of the codes that caused it
 * (`property-not-marked-for-languages`, `quantity-echo-disagrees`). The text now names the first few reason codes with their counts and counts
 * the codes it does not name; a refusal with no report (a bad parameter) is unchanged.
 *
 * Run: node --test testing/standalone/an-mcp-rdf-import-refusal-names-its-reason-codes.test.js (after the server build)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const tool = await import('../../server/dist/mcp/tools/rdf-import.js');

const refused = (reasonsByCode, extra = {}) => ({
  kind: 'refused', status: 409, error: 'The import was refused: the file holds statements the space refuses.', code: 'rdf_import_refused',
  detail: { report: { reasonsByCode, reasonCount: Object.values(reasonsByCode).reduce((a, b) => a + b, 0) }, ...extra },
});

describe('the text of an import refusal', () => {
  it('names each reason code of a short report with its count', () => {
    const text = tool.refusalTextOf(refused({ 'property-not-marked-for-languages': 3, 'predicate-without-term': 1 }));
    assert.match(text, /rdf_import_refused/);
    assert.match(text, /property-not-marked-for-languages \(3\)/);
    assert.match(text, /predicate-without-term \(1\)/);
  });
  it('names the first few by count and counts the rest', () => {
    const codes = Object.fromEntries(['a-code', 'b-code', 'c-code', 'd-code', 'e-code', 'f-code', 'g-code'].map((c, i) => [c, 10 - i]));
    const text = tool.refusalTextOf(refused(codes));
    for (const c of ['a-code (10)', 'b-code (9)', 'c-code (8)', 'd-code (7)', 'e-code (6)']) assert.ok(text.includes(c), text);
    assert.ok(!text.includes('f-code'), text);
    assert.match(text, /and 2 more/);
  });
  it('a refusal with no report is the sentence and its code, as before', () => {
    const text = tool.refusalTextOf({ kind: 'refused', status: 400, error: 'A parameter is wrong.', code: 'rdf_import_bad_param', detail: undefined });
    assert.equal(text, 'A parameter is wrong. (rdf_import_bad_param)');
  });
  it('an empty report names no codes', () => {
    assert.equal(tool.refusalTextOf(refused({})), 'The import was refused: the file holds statements the space refuses. (rdf_import_refused)');
  });
});
