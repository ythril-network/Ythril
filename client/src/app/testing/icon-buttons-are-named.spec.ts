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
 * a literal or a translation key with no parameter is refused there; `'key' | transloco: { name: item.name }` passes.
 *
 * A button with `(mousedown)` and no `(click)` does nothing from Enter or Space, so it is refused too (the chip removers of the reference fields
 * were dead to the keyboard).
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
 */
import { describe, expect, it } from 'vitest';
import { buttonElements, componentTemplates, type ComponentTemplate, type TemplateButton } from './component-templates';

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
  const text = withoutBlocks(b.body)
    .replace(/<\/?[a-zA-Z][^\s/>]*((?:[^>"']|"[^"]*"|'[^']*')*)>/g, ' ')
    .replace(/&[a-zA-Z]+;|&#x?[0-9a-fA-F]+;/g, '•')
    .replace(/[{}]/g, '');
  return !/[\p{L}\p{N}]/u.test(text);
}

/** What names a button: `labelledby` (it points at text of its own), an Angular expression, or literal text. */
type Name = { kind: 'labelledby' } | { kind: 'expr'; expr: string } | { kind: 'text' };

/** The name the attributes give, or null when nothing does (an empty `aria-label` names nothing; `title` never counts). */
function nameOf(attrs: string): Name | null {
  for (const m of attrs.matchAll(/(\[)?(?:attr\.)?aria-(label|labelledby)\]?\s*=\s*("[^"]*"|'[^']*')/g)) {
    const value = m[3]!.slice(1, -1).trim();
    if (value === '') continue;
    if (m[2] === 'labelledby') return { kind: 'labelledby' };
    if (m[1]) return { kind: 'expr', expr: value };
    const interpolated = /^\{\{([\s\S]*)\}\}$/.exec(value);
    return interpolated ? { kind: 'expr', expr: interpolated[1]! } : { kind: 'text' };
  }
  return null;
}

/** A name every row of a list shares: literal text, or one translation key piped with no parameter. */
function namesNoItem(name: Name): boolean {
  if (name.kind === 'text') return true;
  return name.kind === 'expr' && /^\s*'[^']*'\s*\|\s*transloco\s*$/.test(name.expr);
}

export interface Finding { rule: 'unnamed' | 'list-name-omits-item' | 'mouse-only'; site: string }

function findingsOf(t: ComponentTemplate): Finding[] {
  const out: Finding[] = [];
  for (const b of buttonElements(t)) {
    const site = `${t.file}:${b.line} <${b.name}${b.attrs.replace(/\s+/g, ' ').trimEnd()}>`;
    if (/\(mousedown[).]/.test(b.attrs) && !/\(click[).]/.test(b.attrs)) out.push({ rule: 'mouse-only', site });
    if (!isIconOnly(b)) continue;
    const name = nameOf(b.attrs);
    if (name === null) out.push({ rule: 'unnamed', site });
    else if (b.inFor && namesNoItem(name)) out.push({ rule: 'list-name-omits-item', site });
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
    expect(inFor('<button>{{ t }}</button>'), 'a text button names itself').toEqual([]);
    expect(rules('<button [attr.aria-label]="\'common.remove\' | transloco"><ph-icon name="x"/></button>'), 'outside a list').toEqual([]);
    expect(rules('@for (t of tags; track t) { <b>{{ t }}</b> } <button aria-label="Close"><ph-icon name="x"/></button>'), 'after the list ends').toEqual([]);
  });

  it('refuses a button that answers the mouse alone', () => {
    expect(rules('<button (mousedown)="remove()">Remove</button>')).toEqual(['mouse-only']);
    expect(rules('<li role="button" (mousedown)="pick()">{{ x }}</li>')).toEqual(['mouse-only']);
    expect(rules('<button (mousedown)="$event.preventDefault()" (click)="remove()">Remove</button>')).toEqual([]);
  });

  it('finds no unnamed icon-only button, no list button that omits its item and no mouse-only button in any template of the client', () => {
    const templates = componentTemplates();
    const buttons = templates.flatMap(t => buttonElements(t));
    const iconOnly = buttons.filter(isIconOnly);
    expect(buttons.length, 'the reader found almost no buttons, so it is broken, not the client clean').toBeGreaterThanOrEqual(BUTTON_FLOOR);
    expect(iconOnly.length, 'the reader found almost no icon-only buttons').toBeGreaterThanOrEqual(ICON_ONLY_FLOOR);
    const found = templates.flatMap(findingsOf);
    const byRule = (r: Finding['rule']): string[] => found.filter(f => f.rule === r).map(f => f.site);
    expect({ unnamed: byRule('unnamed'), listNameOmitsItem: byRule('list-name-omits-item'), mouseOnly: byRule('mouse-only') })
      .toEqual({ unnamed: [], listNameOmitsItem: [], mouseOnly: [] });
  });
});
