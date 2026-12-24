/**
 * The skips of a test file whose condition depends on the user or the processor the test runs on.
 *
 * ## What it prevents
 *
 * A case skipped unless it ran as root or as uid 1000 ran in the local container, which runs as root, and never on GitHub, which runs as
 * another user: every local check was green and the Full run refused the skip. The cure is to tell the code under test which user it is dealing
 * with, not to skip.
 *
 * ## The rule
 *
 * The value of a `skip:` option and the condition of every `if` around a `.skip(...)` call are read with every name they use followed to its
 * declaration in the same file. Refused: the user's id or name, the processor's kind, `/proc/cpuinfo`. The platform is not: a Windows-only case
 * is known. Limits: a condition imported from another file is not followed, and a case that returns early without a skip is not seen.
 */
import { ts, parseSource, lineOf, walkEveryNode } from './syntax-tree.mjs';

/** What a skip may not depend on. */
const HOST_READ = /\b(?:getuid|geteuid|getgid|getegid|userInfo)\b|\b(?:process|os)\.arch\b|\/proc\/cpuinfo/;

/** @returns {{ line: number, reads: string }[]} one row per refused skip of `text`, the source of `file` */
export function hostBoundSkips(text, file) {
  // The names are followed inside the file only, so a file that mentions none of these reads cannot hold a refused skip and is not parsed.
  if (!HOST_READ.test(text)) return [];
  const sf = parseSource(file, text);
  const declared = new Map();
  walkEveryNode(sf, n => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) declared.set(n.name.text, n.initializer);
    if (ts.isFunctionDeclaration(n) && n.name && n.body) declared.set(n.name.text, n.body);
  });
  const readBy = (expr, seen = new Set()) => {
    const hit = HOST_READ.exec(expr.getText(sf))?.[0];
    if (hit) return hit;
    let found = null;
    walkEveryNode(expr, n => {
      if (found || !ts.isIdentifier(n) || seen.has(n.text) || !declared.has(n.text)) return;
      seen.add(n.text);
      found = readBy(declared.get(n.text), seen);
    });
    return found;
  };
  const out = [];
  const ask = (expr) => { const reads = readBy(expr); if (reads) out.push({ line: lineOf(sf, expr), reads }); };
  walkEveryNode(sf, n => {
    if (ts.isPropertyAssignment(n) && n.name.getText(sf) === 'skip') ask(n.initializer);
    if (ts.isShorthandPropertyAssignment(n) && n.name.text === 'skip' && declared.has('skip')) ask(declared.get('skip'));
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'skip') {
      // `if (cond) t.skip('why')`: the condition is the enclosing `if`'s.
      for (let p = n.parent; p; p = p.parent) if (ts.isIfStatement(p)) ask(p.expression);
    }
  });
  return out;
}
