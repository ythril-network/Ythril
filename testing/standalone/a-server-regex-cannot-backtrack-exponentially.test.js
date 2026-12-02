/**
 * No regular expression literal in the server's code quantifies a group that itself holds an unbounded quantifier, the shape that
 * backtracks exponentially on a text it does not match (`(?:(?:PREFIX|BASE)\b[^{]*?)*`, `(a+)+`).
 *
 * ## The failure that bought it (Q-1016)
 *
 * The check that tells a SPARQL Update from a broken view query ran `^\s*(?:(?:PREFIX|BASE)\b[^{]*?)*\b(?:INSERT|...)\b` on the main
 * thread. Forty bare `PREFIX ` tokens took 142 s to judge, so any token able to save a view could stall every request and every sync.
 * The schema package's `hasReDoSRisk` judges patterns callers send; it reads only the innermost group, so it passed this one. This gate
 * reads every literal the server runs, from the repository (`readTrackedSources` over `SERVER_CODE_ROOTS`), so a new file is covered.
 *
 * ## What it judges
 *
 * A group is closed by `)` and followed by `*`, `+` or `{n,}` (unbounded); it is refused when its body holds an unbounded quantifier of
 * its own, at any depth. Character classes and escapes are read as one atom each. A bounded outer quantifier (`?`, `{2}`, `{1,3}`) is
 * not refused: its backtracking is polynomial in the text. Nor is a group whose every repetition starts or ends with one unquantified
 * literal character that no class, class escape or `.` in its body can match (`(?:-[a-z0-9]+)*`, `([a-z-]+\.)+`): that separator fixes
 * where each repetition ends, so the text splits one way only. An exception is named in the `.allow.json` beside this file, by file and
 * literal, with its reason and a review date.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { readTrackedSources, SERVER_CODE_ROOTS } from './_sources.mjs';

const ALLOW = JSON.parse(readFileSync(fileURLToPath(new URL('./a-server-regex-cannot-backtrack-exponentially.allow.json', import.meta.url)), 'utf8')).entries;

/** Whether a quantifier starts at `i` of a pattern, and whether it is unbounded, with the index after it. */
function quantifierAt(src, i) {
  const c = src[i];
  if (c === '*' || c === '+') return { unbounded: true, end: i + 1 + (src[i + 1] === '?' ? 1 : 0) };
  if (c === '?') return { unbounded: false, end: i + 1 };
  if (c === '{') {
    const m = /^\{(\d+)(,(\d*))?\}\??/.exec(src.slice(i));
    if (m) return { unbounded: m[2] !== undefined && m[3] === '', end: i + m[0].length };
  }
  return undefined;
}

/** The escapes that stand for a set of characters, not for one: an atom made of one can match a separator. */
const CLASS_ESCAPES = new Set(['d', 'D', 'w', 'W', 's', 'S', 'p', 'P']);
/** The escapes that match no character (assertions): they are no atom. */
const ASSERTION_ESCAPES = new Set(['b', 'B']);

/**
 * The offsets of the groups in `src` (a pattern's source) that an unbounded quantifier repeats while their body holds an unbounded
 * quantifier, except a group whose every repetition starts or ends with one literal character no other atom of its body can match (a
 * separator, `(?:-[a-z0-9]+)*`): each repetition's boundary is then fixed, so the text splits one way only and the match is linear. The
 * schema package's `hasReDoSRisk` spares the same shape.
 */
function nestedUnboundedGroups(src, flags = '') {
  const unicode = /[uv]/.test(flags) ? 'u' : '';
  const found = [];
  /**
   * One entry per open group: where it opened, whether its body holds an unbounded quantifier, its first and last atom at its own level
   * (`{ literal, quantified }`, `literal` a character or null), and a test per atom of its body, at any depth, with the atom it belongs
   * to (a literal, a class, a class escape, `.`).
   */
  const open = [];
  const top = () => open[open.length - 1];
  const addAtom = (atom) => {
    const g = top();
    if (!g) return;
    if (!g.first) g.first = atom;
    g.last = atom;
  };
  const setMatcher = (test, atom) => top()?.matchers.push({ test, atom });
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    let atom;
    if (c === '\\') {
      const e = src[i + 1];
      i += 2;
      if (ASSERTION_ESCAPES.has(e)) continue;
      if (CLASS_ESCAPES.has(e)) {
        if ((e === 'p' || e === 'P') && src[i] === '{') i = src.indexOf('}', i) + 1;
        const re = new RegExp(src.slice(src.lastIndexOf('\\', i - 1), i), 'u');
        atom = { literal: null, quantified: false };
        setMatcher((ch) => re.test(ch), atom);
      } else {
        atom = { literal: /[a-zA-Z0-9]/.test(e) ? null : e, quantified: false };
        if (atom.literal !== null) setMatcher((ch) => ch === e, atom);
      }
    } else if (c === '[') {
      const start = i;
      i++;
      if (src[i] === '^') i++;
      if (src[i] === ']') i++;
      while (i < src.length && src[i] !== ']') i += src[i] === '\\' ? 2 : 1;
      i++;
      const re = new RegExp(src.slice(start, i), unicode);
      atom = { literal: null, quantified: false };
      setMatcher((ch) => re.test(ch), atom);
    } else if (c === '(') {
      const prefix = /^\((\?(:|=|!|<=|<!|<[A-Za-z_$][\w$]*>))?/.exec(src.slice(i))[0];
      open.push({ at: i, inner: false, first: null, last: null, matchers: [] });
      i += prefix.length;
      continue;
    } else if (c === ')') {
      const group = open.pop();
      i++;
      const q = quantifierAt(src, i);
      if (q) i = q.end;
      if (!group) continue;
      if (q?.unbounded && group.inner && !separated(group)) found.push(group.at);
      const parent = top();
      if (parent) {
        if (group.inner || q?.unbounded) parent.inner = true;
        parent.matchers.push(...group.matchers);
        addAtom({ literal: null, quantified: !!q });
      }
      continue;
    } else if (c === '^' || c === '$' || c === '|') {
      i++;
      continue;
    } else if (c === '.') {
      i++;
      atom = { literal: null, quantified: false };
      setMatcher(() => true, atom);
    } else {
      i++;
      atom = { literal: c, quantified: false };
      setMatcher((ch) => ch === c, atom);
    }
    const q = quantifierAt(src, i);
    if (q) {
      if (q.unbounded && top()) top().inner = true;
      atom.quantified = true;
      i = q.end;
    }
    addAtom(atom);
  }
  return found;
}

