/**
 * Every component template the client has: the inline `template:` strings of tracked, non-spec `.ts` sources and every tracked `.html`
 * file under `src/app`, each with its comments removed and the line of the file it starts on.
 *
 * ## Why this exists
 *
 * A gate about what a template SAYS (a placeholder, a label, a binding) needs the template text and a line to report, and each one
 * had its own hand-written pull of `template: \`...\``. Written once here, with the part a hand copy drops inside it: a floor, so that
 * a changed spelling of `template:` (or a move to `.html` files that the listing missed) yields a throw and not an empty list that every
 * loop passes over.
 *
 * Comments are stripped by the stripper every source gate uses, which keeps every newline, so a line computed on a template's text
 * plus `startLine` is the line in the original file. Sources come from `git ls-files` (`trackedAppSources`), never readdir.
 *
 * `declaresRequiredInput` says the component's class has an input NAMED `required` (the properties editor's list of required keys): a
 * field inside such a template may be required without a `required` attribute on its element.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { CLIENT_ROOT, trackedAppSources } from './tracked-sources';
import { stripComments } from './strip-comments';

export interface ComponentTemplate {
  /** Relative to `client/`, forward slashes. */
  file: string;
  /** The template's text, comments blanked. */
  text: string;
  /** The line of `file` the text begins on (1-based). */
  startLine: number;
  declaresRequiredInput: boolean;
}

/** Far below the real count; it tells "none found" from "found". */
const FLOOR = 40;

const lineAt = (src: string, index: number): number => src.slice(0, index).split('\n').length;

