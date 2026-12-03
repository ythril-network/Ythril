/**
 * Every icon-only button of the client has an accessible name, a list button names its item, and no button answers the mouse alone (Q-944).
 *
 * ## What it prevents
 *
 * A button whose content is only an icon (an icon component, an svg, an image, a spinner, or a glyph such as `×` or `⠿`) is announced as
 * "button" unless it carries `aria-label`, `[attr.aria-label]`, `[aria-label]` or `aria-labelledby`, or visually hidden text. A `title` alone is
 * not a name: it is a tooltip, which a screen reader may not read and a touch screen never shows; an empty `aria-label` names nothing. The same
 * holds for any element with `role="button"`.
 *
 * Inside an `@for`, the name must say which item the button acts on: ten "Remove" buttons in a row are one name heard ten times. A name that is
 * a literal, or does not read the loop's own item variable (a translation key with no parameter, a parameter that is not the item), is refused
 * there; `'key' | transloco: { name: item.name }` passes. A name bound to English words (`'Collapse ' + key`, not through `transloco`) is
 * refused anywhere: no language file can translate it.
 *
 * A name is a letter or a digit: a lone `-`, a dash or a glyph (`×`, `▾`, also one an interpolation picks by a condition) is no name. An
 * `<img>` with a non-empty `alt` names its button; an element is a button for `role="button"` or `[attr.role]="'button'"`.
 *
 * ANY element with `(mousedown)` and no `(click)` or `(keydown)` is refused, a button or not: it does nothing from Enter or Space, so the
 * chip removers of the reference fields were dead to the keyboard, and so were the pick items of the entity search and the tag input.
 *
 * ## Why it is one client-wide gate
 *
 * Its predecessor (Q-747) read a hand list of eleven conversion-page files and recognised an icon only by `<ph-icon`, `<svg` or a spinner class,
 * so the rest of the client and every one-glyph button (`×`, `⠿`) passed unread. This reads every tracked template through `componentTemplates()`
 * (inline `template:` strings and `.html` files, from `git ls-files`), with the quote-aware tag reader `buttonElements()`.
 *
 * ## Seen red
 *
 * Red at 364f59e54 (unchanged code) on all three rules: unnamed icon-only buttons (the reference fields' chip removers, the graph's and the
 * schema library's buttons with a title only, the enum chip remover with nothing), list buttons named "Remove" or "Delete entity" on every row
 * alike, and the chip removers and pick items that answered only `(mousedown)`.
 *
 * Red again at 62468e4c9 on the rules added after review: `literalName` on json-tree.component.ts:140 (`'Collapse '` and `'Expand '` bound
 * as English words), `mouseOnly` on entity-search.component.ts:228 and tag-input.component.ts:34 (`<div (mousedown)>` pick items, not
 * buttons, so the first reader never saw them). The other new rules (a glyph chosen by a condition, `<img alt>`, `[attr.role]`, the row's own
 * item in a list name) are pinned by planted templates; the client has no live site for them.
 *
 * What it cannot see: a name that is the text of a bound variable (`{{ s.label }}`), so the rung picker's "—" is pinned by its component spec.
 */
import { describe, expect, it } from 'vitest';
import { allElements, buttonElements, componentTemplates, type ComponentTemplate, type TemplateButton } from './component-templates';

/** Far below the counts at 364f59e54 (about 500 buttons, about 115 icon-only); they tell a reader that found nothing from a clean client. */
const BUTTON_FLOOR = 400;
const ICON_ONLY_FLOOR = 80;

/** Removes every control-flow wrapper (`@if (...) {`, `@else {`, `@for (...) {`, `@switch`, `@case`, `@default`, `@defer`, `@empty`...), `@let`, and stray braces. */
function withoutBlocks(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const at = /^@[a-z]+(\s+if)?\s*/.exec(s.slice(i));
    if (s[i] === '@' && at) {
      let j = i + at[0].length;
      if (at[0].startsWith('@let')) { while (j < s.length && s[j] !== ';') j++; i = j; continue; }
      if (s[j] === '(') {
        for (let depth = 0; j < s.length; j++) {
          depth += s[j] === '(' ? 1 : s[j] === ')' ? -1 : 0;
          if (depth === 0) { j++; break; }
        }
      }
      while (j < s.length && /\s/.test(s[j]!)) j++;
      if (s[j] === '{') { i = j; continue; }
    }
    out += s[i];
  }
  return out;
}

