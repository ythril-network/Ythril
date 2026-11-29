/**
 * The schema package converts a value between two UCUM units exactly, rounds once to the nearest double, and refuses what Ythril never
 * converts with one sentence per case (Q-990).
 *
 * ## The defect this prevents
 *
 * Every later ticket of plan D-92 (the schema mark, the converted value, the write doors, the filters, the record drawer and the RDF
 * export) converts units through this one module. A converter that rounds twice gives the server and a browser different bits for
 * one value, so a filter on the server and the hint in the drawer disagree; one that converts `{EUR}` into `{USD}` or `[pH]` into
 * `mol/L` compares what does not compare; and a parser without bounds lets one `10*99999` sent to a door stall the write.
 *
 * ## What is held
 *
 * - The design's 23 probe cases, each refusal with its sentence byte for byte. Every narrowing sentence says it is Ythril's rule.
 * - Correct rounding: a result is the double nearest the exact rational answer. The oracle is independent of the module: for
 *   integers below 2^53 IEEE division is itself correctly rounded, and above it the three doubles around a guess are compared with
 *   the exact answer in BigInt arithmetic.
 * - Annotated, arbitrary and logarithmic units convert only to the identical code, in `ucumConvert` and in `ucumComparable`.
 * - The parser's bounds (a `10*` power over 308, a code over 64 characters, parentheses nested 9 deep) refuse in under 10 ms, a miss
 *   tried once more alone before it is reported (pitfall-slow-load-reported-as-failure).
 * - Every unit of the shipped table resolves, read from the file itself, not from a list here.
 * - A fixed sample of 50 pairs answers the same twice, on two tables read apart (determinism).
 *
 * Run: node --test testing/standalone/ucum-converts-exactly-and-refuses-what-never-converts.test.js
 * (requires a prior `npm --prefix schema run build`)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as schema from '../../schema/dist/index.js';

const XML = readFileSync('schema/ucum/ucum-essence.xml', 'utf8');

/** value, from, to, then the number expected or the refusal's code and sentence. */
const CASES = [
  [600, 'g', 'kg', 0.6], [300, 'g', 'kg', 0.3], [0.1, 'kg', 'g', 100], [1, '[lb_av]', 'kg', 0.45359237], [1, '[mi_i]', 'km', 1.609344],
  [100, 'Cel', '[degF]', 212], [-40, 'Cel', '[degF]', -40], [0, 'Cel', 'K', 273.15], [32, '[degF]', 'Cel', 0], [1, 'm/s', 'km/h', 3.6],
  [1, 'L', 'cm3', 1000], [5, 'mg/dL', 'g/L', 0.05], [1, '10*3', '1', 1000], [1, 'kg.m/s2', 'N', 1], [1, '%', '1', 0.01],
  [1, '{EUR}', '{USD}', ['unit_not_convertible', '{EUR} and {USD} are not converted: Ythril compares a unit with an annotation only with the same unit.']],
  [1, '{EUR}', '%', ['unit_not_convertible', '{EUR} and % are not converted: Ythril compares a unit with an annotation only with the same unit.']],
  [7, '[pH]', '[pH]', 7],
  [7, '[pH]', 'mol/L', ['unit_not_convertible', '[pH] and mol/L are not converted: Ythril compares [pH] only with [pH].']],
  [1, 'm', 'kg', ['unit_not_convertible', 'm is a length and cannot be compared with kg. Use a mass unit such as g, kg or [lb_av].']],
  [1, '[IU]', 'mg', ['unit_not_convertible', '[IU] and mg are not converted: Ythril compares an arbitrary unit only with itself.']],
  [1, 'kilo', 'kg', ['unit_unknown', '"kilo" is not a UCUM unit. Did you mean kg, km or kL?']],
  [1, 'B[SPL]', 'B', ['unit_not_convertible', 'B[SPL] and B are not converted: Ythril compares B[SPL] only with B[SPL].']],
];

