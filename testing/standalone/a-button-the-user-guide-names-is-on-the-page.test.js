/**
 * A button the user guide names by its words is a button the app shows with those words.
 *
 * ## What it prevents
 *
 * The guide told readers to press **Backfill embeddings** on the Danger tab while the button said **Backfill missing
 * embeddings**, and to toggle a **Maintenance mode** button that is labelled **Activate** / **Deactivate** under a
 * **Maintenance Mode** heading (found by the 6.2.0 release's documentation accuracy pass, 2026-10-31). A reader
 * searching the page for the words in the guide finds nothing, and nothing failed.
 *
 * ## The rule
 *
 * Every `**X** button` in `docs/userguide/` names a string the English client shows: a value of
 * `client/public/assets/i18n/en.json`. An icon button has no words to match; it is written as its symbol or a
 * description and listed in ICON_BUTTONS with what it is, so a new icon button is a decision, not a silent pass.
 * The English file is the one read because the guide is written in English; the other languages are held to
 * English's keys by the client's own key-parity checks.
 *
 * Run: node --test testing/standalone/a-button-the-user-guide-names-is-on-the-page.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readTrackedSources, REPO_ROOT } from './_sources.mjs';

/** Buttons the guide names by symbol or description because they carry an icon, not words. */
const ICON_BUTTONS = new Map([
  ['✕', 'the close icon of a panel'],
  ['⊙ view-details', 'the details icon on a record row'],
  ['full-screen', 'the full-screen icon of the file viewer'],
]);

