/**
 * How much work a call makes, counted and not timed: how often the busiest piece of a module's code ran, and how many entries its searches went through.
 *
 * ## What it prevents
 *
 * A calculation that costs the cube of its input is quick for the ten types of a test and slow for the thousand of a real schema. A test that reads a clock
 * says so only on an idle machine, so it is given room until it says nothing. Counted work is the same number on every machine.
 *
 * Two counters, because each is blind where the other looks:
 * - the engine's own count of how often every block of the module ran (precise coverage, `node:inspector`): it sees plain loops, also those over arrays of
 *   numbers, and a call of `includes` over ten thousand names as one step;
 * - the entries that `includes`, `find`, `filter`, a spread and `Object.keys` go through: it sees those searches, and no plain loop.
 *
 * The engine counts only code it compiled after the counting began, so a counted module is loaded by {@link countedImport} and nowhere before it.
 */
import { Session } from 'node:inspector';

const SEARCHES = ['includes', 'indexOf', 'lastIndexOf', 'find', 'findIndex', 'findLast', 'findLastIndex', 'filter', 'some', 'every', 'map', 'flatMap', 'forEach', 'reduce'];
const BY_VALUE = new Set(['includes', 'indexOf', 'lastIndexOf']);
const LISTS = ['keys', 'entries', 'values'];

let session;
function post(method, params) {
  let answer, fault;
  session.post(method, params, (err, result) => { fault = err; answer = result; });
  if (fault) throw new Error(`${method}: ${fault.message}`);
  return answer;
}

/** Imports a module whose work is to be counted. */
export async function countedImport(url) {
  if (!session) {
    session = new Session();
    session.connect();
    post('Profiler.enable');
    post('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
  }
  return import(url);
}

/** Runs `run` with every built-in search counting the entries it goes through; the built-ins are put back whatever happens. */
function countingSearches(run) {
  const proto = Array.prototype, indexOf = proto.indexOf, iterate = proto[Symbol.iterator];
  const real = [...SEARCHES.map(name => [proto, name, proto[name]]), [proto, Symbol.iterator, iterate], ...LISTS.map(name => [Object, name, Object[name]])];
  const put = (on, name, value) => Object.defineProperty(on, name, { value, writable: true, configurable: true, enumerable: false });
  let entries = 0;
  try {
    for (const [on, name, f] of real) {
      if (on === Object) put(on, name, (o) => { const list = f(o); entries += list.length; return list; });
      else if (name === Symbol.iterator) {
        put(on, name, function () {
          const inner = iterate.call(this);
          return { next() { const step = inner.next(); if (!step.done) entries += 1; return step; }, return(value) { return { done: true, value }; }, [Symbol.iterator]() { return this; } };
        });
      } else if (BY_VALUE.has(name)) {
        // How far the search went: to the hit, or through the whole list.
        put(on, name, function (...args) { const found = f.apply(this, args), at = name === 'includes' ? (found ? indexOf.call(this, args[0]) : -1) : found; entries += at < 0 ? this.length : at + 1; return found; });
      } else put(on, name, function (g, ...rest) { return f.call(this, typeof g === 'function' ? function (...args) { entries += 1; return g.apply(this, args); } : g, ...rest); });
    }
    const value = run();
    return { value, entries };
  } finally {
    for (const [on, name, f] of real) put(on, name, f);
  }
}

/**
 * The work `run` makes in the modules `own` says yes to (by their URL): `most` is the larger of the two counts, `mostOf` says in words which one that is,
 * `busiest` names the function of the block that ran most often, and `value` is what `run` returned.
 */
export function workOf(run, own) {
  if (!session) throw new Error('load the module with countedImport first: the engine counts only what it compiled after that');
  post('Profiler.takePreciseCoverage');
  const { value, entries } = countingSearches(run);
  let blocks = 0, busiest = '';
  for (const script of post('Profiler.takePreciseCoverage').result) {
    if (!own(script.url)) continue;
    for (const f of script.functions) for (const range of f.ranges) if (range.count > blocks) { blocks = range.count; busiest = f.functionName || '(a function without a name)'; }
  }
  if (blocks === 0) throw new Error('not one block of the counted modules ran');
  return { value, most: Math.max(blocks, entries), mostOf: entries > blocks ? 'entries searched' : `runs of a block of ${busiest}`, blocks, entries, busiest };
}

/** The most steps one thing may cost, whatever its shape: room for a constant factor. */
const STEPS_FOR_EACH = 100;
/** How many times the smaller size's steps one thing may cost at the larger size. A walk that starts again for each name costs twice as many where the size doubles. */
const GROWTH = 1.25;

/**
 * Does the work of `of(n)` follow the size at the two `sizes`: `of` answers the `things` its work is held against, what to `run`, and what has to hold for
 * the `value` it returns (`check`). Fails when one thing costs more at the larger size than at the smaller, or more than any constant factor explains.
 */
export function followsTheSize(what, sizes, own, of) {
  const each = sizes.map(n => {
    const { things, run, check } = of(n), { value, most, mostOf } = workOf(run, own), steps = most / things;
    if (steps > STEPS_FOR_EACH) throw new Error(`${what}, at ${n}: ${most} steps for ${things} things, ${steps.toFixed(1)} for each, at most ${STEPS_FOR_EACH} are allowed (${mostOf})`);
    check?.(value);
    return { steps, mostOf };
  });
  if (each[1].steps > GROWTH * each[0].steps) {
    throw new Error(`${what}: one thing costs ${each[0].steps.toFixed(1)} steps at ${sizes[0]} (${each[0].mostOf}) and ${each[1].steps.toFixed(1)} at ${sizes[1]} (${each[1].mostOf}), at most ${GROWTH} times as many are allowed`);
  }
}
