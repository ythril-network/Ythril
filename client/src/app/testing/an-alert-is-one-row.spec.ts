/**
 * An alert box lays its children out in one row, so it holds no heading, section or list (final drive 3, G1).
 *
 * ## What went wrong
 *
 * The RDF card's switch-off warning was built as the mockup's stacked notice (a headline, a sentence, then sections with headings and
 * lists) inside `.alert.alert-warning`. `.alert` is `display: flex` in a row (styles.scss), so the headline, the sentence and both sections
 * stood side by side as four narrow columns, every line in the alert's amber, and at phone width the sections were clipped. The spec that
 * checked the warning's DOM order passed, because the order was right: only the box was wrong.
 *
 * ## The rule
 *
 * An element with the class `alert` holds one row: an icon and a line, or a few inline parts. A heading (`h1` to `h6`), a `section`, a
 * list (`ul`, `ol`, `dl`) or a second block child (`p`, `div`) in it is a stacked notice, which carries `alert-stack` (styles.scss: the
 * same box, stacked). Derived over every component template, never from a list of files. Five alerts outside the RDF card stood their
 * title beside their body the same way when this gate was written, and took the class with it.
 */
import { describe, it, expect } from 'vitest';
import { componentTemplates } from './component-templates';

const STACKED = new Set(['H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'SECTION', 'UL', 'OL', 'DL']);
const BLOCK = new Set(['P', 'DIV']);

/** Each `.alert` in `html` whose children cannot sit in one row, as its tag and first 60 characters. */
export function stackedAlerts(html: string): string[] {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  return [...doc.querySelectorAll('.alert:not(.alert-stack)')].filter(el => {
    const kids = [...el.children];
    return kids.some(k => STACKED.has(k.tagName)) || kids.filter(k => BLOCK.has(k.tagName)).length >= 2;
  }).map(el => `${el.tagName.toLowerCase()}: ${el.textContent!.replace(/\s+/g, ' ').trim().slice(0, 60)}`);
}

describe('an alert is one row (G1)', () => {
  it('finds a stacked alert and passes a one-row one (a positive control: the scan reads what it claims to)', () => {
    expect(stackedAlerts('<div class="alert alert-warning"><h4>A</h4><p>B</p></div>')).toHaveLength(1);
    expect(stackedAlerts('<div class="alert"><section>A</section></div>')).toHaveLength(1);
    expect(stackedAlerts('<div class="alert"><p>A</p><p>B</p></div>')).toHaveLength(1);
    expect(stackedAlerts('<div class="alert alert-info">One line, <b>bold</b> <a href="#">a link</a></div>')).toEqual([]);
    expect(stackedAlerts('<div class="alert"><span class="ico"></span><div>One block beside an icon</div></div>')).toEqual([]);
    expect(stackedAlerts('<div class="alert alert-warning alert-stack"><h4>A</h4><section>B</section></div>')).toEqual([]);
  });

  it('no component template stacks content in an alert', () => {
    const offenders = componentTemplates().flatMap(t => stackedAlerts(t.text).map(a => `${t.file}: ${a}`));
    expect(offenders, 'stacked content in an alert stands side by side: add `alert-stack`').toEqual([]);
  });
});
