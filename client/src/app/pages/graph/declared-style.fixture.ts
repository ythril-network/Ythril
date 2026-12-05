/**
 * What the component stylesheets of the test document declare for one selector, for the specs that state a layout rule (a chip that shrinks, a
 * button that does not). jsdom lays nothing out, so the rule is read where it is written: the rule whose selector, with Angular's attribute
 * suffixes removed, is `selector`, in the sheets themselves or inside a media block whose condition holds `media`.
 */
const ENCAPSULATION_SUFFIX = /\[_ng(?:content|host)[^\]]*\]/g;

function collect(rules: CSSRuleList, selector: string, media: string, inMedia: boolean, into: Record<string, string>): void {
  for (const rule of Array.from(rules)) {
    const asMedia = rule as CSSMediaRule;
    if (asMedia.media && asMedia.cssRules) {
      if (media !== '' && asMedia.media.mediaText.includes(media)) collect(asMedia.cssRules, selector, media, true, into);
      continue;
    }
    const asStyle = rule as CSSStyleRule;
    if (typeof asStyle.selectorText !== 'string' || (media !== '') !== inMedia) continue;
    if (!asStyle.selectorText.split(',').some((s) => s.trim().replace(ENCAPSULATION_SUFFIX, '') === selector)) continue;
    for (let k = 0; k < asStyle.style.length; k++) {
      const property = asStyle.style.item(k);
      into[property] = asStyle.style.getPropertyValue(property);
    }
  }
}

/** The declarations of `selector` outside any media block, or, with `media`, inside the media block whose condition holds that text. */
export function declared(selector: string, media = ''): Record<string, string> {
  const into: Record<string, string> = {};
  for (const sheet of Array.from(document.styleSheets)) collect(sheet.cssRules, selector, media, false, into);
  return into;
}
