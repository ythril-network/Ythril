/**
 * Every reason the RDF export names for a value it leaves out (`REASON_WORDS` in `server/src/rdf/export-act.ts`) is one the browser's export
 * screen words in the reader's language (`client/src/app/core/rdf-export-ending.ts`, the `rdf.export.reason.*` keys of every language file).
 *
 * Why a file of its own: the check reads two source files and needs no database. It sat inside the `-db` ending test, which preflight does not
 * run, so bundle-391's three new reasons passed preflight and failed only in CI's Full run 46769967618. Here it runs in the preflight's
 * text-only stage.
 *
 * Run: node --test testing/standalone/every-reason-an-rdf-export-leaves-a-value-out-for-has-client-words.test.js
 */
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import ts from 'typescript';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');

/** The client's parser: its source file transpiled, so a change there is a change under test. */
async function clientParser() {
  const { outputText } = ts.transpileModule(read('client/src/app/core/rdf-export-ending.ts'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
  return (await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`)).rdfExportEnding;
}

/** The server's wording of each reason, read from the table the closing comment and the report node are written from. */
function serverWords() {
  const block = /const REASON_WORDS[^=]*=\s*\{([^}]*)\}/.exec(read('server/src/rdf/export-act.ts'))?.[1] ?? '';
  const words = [...block.matchAll(/'([^']+)'\s*,?\s*$/gm)].map(m => m[1]);
  assert.ok(words.length >= 3, `REASON_WORDS not read from export-act.ts: ${block}`);
  return words;
}

it('the client reads every reason the server words as a reason of its own, never as other', async () => {
  const parse = await clientParser();
  for (const w of serverWords()) {
    const e = parse(`# ythril-export: 1 records; complete, nothing is left; 1 property values left out: a (k: ${w})\n`, 'turtle');
    assert.notEqual(e?.leftOut[0]?.reason, 'other', `the client has no words for the server's reason '${w}'`);
  }
});

it('every language file words every reason the client reads', async () => {
  const parse = await clientParser();
  const reasons = new Set(serverWords().map(w => parse(`# ythril-export: 1 records; complete, nothing is left; 1 property values left out: a (k: ${w})\n`, 'turtle')?.leftOut[0]?.reason));
  const dir = new URL('../../client/public/assets/i18n/', import.meta.url);
  for (const file of readdirSync(dir).filter(f => f.endsWith('.json'))) {
    const keys = JSON.parse(readFileSync(new URL(file, dir), 'utf8'));
    for (const r of reasons) assert.ok(typeof keys[`rdf.export.reason.${r}`] === 'string', `${file} has no rdf.export.reason.${r}`);
  }
});

it('a reason the server does not word reads as other, so the screen shows its text as written', async () => {
  const parse = await clientParser();
  const e = parse('# ythril-export: 1 records; complete, nothing is left; 1 property values left out: a (k: a reason nobody wrote)\n', 'turtle');
  assert.equal(e?.leftOut[0]?.reason, 'other');
});
