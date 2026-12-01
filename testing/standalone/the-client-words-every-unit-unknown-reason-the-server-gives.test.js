/**
 * Every reason the server gives a `unit_unknown` row is a reason the client lists and words, and the client lists no reason the server does not
 * give (Q-993, plan D-92; bundle-389 review of the fix round, suspicion 3).
 *
 * ## What it prevents
 *
 * The client words a row by its code and its `reason` param (`violation-wording.ts`): `VIOLATION_PARAMS.unit_unknown.reason` lists the reasons it
 * accepts and `UNIT_UNKNOWN_KEY` maps each but `unknown` to its sentence. Both are hand lists of what the server sends (`UnitUnknownReason`, which the
 * validator fills from the UCUM reader's refusal by a cast, and `not_text`, its own). A reason the server gains and the client does not list is a
 * row the client words as the generic "not a unit this instance reads", or refuses as a row it cannot read; a reason the client lists and the server
 * never gives is a sentence nobody reads. Nothing compared the lists.
 *
 * ## What is held, each side read from where it is written
 *
 * 1. The server's reasons: `UnitUnknownReason` (schema-violation-codes.ts), and the reasons the UCUM reader gives for a code it does not read
 *    (`UcumRefusalReason` of schema/src/ucum.ts less the four that mean "does not convert", as `refuse` sorts them) plus `not_text`: the two agree.
 * 2. The client's list (`VIOLATION_PARAMS.unit_unknown.reason`) equals the server's reasons.
 * 3. `UNIT_UNKNOWN_KEY` names every reason but `unknown`, and each key it names is a key of every language file.
 * 4. The comparison is proven on planted drift: a reason the client lacks, a reason it keeps that the server dropped, a sentence a language lacks.
 *
 * Run: node --test testing/standalone/the-client-words-every-unit-unknown-reason-the-server-gives.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripComments } from './_strip-comments.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (file) => readFileSync(resolve(ROOT, file), 'utf8');

/** The quoted words of `type Name = 'a' | 'b' ...;` (a union written over lines). */
function unionOf(src, name) {
  const m = new RegExp(`type\\s+${name}\\s*=([^;]*);`).exec(stripComments(src));
  assert.ok(m, `type ${name} not found; re-anchor this gate`);
  return [...m[1].matchAll(/'([\w]+)'/g)].map(x => x[1]);
}

/** The reasons `refuse` sorts as a refusal to CONVERT (`unit_not_convertible`): every other UCUM reason is a code that is not read (`unit_unknown`). */
function notConvertingReasons(src) {
  const body = /function refuse\([^)]*\)[^{]*\{([\s\S]*?)\n\}/.exec(stripComments(src));
  assert.ok(body, 'ucum.ts refuse() not found; re-anchor this gate');
  return [...body[1].matchAll(/facts\.reason === '(\w+)'/g)].map(x => x[1]);
}

/** The server's reasons for a `unit_unknown` row, from the UCUM reader and the validator's own. */
const serverReasons = () => {
  const fromReader = unionOf(read('schema/src/ucum.ts'), 'UcumRefusalReason');
  const converting = notConvertingReasons(read('schema/src/ucum.ts'));
  return [...fromReader.filter(r => !converting.includes(r)), 'not_text'].sort();
};

/** The client's list and its sentence keys, as written in violation-wording.ts. */
function clientWording(src) {
  const text = stripComments(src);
  const line = /unit_unknown:\s*\{[^}]*reason:\s*\[([^\]]*)\]/.exec(text);
  assert.ok(line, 'VIOLATION_PARAMS.unit_unknown not found; re-anchor this gate');
  const map = /const UNIT_UNKNOWN_KEY[^=]*=\s*\{([^}]*)\}/.exec(text);
  assert.ok(map, 'UNIT_UNKNOWN_KEY not found; re-anchor this gate');
  return {
    listed: [...line[1].matchAll(/'(\w+)'/g)].map(x => x[1]).sort(),
    keys: Object.fromEntries([...map[1].matchAll(/(\w+):\s*'([\w.]+)'/g)].map(x => [x[1], x[2]])),
  };
}

/** What disagrees: the reasons each side lacks, and each sentence a language file lacks. `locales` maps a language to its parsed keys. */
function drift({ server, listed, keys, locales }) {
  const out = [];
  for (const r of server) if (!listed.includes(r)) out.push(`the server gives '${r}' and the client does not list it`);
  for (const r of listed) if (!server.includes(r)) out.push(`the client lists '${r}' and the server never gives it`);
  for (const r of server.filter(x => x !== 'unknown')) if (keys[r] === undefined) out.push(`UNIT_UNKNOWN_KEY has no sentence for '${r}'`);
  for (const r of Object.keys(keys)) if (!server.includes(r) || r === 'unknown') out.push(`UNIT_UNKNOWN_KEY words '${r}', which the server does not give as a cause of its own`);
  for (const [lang, have] of Object.entries(locales)) {
    for (const key of [...Object.values(keys), 'violation.code.unit_unknown', 'violation.code.unit_unknown_suggest']) {
      if (!(key in have)) out.push(`${lang}.json has no '${key}'`);
    }
  }
  return out;
}

const localesOf = () => Object.fromEntries(readdirSync(join(ROOT, 'client/public/assets/i18n')).filter(f => f.endsWith('.json'))
  .map(f => [f.replace(/\.json$/, ''), JSON.parse(read(`client/public/assets/i18n/${f}`))]));

describe('the client words every reason the server gives a unit_unknown row', () => {
  it('the server\'s two sources of reasons agree: the type the row is typed with, and what the UCUM reader refuses with', () => {
    assert.deepEqual(unionOf(read('server/src/spaces/schema-violation-codes.ts'), 'UnitUnknownReason').sort(), serverReasons());
  });

  it('the client lists exactly the server\'s reasons, words each but unknown, and every language file has the sentences', () => {
    const { listed, keys } = clientWording(read('client/src/app/core/violation-wording.ts'));
    const locales = localesOf();
    assert.ok(Object.keys(locales).length >= 3, 'fewer language files than the client ships');
    assert.deepEqual(drift({ server: serverReasons(), listed, keys, locales }), []);
  });

  it('finds planted drift: a reason the client lacks, one it keeps that the server dropped, a sentence a language lacks', () => {
    const { listed, keys } = clientWording(read('client/src/app/core/violation-wording.ts'));
    const locales = localesOf();
    const server = serverReasons();
    assert.ok(server.includes('depth') && listed.includes('depth'), 'the plant expects the reason depth');
    assert.deepEqual(drift({ server: [...server, 'fractional'], listed, keys, locales }),
      ["the server gives 'fractional' and the client does not list it", "UNIT_UNKNOWN_KEY has no sentence for 'fractional'"]);
    assert.deepEqual(drift({ server: server.filter(r => r !== 'depth'), listed, keys, locales }),
      ["the client lists 'depth' and the server never gives it", "UNIT_UNKNOWN_KEY words 'depth', which the server does not give as a cause of its own"]);
    assert.deepEqual(drift({ server, listed: listed.filter(r => r !== 'depth'), keys, locales }), ["the server gives 'depth' and the client does not list it"]);
    const { [keys['depth']]: _gone, ...pl } = locales['pl'];
    assert.deepEqual(drift({ server, listed, keys, locales: { ...locales, pl } }), [`pl.json has no '${keys['depth']}'`]);
    const unmapped = { ...keys }; delete unmapped['exponent'];
    assert.deepEqual(drift({ server, listed, keys: unmapped, locales }), ["UNIT_UNKNOWN_KEY has no sentence for 'exponent'"]);
  });
});