/** The button's content is icons and glyphs only: nothing a reader can say once tags, control flow and entities are gone. */
function isIconOnly(b: TemplateButton): boolean {
  if (/<ng-content\b|\[(innerHTML|textContent|innerText)\]/.test(b.body) || /\[(innerHTML|textContent|innerText)\]/.test(b.attrs)) return false;
  const text = literalInterpolationsRead(withoutBlocks(b.body))
    .replace(/<\/?[a-zA-Z][^\s/>]*((?:[^>"']|"[^"]*"|'[^']*')*)>/g, ' ')
    .replace(/&[a-zA-Z]+;|&#x?[0-9a-fA-F]+;/g, '•')
    .replace(/[{}]/g, '');
  return !/[\p{L}\p{N}]/u.test(text);
}

/**
 * `{{ open ? '▾' : '▸' }}` and `{{ '×' }}`: an interpolation that only picks between literals reads as those literals, so a glyph chosen by
 * a condition is still a glyph and not "text".
 */
function literalInterpolationsRead(s: string): string {
  return s.replace(/\{\{\s*(?:[^{}?'"]+\?\s*)?'([^']*)'\s*(?::\s*'([^']*)'\s*)?\}\}/g, (_, a: string, b?: string) => ` ${a} ${b ?? ''} `);
}

/** What names a button: `labelledby` (it points at text of its own), an Angular expression, or literal text. */
type Name = { kind: 'labelledby' } | { kind: 'expr'; expr: string; bound: boolean } | { kind: 'text' };

/** The name the attributes give, or null when nothing does (an empty `aria-label` names nothing; `title` never counts). */
function nameOf(attrs: string): Name | null {
  for (const m of attrs.matchAll(/(\[)?(?:attr\.)?aria-(label|labelledby)\]?\s*=\s*("[^"]*"|'[^']*')/g)) {
    const value = m[3]!.slice(1, -1).trim();
    if (value === '') continue;
    if (m[2] === 'labelledby') return { kind: 'labelledby' };
    if (m[1]) return { kind: 'expr', expr: value, bound: true };
    const inner = [...value.matchAll(/\{\{([\s\S]*?)\}\}/g)].map(x => x[1]!);
    return inner.length ? { kind: 'expr', expr: inner.join(' '), bound: false } : { kind: 'text' };
  }
  return null;
}

/** An `<img>` inside the button whose `alt` says something names the button, as its `aria-label` would. */
function imgAltName(body: string): Name | null {
  for (const img of body.matchAll(/<img\b((?:[^>"']|"[^"]*"|'[^']*')*)>/g)) {
    for (const m of img[1]!.matchAll(/(?<![\w-])(\[)?(?:attr\.)?alt\]?\s*=\s*("[^"]*"|'[^']*')/g)) {
      const value = m[2]!.slice(1, -1).trim();
      if (value !== '') return m[1] ? { kind: 'expr', expr: value, bound: true } : { kind: 'text' };
    }
  }
  return null;
}

/**
 * What names a row inside the `@for` blocks around a button: each loop's item variable, `$index` and its `let k = $index` aliases (a row
 * number is a row's own name), and an alias of an `@if (...; as t)` of the template (a card's type, read once above the list).
 */
function rowNames(headers: string[], template: string): string[] {
  const names = ['$index'];
  for (const h of headers) {
    const item = /^@for\s*\(\s*([\w$]+)\s+of\b/.exec(h)?.[1];
    if (item) names.push(item);
    for (const a of h.matchAll(/\blet\s+([\w$]+)\s*=\s*\$index\b/g)) names.push(a[1]!);
  }
  for (const a of template.matchAll(/;\s*as\s+([\w$]+)\s*\)/g)) names.push(a[1]!);
  return names;
}

/**
 * The name says which row it belongs to: it reads one of the row's names (a word inside a literal does not count, nor does `x.item`).
 * `aria-labelledby` points at text the row has; a literal says the same on every row.
 */
function namesItem(name: Name, rowNameList: string[]): boolean {
  if (name.kind === 'labelledby') return true;
  if (name.kind === 'text') return false;
  const bare = name.expr.replace(/'[^']*'/g, "''");
  return rowNameList.some(n => new RegExp(`(?<![\\w$.])${n.replace(/\$/g, '\\$')}(?![\\w$])`).test(bare));
}

/**
 * The expression with every piped operand taken out. A pipe has the lowest precedence, so `<operand> | transloco` is everything to its left
 * up to the group it is in (`'k.' + a | transloco` pipes the whole sum); what remains is what no language file can reach.
 */
function withoutTranslated(expr: string): string {
  let out = expr;
  for (const m of [...expr.matchAll(/\|\s*transloco\b/g)].reverse()) {
    let i = m.index!;
    for (let depth = 0; i > 0; i--) {
      const c = out[i - 1]!;
      if (c === ')' || c === ']' || c === '}') depth++;
      else if (c === '(' || c === '[' || c === '{') { if (depth === 0) break; depth--; }
      else if (c === ',' && depth === 0) break;
    }
    out = out.slice(0, i) + out.slice(m.index! + m[0].length);
  }
  return out;
}

/** A literal that reads as prose: it holds a letter and is capitalised, padded (`'Expand '`) or several words. A lone lowercase word is a code (`'fork'`), a key has a dot. */
const readsAsWords = (literal: string): boolean => {
  const inner = literal.slice(1, -1);
  return /\p{L}/u.test(inner) && (/^\p{Lu}/u.test(inner.trim()) || /\s/.test(inner.trim()) || inner !== inner.trim());
};

/** A name bound to English words outside `transloco` (`'Collapse ' + key`): the one name a language file cannot translate. */
const hasUntranslatedWords = (expr: string): boolean => [...withoutTranslated(expr).matchAll(/'[^']*'/g)].some(m => readsAsWords(m[0]));

export interface Finding { rule: 'unnamed' | 'list-name-omits-item' | 'mouse-only' | 'literal-name'; site: string }

const KEY_EVENT = /\((?:click|keydown|keyup)(?:\.[\w.]+)?\)/;

function findingsOf(t: ComponentTemplate): Finding[] {
  const out: Finding[] = [];
  const siteOf = (e: { name: string; attrs: string; line: number }): string => `${t.file}:${e.line} <${e.name}${e.attrs.replace(/\s+/g, ' ').trimEnd()}>`;
  for (const e of allElements(t)) {
    if (/\(mousedown[).]/.test(e.attrs) && !KEY_EVENT.test(e.attrs)) out.push({ rule: 'mouse-only', site: siteOf(e) });
  }
  for (const b of buttonElements(t)) {
    const own = nameOf(b.attrs);
    if (own?.kind === 'expr' && own.bound && hasUntranslatedWords(own.expr)) out.push({ rule: 'literal-name', site: siteOf(b) });
    if (!isIconOnly(b)) continue;
    const name = own ?? imgAltName(b.body);
    if (name === null) out.push({ rule: 'unnamed', site: siteOf(b) });
    else if (b.inFor && !namesItem(name, rowNames(b.forHeaders, t.text))) out.push({ rule: 'list-name-omits-item', site: siteOf(b) });
  }
  return out;
}

const tpl = (text: string, file = 'x.component.ts'): ComponentTemplate => ({ file, text, startLine: 1, declaresRequiredInput: false });
const rules = (text: string, file?: string): string[] => findingsOf(tpl(text, file)).map(f => f.rule);

describe('icon-only buttons are named, list buttons name their item, and no button answers the mouse alone', () => {
  it('reads every icon shape as icon-only and text as a name', () => {
    expect(rules('<button class="b" (click)="go()"><ph-icon name="x"/></button>'), 'an icon component').toEqual(['unnamed']);
    expect(rules('<button><svg viewBox="0 0 1 1"><path d="M0 0"/></svg></button>'), 'an svg').toEqual(['unnamed']);
    expect(rules('<button><img src="a.png" alt=""></button>'), 'an image with empty alt').toEqual(['unnamed']);
    expect(rules('<button><span class="spinner"></span></button>'), 'a spinner').toEqual(['unnamed']);
    expect(rules('<button (click)="close()">×</button>'), 'one glyph').toEqual(['unnamed']);
    expect(rules('<button>&times;</button>'), 'an entity').toEqual(['unnamed']);
    expect(rules('<button>⠿</button>'), 'a braille glyph').toEqual(['unnamed']);
    expect(rules('<button>—</button>'), 'a dash is no name').toEqual(['unnamed']);
    expect(rules('<button>-</button>'), 'a hyphen is no name').toEqual(['unnamed']);
    expect(rules('<button (click)="t()">{{ open ? \'▾\' : \'▸\' }}</button>'), 'a glyph picked by a condition').toEqual(['unnamed']);
    expect(rules('<button>{{ \'×\' }}</button>'), 'an interpolated literal glyph').toEqual(['unnamed']);
    expect(rules('<button>{{ open ? \'Hide\' : \'Show\' }}</button>'), 'a condition choosing words is text').toEqual([]);
    expect(rules('<button>A→Z</button>'), 'letters are text').toEqual([]);
    expect(rules('<button><ph-icon name="x"/>{{ label }}</button>'), 'an interpolation is text').toEqual([]);
    expect(rules('<button>Save</button>')).toEqual([]);
    expect(rules('<button><ph-icon name="x"/><span class="sr-only">{{ \'common.close\' | transloco }}</span></button>'), 'visually hidden text').toEqual([]);
    expect(rules('<button><ng-content/></button>'), 'projected content is unknown, not icon-only').toEqual([]);
  });

  it('counts only a real name: aria-label, its bindings and aria-labelledby; never title, never an empty label', () => {
    expect(rules('<button [attr.title]="t"><ph-icon name="x"/></button>'), 'a bound title alone').toEqual(['unnamed']);
    expect(rules('<button title="Close"><ph-icon name="x"/></button>'), 'a title alone').toEqual(['unnamed']);
    expect(rules('<button aria-label=""><ph-icon name="x"/></button>'), 'an empty aria-label').toEqual(['unnamed']);
    expect(rules('<button [attr.aria-label]=""><ph-icon name="x"/></button>'), 'an empty binding').toEqual(['unnamed']);
    expect(rules('<button aria-label="Close"><ph-icon name="x"/></button>')).toEqual([]);
    expect(rules('<button [attr.aria-label]="n"><ph-icon name="x"/></button>')).toEqual([]);
    expect(rules('<button [aria-label]="n"><ph-icon name="x"/></button>')).toEqual([]);
    expect(rules('<button aria-labelledby="h1"><ph-icon name="x"/></button>')).toEqual([]);
    expect(rules('<span role="button" tabindex="0" (click)="go()"><ph-icon name="x"/></span>'), 'role="button" is a button').toEqual(['unnamed']);
    expect(rules('<span role="button" aria-label="Go" (click)="go()"><ph-icon name="x"/></span>')).toEqual([]);
    expect(rules('<span [attr.role]="\'button\'" tabindex="0" (click)="go()"><ph-icon name="x"/></span>'), '[attr.role] bound to a literal is a button').toEqual(['unnamed']);
    expect(rules('<span [attr.role]="\'listitem\'"><ph-icon name="x"/></span>'), 'another bound role is not').toEqual([]);
    expect(rules('<button><img src="a.png" alt="Close"></button>'), 'an img alt names the button').toEqual([]);
    expect(rules('<button><img src="a.png" [alt]="label"></button>'), 'a bound img alt names the button').toEqual([]);
    expect(rules('<button><img src="a.png" data-alt="Close"></button>'), 'data-alt is not alt').toEqual(['unnamed']);
  });

  it('refuses a name bound to English words that no language file can translate', () => {
    const open = '<ph-icon name="x"/>';
    expect(rules(`<button [attr.aria-label]="(isOpen ? 'Collapse ' : 'Expand ') + (key ?? 'root')">${open}</button>`), 'literals joined in the template').toEqual(['literal-name']);
    expect(rules(`<button [attr.aria-label]="'Close'">${open}</button>`), 'a bound literal').toEqual(['literal-name']);
    expect(rules(`<button [attr.aria-label]="'Remove ' + ('common.x' | transloco)">${open}</button>`), 'a literal beside a translated part').toEqual(['literal-name']);
    expect(rules(`<button [attr.aria-label]="(isOpen ? 'k.collapse' : 'k.expand') | transloco: { name: key }">${open}</button>`), 'a ternary of keys piped').toEqual([]);
    expect(rules(`<button [attr.aria-label]="'k.close' | transloco">${open}</button>`)).toEqual([]);
    expect(rules(`<button [attr.aria-label]="'k.' + area | transloco">${open}</button>`), 'a pipe takes the whole sum').toEqual([]);
    expect(rules(`<button [attr.aria-label]="keepLabel(v, 'fork')">${open}</button>`), 'a lone code word is an argument, not prose').toEqual([]);
    expect(rules(`<button [attr.aria-label]="('k.a' | transloco) + ' ' + t.type">${open}</button>`), 'a space between two names').toEqual([]);
    expect(rules(`<button [attr.aria-label]="label()">${open}</button>`), 'a computed name').toEqual([]);
    expect(rules(`<button [attr.aria-label]="(cond() ? 'a.one' : 'a.two') | transloco">${open}</button>`), 'a call inside the piped group').toEqual([]);
    expect(rules(`<button [attr.aria-label]="'k.x' | transloco" (click)="go()">Save</button>`), 'a text button too').toEqual([]);
    expect(rules(`<button [attr.aria-label]="'Save'" (click)="go()">Save</button>`), 'a text button with a bound literal').toEqual(['literal-name']);
  });

  it('reads through every control-flow wrapper, quotes and a > inside an attribute', () => {
    for (const wrapped of [
      '@if (a && b(c)) { <ph-icon name="x"/> } @else if (d) { <ph-icon name="y"/> } @else { <ph-icon name="z"/> }',
      '@for (i of items; track i.id) { <ph-icon [name]="i.icon"/> } @empty { <ph-icon name="none"/> }',
      '@switch (mode) { @case (\'a\') { <ph-icon name="a"/> } @default { <ph-icon name="b"/> } }',
      '@defer (on viewport) { <ph-icon name="a"/> } @placeholder { <span class="spinner"></span> }',
      '@let open = isOpen(); <ph-icon [name]="open ? \'up\' : \'down\'"/>',
    ]) expect(rules(`<button>${wrapped}</button>`), wrapped).toEqual(['unnamed']);
    expect(rules('<button [disabled]="n > 3" title="a > b"><ph-icon name="x"/></button>'), 'a > inside quotes does not end the tag').toEqual(['unnamed']);
    expect(rules('<button [disabled]="n > 3" [attr.aria-label]="\'k\' | transloco"><ph-icon name="x"/></button>')).toEqual([]);
    expect(rules('<button\n  class="a"\n  aria-label="Close"\n><ph-icon name="x"/></button>'), 'attributes over several lines').toEqual([]);
  });

  it('reads an .html template like an inline one, and reports the line in the file', () => {
    const found = findingsOf({ file: 'x.component.html', text: '<div>\n\n  <button><ph-icon name="x"/></button>\n</div>', startLine: 1, declaresRequiredInput: false });
    expect(found.map(f => f.site)).toEqual(['x.component.html:3 <button>']);
    const inline = findingsOf({ file: 'y.component.ts', text: '\n<button>×</button>', startLine: 10, declaresRequiredInput: false });
    expect(inline.map(f => f.site)).toEqual(['y.component.ts:11 <button>']);
  });

  it('refuses a list button whose name omits its item', () => {
    const inFor = (button: string): string[] => rules(`@for (t of tags; track t) { <span>{{ t }}</span> ${button} }`);
    expect(inFor('<button [attr.aria-label]="\'common.remove\' | transloco"><ph-icon name="x"/></button>')).toEqual(['list-name-omits-item']);
    expect(inFor('<button aria-label="{{ \'common.remove\' | transloco }}"><ph-icon name="x"/></button>')).toEqual(['list-name-omits-item']);
    expect(inFor('<button aria-label="Remove"><ph-icon name="x"/></button>')).toEqual(['list-name-omits-item']);
    expect(inFor('<button [attr.aria-label]="\'tags.remove\' | transloco: { name: t }"><ph-icon name="x"/></button>')).toEqual([]);
    expect(inFor('<button [attr.aria-label]="removeLabel(t)"><ph-icon name="x"/></button>'), 'a computed name').toEqual([]);
    expect(inFor('<button [attr.aria-label]="\'tags.remove\' | transloco: { name: other }"><ph-icon name="x"/></button>'), 'a parameter that is not the item').toEqual(['list-name-omits-item']);
    expect(inFor('<button [attr.aria-label]="\'tags.remove\' | transloco: { name: store.t }"><ph-icon name="x"/></button>'), 'a member called like the item').toEqual(['list-name-omits-item']);
    expect(inFor('<button [attr.aria-label]="removeLabel()"><ph-icon name="x"/></button>'), 'a computed name that never reads the item').toEqual(['list-name-omits-item']);
    expect(inFor('<button [attr.aria-label]="\'t\' | transloco"><ph-icon name="x"/></button>'), 'the item letter inside a literal').toEqual(['list-name-omits-item']);
    expect(inFor('<button aria-label="Remove {{ t }}"><ph-icon name="x"/></button>'), 'an interpolation of the item').toEqual([]);
    expect(inFor('<button [attr.aria-label]="\'tags.remove\' | transloco: { number: $index + 1 }"><ph-icon name="x"/></button>'), 'a row number names the row').toEqual([]);
    expect(rules('@for (t of tags; track t; let k = $index) { <button [attr.aria-label]="\'tags.remove\' | transloco: { n: k }"><ph-icon name="x"/></button> }'), 'an alias of $index').toEqual([]);
    expect(rules('@for (b of boxes; track b) { @if (typeOf(b); as card) { <button [attr.aria-label]="\'k.edit\' | transloco: { name: card.type }"><ph-icon name="x"/></button> } }'), 'an @if alias').toEqual([]);
    expect(rules('@for (a of areas; track a) { @for (s of segs; track s) { <button [attr.aria-label]="\'k.cell\' | transloco: { area: a, rung: s }"><ph-icon name="x"/></button> } }'), 'an outer loop item').toEqual([]);
    expect(inFor('<button aria-labelledby="row-{{ t }}"><ph-icon name="x"/></button>')).toEqual([]);
    expect(inFor('<button><img src="a.png" alt="Remove"></button>'), 'an img alt that is one literal on every row').toEqual(['list-name-omits-item']);
    expect(inFor('<button>{{ t }}</button>'), 'a text button names itself').toEqual([]);
    expect(rules('<button [attr.aria-label]="\'common.remove\' | transloco"><ph-icon name="x"/></button>'), 'outside a list').toEqual([]);
    expect(rules('@for (t of tags; track t) { <b>{{ t }}</b> } <button aria-label="Close"><ph-icon name="x"/></button>'), 'after the list ends').toEqual([]);
  });

  it('refuses a button that answers the mouse alone', () => {
    expect(rules('<button (mousedown)="remove()">Remove</button>')).toEqual(['mouse-only']);
    expect(rules('<li role="button" (mousedown)="pick()">{{ x }}</li>')).toEqual(['mouse-only']);
    expect(rules('<button (mousedown)="$event.preventDefault()" (click)="remove()">Remove</button>')).toEqual([]);
    expect(rules('<div class="dropdown-item" (mousedown)="pick(ent)">{{ ent.name }}</div>'), 'a div is no button, and answers the mouse alone').toEqual(['mouse-only']);
    expect(rules('<div class="tag-option" (mousedown)="addTag(s)">{{ s }}</div>')).toEqual(['mouse-only']);
    expect(rules('<div (mousedown)="pick(ent)" (keydown.enter)="pick(ent)">{{ ent.name }}</div>'), 'a key handler gives the keyboard a way').toEqual([]);
    expect(rules('<div role="option" (mousedown)="$event.preventDefault()" (click)="pick(ent)">{{ ent.name }}</div>')).toEqual([]);
    expect(rules('<app-x (mousedown)="go()"/>'), 'a component tag too').toEqual(['mouse-only']);
  });

  it('finds no unnamed icon-only button, no list button that omits its item and no mouse-only button in any template of the client', () => {
    const templates = componentTemplates();
    const buttons = templates.flatMap(t => buttonElements(t));
    const iconOnly = buttons.filter(isIconOnly);
    expect(buttons.length, 'the reader found almost no buttons, so it is broken, not the client clean').toBeGreaterThanOrEqual(BUTTON_FLOOR);
    expect(iconOnly.length, 'the reader found almost no icon-only buttons').toBeGreaterThanOrEqual(ICON_ONLY_FLOOR);
    const found = templates.flatMap(findingsOf);
    const byRule = (r: Finding['rule']): string[] => found.filter(f => f.rule === r).map(f => f.site);
    expect({ unnamed: byRule('unnamed'), listNameOmitsItem: byRule('list-name-omits-item'), mouseOnly: byRule('mouse-only'), literalName: byRule('literal-name') })
      .toEqual({ unnamed: [], listNameOmitsItem: [], mouseOnly: [], literalName: [] });
  });
});