export function componentTemplates(): ComponentTemplate[] {
  const out: ComponentTemplate[] = [];
  for (const file of trackedAppSources()) {
    const src = stripComments(readFileSync(resolve(CLIENT_ROOT, file), 'utf8'));
    const declaresRequiredInput = /@Input\(\)\s+required\b|\brequired\s*=\s*input\b|\brequired\s*=\s*input\.required\b/.test(src);
    for (const m of src.matchAll(/\btemplate:\s*`/g)) {
      const from = m.index! + m[0].length;
      let end = from;
      while (end < src.length && !(src[end] === '`' && src[end - 1] !== '\\')) end++;
      out.push({ file, text: src.slice(from, end), startLine: lineAt(src, from), declaresRequiredInput });
    }
  }
  const html = execFileSync('git', ['ls-files', 'src/app'], { cwd: CLIENT_ROOT, encoding: 'utf8' })
    .split('\n').map(l => l.trim().replace(/\\/g, '/')).filter(p => p.endsWith('.html'));
  for (const file of html) {
    out.push({ file, text: stripComments(readFileSync(resolve(CLIENT_ROOT, file), 'utf8')), startLine: 1, declaresRequiredInput: false });
  }
  if (out.length < FLOOR) {
    throw new Error(`found ${out.length} component templates - fewer than ${FLOOR}, so the spelling of \`template:\` changed or the listing failed, and a gate over them would report clean about nothing.`);
  }
  return out;
}

/** One opening tag of a template: its name, its attribute text (quoted values kept), and the line it is on. */
export interface TemplateElement { name: string; attrs: string; line: number }

/**
 * The opening tags of `input`, `textarea`, `select` and every custom element (`app-*`) in a template. A `>` inside a quoted binding
 * does not end the tag.
 */
export function formElements(t: ComponentTemplate): TemplateElement[] {
  const tag = /<(input|textarea|select|[a-z][a-z0-9]*(?:-[a-z0-9]+)+)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
  return [...t.text.matchAll(tag)].map(m => ({ name: m[1]!, attrs: m[2]!, line: t.startLine + lineAt(t.text, m.index!) - 1 }));
}

/** An opening tag: its name and its attribute text, a `>` inside a quoted value not ending it. */
const OPENING_TAG = /<([a-z][a-z0-9]*(?:-[a-z0-9]+)*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;

/**
 * Every opening tag of a template, whatever its name. For a rule about an attribute that any element can carry (an event binding), where
 * `buttonElements` would see only the buttons.
 */
export function allElements(t: ComponentTemplate): TemplateElement[] {
  return [...t.text.matchAll(OPENING_TAG)].map(m => {
    const [, name = '', attrs = ''] = m;
    return { name, attrs, line: t.startLine + lineAt(t.text, m.index!) - 1 };
  });
}

/** The element says it is a button: `role="button"`, or the same bound as a literal (`[attr.role]="'button'"`). */
export function hasButtonRole(attrs: string): boolean {
  return /(^|\s)(?:role\s*=\s*(?:"button"|'button')|\[(?:attr\.)?role\]\s*=\s*(?:"\s*'button'\s*"|'\s*"button"\s*'))/.test(attrs);
}

/** A button of a template: a `<button>`, or any element with `role="button"` (also bound as `[attr.role]="'button'"`), with its content up to its own closing tag. */
export interface TemplateButton extends TemplateElement {
  /** The markup between the opening tag and its matching closing tag (empty for a self-closing element). */
  body: string;
  /** The `@for` block the button sits in, if any (the innermost one's header, e.g. `@for (t of tags; track t)`). */
  inFor: string | null;
  /** Every `@for` header around the button, the innermost first (a name may read an outer loop's item). */
  forHeaders: string[];
}

/** The index ranges of every `@for (...) { ... }` body of a template, with its header. Braces are counted; quoted `{` in a binding pairs up. */
function forBlocks(text: string): { from: number; to: number; header: string }[] {
  const out: { from: number; to: number; header: string }[] = [];
  for (const m of text.matchAll(/@for\s*\(/g)) {
    let i = m.index! + m[0].length;
    for (let depth = 1; i < text.length && depth > 0; i++) depth += text[i] === '(' ? 1 : text[i] === ')' ? -1 : 0;
    const header = text.slice(m.index!, i);
    while (i < text.length && /\s/.test(text[i]!)) i++;
    if (text[i] !== '{') continue;
    const from = i;
    for (let depth = 0; i < text.length; i++) {
      if (text[i] === '{') depth++;
      else if (text[i] === '}' && --depth === 0) break;
    }
    out.push({ from, to: i, header });
  }
  return out;
}

/**
 * Every button of a template: each `<button>` and each element carrying `role="button"`, with its attributes (quoted values kept, so a `>`
 * inside a binding does not end the tag), its body up to the matching closing tag (nested elements of the same name counted), and the
 * innermost `@for` around it.
 */
export function buttonElements(t: ComponentTemplate): TemplateButton[] {
  const out: TemplateButton[] = [];
  const fors = forBlocks(t.text);
  for (const m of t.text.matchAll(OPENING_TAG)) {
    const [, name = '', openAttrs = ''] = m;
    let attrs = openAttrs;
    if (name !== 'button' && !hasButtonRole(attrs)) continue;
    const selfClosing = attrs.trimEnd().endsWith('/');
    if (selfClosing) attrs = attrs.trimEnd().slice(0, -1);
    const start = m.index! + m[0].length;
    let body = '';
    if (!selfClosing) {
      const same = new RegExp(`<${name}\\b((?:[^>"']|"[^"]*"|'[^']*')*)>|</${name}\\s*>`, 'g');
      same.lastIndex = start;
      let depth = 1;
      let end = t.text.length;
      for (let n = same.exec(t.text); n; n = same.exec(t.text)) {
        if (n[0].startsWith('</')) { if (--depth === 0) { end = n.index; break; } }
        else if (!n[1]!.trimEnd().endsWith('/')) depth++;
      }
      body = t.text.slice(start, end);
    }
    const around = fors.filter(f => f.from < m.index! && m.index! < f.to).sort((a, b) => b.from - a.from);
    out.push({ name, attrs, body, line: t.startLine + lineAt(t.text, m.index!) - 1, inFor: around[0]?.header ?? null, forHeaders: around.map(f => f.header) });
  }
  return out;
}