/**
 * Whether a group's repetitions start or end with one literal character that no other atom of its body (a literal, a class, a class
 * escape, `.`) can match.
 */
function separated(group) {
  return [group.first, group.last].some(a => a && a.literal !== null && !a.quantified
    && !group.matchers.some(m => m.atom !== a && m.test(a.literal)));
}

/** Every regular expression literal of one source file, with its line. */
function regexLiterals(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const out = [];
  const visit = (node) => {
    if (node.kind === ts.SyntaxKind.RegularExpressionLiteral) {
      const literal = node.text;
      const close = literal.lastIndexOf('/');
      out.push({ literal, pattern: literal.slice(1, close), flags: literal.slice(close + 1), line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1 });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

describe('no regex the server runs can backtrack exponentially', () => {
  it('the judge refuses a quantified group holding an unbounded quantifier, and only that', () => {
    const refused = ['(?:(?:PREFIX|BASE)\\b[^{]*?)*\\bINSERT', '(a+)+$', '(a*)*b', '(?:a+b?)+$', '(?:a+a)+$', '(x+){2,}', '(\\d+)+$', '(?:-[a-z-]+)*$',
      '(?:.+-)*$', '(?:-?[a-z]+)*$', '(?<n>\\w+\\.?)+$'];
    const passed = ['^(?:PREFIX|BASE)\\s+', '(ab)+c', '(a+)?', '(a+){1,3}', '[(a+)]+', '\\(a+\\)+', '(a)+b*', '[^)]+\\)+', '((ab)+c)+$',
      '(?:-[a-z0-9]+)*$', '([a-z0-9-]+\\.)+[a-z]{2,}$', '(\\/[a-z][a-z_-]*)*$'];
    for (const p of refused) assert.notDeepEqual(nestedUnboundedGroups(p), [], `${p} is refused`);
    for (const p of passed) assert.deepEqual(nestedUnboundedGroups(p), [], `${p} passes`);
  });

  it('every literal under the server code roots passes, or is named in the allowlist with a reason and a review date', () => {
    const today = new Date().toISOString().slice(0, 10);
    for (const entry of ALLOW) {
      assert.ok(entry.reason && entry.reason.length > 20, `allowlist entry ${entry.file} ${entry.literal} gives a reason`);
      assert.ok(entry.reviewBy >= today, `allowlist entry ${entry.file} ${entry.literal} was due for review on ${entry.reviewBy}`);
    }
    const hits = [];
    let literals = 0;
    const sources = readTrackedSources(SERVER_CODE_ROOTS, { specs: false });
    for (const { file, text } of sources) {
      for (const r of regexLiterals(file, text)) {
        literals++;
        if (nestedUnboundedGroups(r.pattern, r.flags).length === 0) continue;
        if (ALLOW.some(a => a.file === file && a.literal === r.literal)) continue;
        hits.push(`${file}:${r.line} ${r.literal}`);
      }
    }
    assert.ok(literals > 200, `the scan read ${literals} regex literals; a broken scan reads none`);
    const stale = ALLOW.filter(a => !sources.some(s => s.file === a.file && s.text.includes(a.literal)));
    assert.deepEqual(stale.map(a => `${a.file} ${a.literal}`), [], 'an allowlist entry names a literal the file no longer holds');
    assert.deepEqual(hits, [], 'a quantified group holding an unbounded quantifier backtracks exponentially on a text it does not match: '
      + 'rewrite it as a scan or a flat pattern, or name it in the allowlist with why it cannot be reached by a caller');
  });
});