/** The exact rational a finite double is, as `{ n, d }` over BigInt. */
function exactOf(x) {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, x);
  const bits = view.getBigUint64(0);
  const sign = bits >> 63n ? -1n : 1n;
  const exp = Number((bits >> 52n) & 0x7ffn);
  const frac = bits & ((1n << 52n) - 1n);
  const mant = exp === 0 ? frac : frac | (1n << 52n);
  const e = (exp === 0 ? -1074 : exp - 1075);
  return e >= 0 ? { n: sign * (mant << BigInt(e)), d: 1n } : { n: sign * mant, d: 1n << BigInt(-e) };
}
/** |a - n/d| compared as cross-multiplied BigInts: the distance of double `x` from `n/d`, scaled by `d * x.d`. */
function distance(x, n, d) {
  const e = exactOf(x);
  const diff = e.n * d - n * e.d;
  return { num: diff < 0n ? -diff : diff, den: e.d * d };
}
/** The double nearest `n/d` (positive), ties to even, found by comparing the guess and its two neighbours exactly. */
function nearestDouble(n, d) {
  const guess = Number(n) / Number(d);
  const view = new DataView(new ArrayBuffer(8));
  const step = (x, k) => { view.setFloat64(0, x); view.setBigUint64(0, view.getBigUint64(0) + BigInt(k)); return view.getFloat64(0); };
  const candidates = [-2, -1, 0, 1, 2].map(k => step(guess, k));
  let best = candidates[0];
  for (const c of candidates.slice(1)) {
    const a = distance(c, n, d), b = distance(best, n, d);
    const cmp = a.num * b.den - b.num * a.den;
    if (cmp < 0n || (cmp === 0n && (exactOf(c).n & 1n) === 0n && c !== best)) best = c;
  }
  return best;
}

