/**
 * Which `effect(` callbacks open a subscription and never register a cleanup: the one question
 * `an-effect-that-subscribes-registers-its-cleanup.test.js` asks of every client source.
 *
 * ## What it prevents
 *
 * An effect runs again when a signal it read changes. A `.subscribe(` opened in it and never cancelled is still open when the next run opens
 * another, so two reads are in flight and the slower lands last (bundle-430: the Data model tab showed the previous space's model after a space
 * switch). The callback's cleanup registration (`effect((onCleanup) => { ... onCleanup(() => sub.unsubscribe()); })`) is what cancels it.
 *
 * ## How it reads
 *
 * - **Comments are blanked, not stripped** (`blankComments`), so an offset in the blanked text is the offset in the file and a reported line is the
 *   file's line; a comment that names `onCleanup(` or `.subscribe(` is not code.
 * - **Strings are blanked too**, so a string that says `.subscribe(` is not a call and a parenthesis in one is not structure. The callback is bounded
 *   by its parentheses, not by a character count.
 * - **The cleanup is the callback's first parameter, by the name it gives it** (`onCleanup`, `cancel`, ...): the rule holds when that name is CALLED in
 *   the body. A parameter nothing calls, or no parameter, registers nothing.
 * - **Only the bare call `effect(`**: not `afterRenderEffect(`, not `obj.effect(`.
 *
 * Text only, built-ins only (so the preflight can run it with the source stage, before any build). A regular-expression literal holding a quote
 * or a parenthesis is not understood by the scan (the limit `blankComments` documents).
 */
import { blankComments } from './_strip-comments.mjs';

/** `code` with the inside of every string and template literal blanked (length and newlines kept): what a string says is not code, and a paren or quote in one is not structure. */
function blankStrings(code) {
  let out = '';
  for (let i = 0; i < code.length;) {
    const q = code[i];
    if (q !== '"' && q !== "'" && q !== '`') { out += code[i++]; continue; }
    out += q;
    i++;
    while (i < code.length && code[i] !== q) {
      const width = code[i] === '\\' ? 2 : 1;
      for (let k = 0; k < width && i < code.length; k++, i++) out += code[i] === '\n' ? '\n' : ' ';
    }
    if (i < code.length) out += code[i++];
  }
  return out;
}

/** The index of the `)` that closes the `(` at `open`, or -1 when the text ends first. */
function closingParen(text, open) {
  let depth = 0;
  for (let j = open; j < text.length; j++) {
    if (text[j] === '(') depth++;
    else if (text[j] === ')' && --depth === 0) return j;
  }
  return -1;
}

const lineAt = (text, at) => text.slice(0, at).split('\n').length;

/** Every bare `effect(` call in `source`: `{ line, text, param }`, `text` the callback (comments and the inside of strings blanked) and `param` the name its first parameter gives the cleanup, or `null`. */
export function effectCallsOf(source) {
  const code = blankStrings(blankComments(String(source)));
  const calls = [];
  for (const m of code.matchAll(/(?<![.\w$])effect\s*\(/g)) {
    const open = m.index + m[0].length - 1;
    const close = closingParen(code, open);
    const text = code.slice(open + 1, close === -1 ? code.length : close);
    const param = /^\s*(?:async\s*)?(?:\(\s*([\w$]+)|([\w$]+)\s*=>)/.exec(text);
    calls.push({ line: lineAt(code, m.index), text, param: param ? (param[1] ?? param[2]) : null });
  }
  return calls;
}

/** The effects in `source` whose callback calls `.subscribe(` and never calls its cleanup registration: `{ line, snippet }`, `line` the line of the `effect(` call. */
export function effectsThatSubscribeWithoutCleanup(source) {
  const found = [];
  for (const { line, text, param } of effectCallsOf(source)) {
    if (!/\.\s*subscribe\s*\(/.test(text)) continue;
    const body = text.slice(text.indexOf('=>') + 2);
    const registers = param !== null && new RegExp(`(?<![.\\w$])${param.replace(/\$/g, '\\$')}\\s*\\(`).test(body);
    if (!registers) found.push({ line, snippet: text.replace(/\s+/g, ' ').trim().slice(0, 100) });
  }
  return found;
}