/** Every string the English client shows: the leaf values of en.json, trimmed. */
function uiStrings() {
  const out = new Set();
  const walk = (v) => {
    if (typeof v === 'string') out.add(v.trim());
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(JSON.parse(readFileSync(join(REPO_ROOT, 'client/public/assets/i18n/en.json'), 'utf8')));
  return out;
}

/** Every `**X** button` of a page, with its line. Built per call, so a shared global regex cannot skip a match. */
function namedButtons(file, text) {
  const out = [];
  for (const m of text.matchAll(/\*\*([^*\n]{1,80})\*\*\s+button/g)) {
    out.push({ file, line: text.slice(0, m.index).split('\n').length, label: m[1].trim() });
  }
  return out;
}

describe('a button the user guide names is on the page', () => {
  const pages = readTrackedSources('docs/userguide', { ext: ['.md'], floor: 5 });
  const strings = uiStrings();
  const named = pages.flatMap(p => namedButtons(p.file, p.text));

  it('reads buttons at all (a broken pattern would pass every page)', () => {
    assert.ok(named.length >= 10, `only ${named.length} named button(s) found in docs/userguide`);
  });

  it('every named button is a string the English client shows, or a listed icon button', () => {
    const missing = named.filter(b => !strings.has(b.label) && !ICON_BUTTONS.has(b.label));
    assert.deepEqual(missing.map(b => `${b.file}:${b.line} **${b.label}** button`), [],
      'the guide names a button the app does not show with these words: write the label as en.json has it, '
      + 'or, for an icon button, add it to ICON_BUTTONS with what it is');
  });

  it('every listed icon button is still named by the guide (a stale entry exempts nothing and hides a removal)', () => {
    const used = new Set(named.map(b => b.label));
    assert.deepEqual([...ICON_BUTTONS.keys()].filter(k => !used.has(k)), []);
  });

  it('the check fails on a planted label the app does not show', () => {
    const planted = namedButtons('planted.md', 'Press the **Backfill embeddings** button.');
    assert.equal(planted.filter(b => !strings.has(b.label) && !ICON_BUTTONS.has(b.label)).length, 1);
  });
});

/**
 * The other words of the settings dialog the docs name: its tabs and its embedding switch (Q-273, finding 6).
 *
 * The guide said **Danger tab** in ten places and **Suppress embeddings** for the switch, where the dialog's fourth tab is **Danger Zone** and
 * the space-wide switch reads **Do not embed records in this space** (`spaces.popup.tab.dangerZone`, `spaces.dangerZone.embeddingsSuppress`).
 * A reader looking at the screen searches for the words in the page and finds none. The button check above cannot see either: neither is
 * written `**X** button`.
 *
 * Two rules, both derived from the English file:
 *  1. A tab is named by its whole label. For each `spaces.popup.tab.*` label of two or more words, the first word followed by `tab`
 *     (`Danger tab`, `**Danger** tab`) is not the tab, and the label in another case (`Danger zone`, capitalised) is not either.
 *  2. A bold phrase that names the embedding suppression (`suppress` and `embedding` in it, and no code span) is a string the client shows.
 *
 * Seen red on 1dddcf956: 16 tab names (the guide's Danger tab and Danger zone, and two integration pages) and 2 switch names (Suppress embeddings).
 */
describe('a tab and a switch the docs name are the words the dialog shows', () => {
  const dict = JSON.parse(readFileSync(join(REPO_ROOT, 'client/public/assets/i18n/en.json'), 'utf8'));
  const tabLabels = Object.entries(dict).filter(([k]) => k.startsWith('spaces.popup.tab.')).map(([, v]) => String(v).trim());
  const strings = uiStrings();
  const pages = readTrackedSources('docs', { ext: ['.md'], floor: 30 });

  /** The words a doc uses for a tab it names by part of its label, or in another case. Pure, so the planted check below reaches it. */
  function wrongTabWords(text, labels) {
    const bad = [];
    for (const label of labels) {
      const words = label.split(/\s+/);
      if (words.length < 2) continue;
      const first = words[0];
      for (const m of text.matchAll(new RegExp(`(?<![\\w*])\\*{0,2}${first}\\*{0,2}\\s+tab\\b`, 'gi'))) {
        bad.push({ index: m.index, said: m[0] });
      }
      for (const m of text.matchAll(new RegExp(words.join('\\s+'), 'gi'))) {
        const said = m[0].replace(/\s+/g, ' ');
        if (said !== label && /^[A-Z]/.test(said)) bad.push({ index: m.index, said });
      }
    }
    return bad;
  }
  /** Bold phrases naming the embedding suppression that the client does not show. */
  function wrongSwitchWords(text) {
    const bad = [];
    for (const m of text.matchAll(/\*\*([^*`\n]*)\*\*/g)) {
      const phrase = m[1].trim();
      // A one-word phrase is the field's name (`**suppressEmbeddings**`), not a label the dialog shows.
      if (/\s/.test(phrase) && /suppress/i.test(phrase) && /embedding/i.test(phrase) && !strings.has(phrase)) bad.push({ index: m.index, said: phrase });
    }
    return bad;
  }
  const lineOf = (text, index) => text.slice(0, index).split('\n').length;

  it('reads the tab labels at all, and the switch label is still the one the guide must use', () => {
    assert.ok(tabLabels.length >= 4, `only ${tabLabels.length} space tab label(s) read from en.json`);
    assert.ok(tabLabels.some(l => l.split(/\s+/).length >= 2), 'no tab has a multi-word label: the rule below would check nothing');
    assert.ok(strings.has(dict['spaces.dangerZone.embeddingsSuppress']), 'the switch label is missing from en.json');
  });

  it('no page names a tab by part of its label or in another case', () => {
    const offenders = pages.flatMap(p => wrongTabWords(p.text, tabLabels).map(b => `${p.file}:${lineOf(p.text, b.index)} "${b.said}"`));
    assert.deepEqual(offenders, [], 'the dialog\'s tab is named by its whole label (`spaces.popup.tab.*` in en.json), in its own case');
  });

  it('no page names the embedding switch by words the client does not show', () => {
    const offenders = pages.flatMap(p => wrongSwitchWords(p.text).map(b => `${p.file}:${lineOf(p.text, b.index)} **${b.said}**`));
    assert.deepEqual(offenders, [], 'write the switch as en.json has it (`spaces.dangerZone.embeddingsSuppress`)');
  });

  it('the checks fail on planted wrong words and pass on the right ones', () => {
    assert.equal(wrongTabWords('Open the **Danger** tab, then the Danger tab and the Danger zone.', tabLabels).length, 3);
    assert.equal(wrongTabWords('Open the Danger Zone tab; the danger zone is generic English.', tabLabels).length, 0);
    assert.equal(wrongSwitchWords('after turning **Suppress embeddings** off').length, 1);
    assert.equal(wrongSwitchWords(`after turning **${dict['spaces.dangerZone.embeddingsSuppress']}** off; **\`suppressEmbeddings\`** and **suppressEmbeddings** are the field`).length, 0);
  });
});
