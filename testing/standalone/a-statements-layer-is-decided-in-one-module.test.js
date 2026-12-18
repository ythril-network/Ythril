/**
 * The rule that puts a stored statement in the K layer, the F layer or neither is decided in ONE module (Q-961 S13a, design s13 §4).
 *
 * ## The rule
 *
 * A quad row counts the knowledge and link records that state it (`nK`) and the file records (`nF`). It is in K when `nK > 0`, else in F
 * when `nF > 0`, else in no layer (`rdf/star/snapshot.ts` docblock). The snapshot load spelled it inline; S13's write overlay must decide
 * the same for every row an apply announces, and a second spelling that weighed the counts the other way (F before K, `>= 0`) would put a
 * file statement in front of a reader without the files right. So the rule is `statementLayer` in `server/src/rdf/star/layer.ts`, and
 * every reader asks it.
 *
 * ## Held how
 *
 * Over the tracked server sources, comments stripped: no comparison of `nK` or `nF` with 0 outside the module; the snapshot load imports
 * the module and calls it; and the function answers the four rows of the truth table.
 *
 * ## Seen red
 *
 * On 6fcb9c8aa the rule is spelled inline in `server/src/rdf/star/snapshot.ts` and the module does not exist.
 *
 * Run: npm run build:server, then node --test testing/standalone/a-statements-layer-is-decided-in-one-module.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readTrackedSources, SERVER_CODE_ROOTS } from './_sources.mjs';
import { stripComments } from './_strip-comments.mjs';

const MODULE = 'server/src/rdf/star/layer.ts';
const LOAD = 'server/src/rdf/star/snapshot.ts';
/** A count of either kind compared with 0, on either side: `row.nK > 0`, `nF !== 0`, `0 < nK`. Built per use (no shared global regex). */
const spelled = () => /\bn[KF]\s*(?:>=?|<=?|[!=]==?)\s*0\b|\b0\s*(?:>=?|<=?|[!=]==?)\s*(?:[\w$]+\??\.)*n[KF]\b/;
const norm = (file) => file.replace(/\\/g, '/');

describe('a statement\'s layer is decided in one module', () => {
  const sources = readTrackedSources([...SERVER_CODE_ROOTS], { ext: ['.ts'], specs: false, floor: 50 });

  it('no module but the layer module compares a statement\'s counts with 0', () => {
    const spellers = sources.filter(s => spelled().test(stripComments(s.text))).map(s => norm(s.file));
    assert.deepEqual(spellers, [MODULE], `the layer rule is spelled in ${spellers.join(', ') || 'no module'}; it belongs in ${MODULE} only`);
  });

  it('the snapshot load imports the module and asks it', () => {
    const load = sources.find(s => norm(s.file) === LOAD);
    assert.ok(load, `${LOAD} is not tracked`);
    const code = stripComments(load.text);
    assert.match(code, /import\s*\{[^}]*\bstatementLayer\b[^}]*\}\s*from\s*'\.\/layer\.js'/, `${LOAD} does not import statementLayer from ./layer.js`);
    assert.match(code, /\bstatementLayer\(\s*row\.nK\s*,\s*row\.nF\s*\)/, `${LOAD} does not decide each row's layer by statementLayer(row.nK, row.nF)`);
  });

  it('the rule answers K before F, and neither for a row no record states', async () => {
    const { statementLayer, LAYER } = await import('../../server/dist/rdf/star/layer.js');
    const rows = [[1, 0], [2, 3], [0, 1], [0, 0]].map(([nK, nF]) => statementLayer(nK, nF));
    assert.deepEqual(rows, [LAYER.K, LAYER.K, LAYER.F, LAYER.NONE]);
    assert.equal(new Set([LAYER.K, LAYER.F, LAYER.NONE]).size, 3, 'the three layers are told apart');
  });
});