describe('ucum converts exactly and refuses what never converts', () => {
  it('the probe\'s 23 cases: each value, and each refusal with its code and sentence', () => {
    assert.equal(typeof schema.ucumConvert, 'function', 'the package exports no ucumConvert');
    assert.equal(CASES.length, 23);
    for (const [value, from, to, want] of CASES) {
      if (typeof want === 'number') {
        assert.equal(schema.ucumConvert(value, from, to), want, `${value} ${from} to ${to}`);
        continue;
      }
      assert.throws(() => schema.ucumConvert(value, from, to), (e) => {
        assert.ok(e instanceof schema.UcumRefused, `${from} to ${to} threw ${e}`);
        assert.equal(e.code, want[0], `${from} to ${to}`);
        assert.equal(e.sentence, want[1], `${from} to ${to}`);
        return true;
      }, `${from} to ${to} was converted`);
      const comparable = schema.ucumComparable(from, to);
      assert.notEqual(comparable, true, `ucumComparable says ${from} and ${to} compare`);
      assert.equal(comparable.sentence, want[1], `ucumComparable's sentence for ${from} to ${to}`);
      assert.equal(schema.ucumRefusalSentence(comparable), want[1], 'the renderer gives the refusal\'s own sentence');
    }
  });

  it('rounds once, correctly: 1 g to [lb_av] is the double nearest 1/453.59237, and so are results whose rational passes 2^53', () => {
    assert.equal(schema.ucumConvert(1, 'g', '[lb_av]'), 100000000 / 45359237);
    // [lb_av] is 453.59237 g exactly: a cube or fifth power of it is a rational far above 2^53 on both sides.
    const cases = [
      [1, '[lb_av]3', 'g3', 45359237n ** 3n, 10n ** 15n],
      [1, 'g3', '[lb_av]3', 10n ** 15n, 45359237n ** 3n],
      [1, 'g5', '[lb_av]5', 10n ** 25n, 45359237n ** 5n],
      [0.1, 'kg', '[lb_av]', 10n ** 7n, 45359237n],
      [7, 'g2', '[lb_av]2', 7n * 10n ** 10n, 45359237n ** 2n],
    ];
    for (const [value, from, to, n, d] of cases) assert.equal(schema.ucumConvert(value, from, to), nearestDouble(n, d), `${value} ${from} to ${to}`);
  });

  it('annotated, arbitrary and logarithmic units compare only with the identical code, in both functions', () => {
    for (const code of ['{EUR}', 'kg{total}', '[IU]', '[pH]', 'B[SPL]', 'dB']) {
      assert.equal(schema.ucumComparable(code, code), true, `${code} with itself`);
      assert.equal(schema.ucumConvert(3, code, code), 3, `${code} with itself`);
    }
    for (const [a, b] of [['kg{total}', 'kg'], ['kg', 'kg{total}'], ['[IU]', '[IU]/L'], ['B', 'dB'], ['[pH]', '[pH]{x}'], ['Np', 'B']]) {
      const refusal = schema.ucumComparable(a, b);
      assert.equal(refusal.code, 'unit_not_convertible', `${a} and ${b}`);
      assert.match(refusal.sentence, /Ythril compares/, `the sentence for ${a} and ${b} says the rule is Ythril's`);
      assert.throws(() => schema.ucumConvert(1, a, b), schema.UcumRefused, `${a} to ${b}`);
    }
  });

  it('the parser\'s bounds refuse in under 10 ms each', () => {
    const codes = ['10*99999', 'm.'.repeat(32) + 'm', `${'('.repeat(9)}m${')'.repeat(9)}`];
    assert.equal(codes[1].length, 65);
    for (const code of codes) {
      const timed = () => { const t = performance.now(); const r = schema.readUcum(code); return { r, ms: performance.now() - t }; };
      let { r, ms } = timed();
      if (ms >= 10) { console.log(`retry: ${code.slice(0, 20)} took ${ms.toFixed(1)} ms`); ({ r, ms } = timed()); }
      assert.equal(r.refused, true, `${code} was read`);
      assert.equal(r.code, 'unit_unknown', code);
      assert.ok(ms < 10, `${code.slice(0, 20)} took ${ms.toFixed(1)} ms`);
    }
    // At the bounds, the code is read.
    assert.equal(schema.readUcum(`${'('.repeat(8)}m${')'.repeat(8)}`).refused, undefined);
    assert.equal(schema.readUcum('10*308').refused, undefined);
  });

  it('every unit of the shipped table resolves', () => {
    const codes = [...XML.matchAll(/<(?:base-unit|unit)\s+Code="([^"]+)"/g)].map(m => m[1]);
    assert.ok(codes.length >= 300, `read only ${codes.length} unit codes from the file`);
    const failed = codes.filter(c => schema.readUcum(c).refused).map(c => `${c}: ${schema.readUcum(c).sentence}`);
    assert.deepEqual(failed, []);
  });

  it('a sample of 50 pairs answers the same twice, on two tables read apart', () => {
    const units = ['g', 'kg', 'mg', '[lb_av]', '[oz_av]', 'm', 'km', '[mi_i]', '[ft_i]', 'Cel', 'K', '[degF]', 'L', 'mL', 'cm3', '{EUR}', '[pH]', '[IU]', 'kilo', 'm/s', 'km/h', 'N', 'kg.m/s2', '%', '1'];
    const pairs = [];
    for (let i = 0; pairs.length < 50; i++) pairs.push([units[i % units.length], units[(i * 7 + 3) % units.length]]);
    const run = (table) => pairs.map(([a, b]) => { try { return String(schema.ucumConvert(1.5, a, b, table)); } catch (e) { return e.sentence; } }).join('\n');
    const one = run(schema.readUcumTable(XML));
    const two = run(schema.readUcumTable(XML));
    assert.equal(one, two);
    assert.equal(run(undefined), one, 'the default table answers as a table read from the file');
  });
});
