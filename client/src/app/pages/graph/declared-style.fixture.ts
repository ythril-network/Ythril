/**
 * What the component stylesheets of the test document declare for one selector, for the specs that state a layout rule (a chip that shrinks, a
 * button that does not). jsdom lays nothing out, so the rule is read where it is written: the rule whose selector, with Angular's attribute
 * suffixes removed, is `selector`.
 *
 * - `declared` reads the parsed rules, so a value jsdom's style parser does not know (a `dvh` length) is not in it.
 * - `declaredText` reads the style elements' own text inside the media block whose condition holds `media`, value for value as written.
 */
/** What opens a media block in a stylesheet's text. */
const MEDIA_BLOCK = '@media';
const ENCAPSULATION_SUFFIX =/\[_ng(?:content|host)[^\]]*\]/g;

function collect(rules: CSSRuleList, selector: string, into: Record<string, string>): void {
  for (const rule of Array.from(rules)) {
    const asStyle = rule as CSSStyleRule;
    if (typeof asStyle.selectorText !== 'string') continue;
    if (!asStyle.selectorText.split(',').some((s) => s.trim().replace(ENCAPSULATION_SUFFIX, '') === selector)) continue;
    for (let k = 0; k < asStyle.style.length; k++) {
      const property = asStyle.style.item(k);
      into[property] = asStyle.style.getPropertyValue(property);
    }
  }
}

/** The declarations of `selector` in the rules outside any media block. */
export function declared(selector: string): Record<string, string> {
  const into: Record<string, string> = {};
  for (const sheet of Array.from(document.styleSheets)) collect(sheet.cssRules, selector, into);
  return into;
}

/** The text between the braces of the block that opens at `open` (the index of its `{`). */
function blockAt(text: string, open: number): string {
  let depth = 0;
  for (let k = open; k < text.length; k++) {
    if (text[k] === '{') depth++;
    if (text[k] === '}' && --depth === 0) return text.slice(open + 1, k);
  }
  return '';
}

/** The declarations of `selector`, as written, inside the `@media` block whose condition holds `media`; '' when there is none. */
export function declaredText(selector: string, media: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rule = new RegExp(`${escaped}(?:\\[[^\\]]*\\])?\\s*\\{([^}]*)\\}`);
  for (const style of Array.from(document.querySelectorAll('style'))) {
    const text = style.textContent ?? '';
    for (let from = text.indexOf(MEDIA_BLOCK); from >= 0; from = text.indexOf(MEDIA_BLOCK, from + 1)) {
      const open = text.indexOf('{', from);
      if (open < 0 || !text.slice(from, open).includes(media)) continue;
      const found = rule.exec(blockAt(text, open));
      if (found) return found[1].trim();
    }
  }
  return '';
}
