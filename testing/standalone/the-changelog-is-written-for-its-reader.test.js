/**
 * The changelog is written for the person upgrading, and it stays short enough to be read.
 *
 * ## Why this exists
 *
 * By 2026-10 `CHANGELOG.md` was 5 273 lines and 445 KB, and `[Unreleased]` alone was 1 272 lines. Every entry was
 * individually accurate and every one was written by whoever fixed the defect, for the people who fixed it: how the
 * defect was found and who reported it, the earlier attempts, ticket ids, bundle names, the test that now holds the
 * line, the reasoning. The reader — an operator or an integrator deciding whether to upgrade — had to dig the one
 * sentence they needed out of a paragraph about our own process. The owner said so on 2026-10-06: *"still bloated,
 * has history and books of text; needs a densing down and organization."*
 *
 * Nobody chose that either. Each PR appended a block, and each block was fine.
 *
 * ## What it holds, over EVERY section (derived from the file; the floor guards the derivation)
 *
 * - **An entry is one to two lines, 300 characters at most.** What changed and what it means to the reader; the
 *   story goes in the commit message, the ticket or the code.
 * - **No internal id.** `Q-…`, `B-…`, `bundle-…`, `G…`, `I…`, a PR number in prose: none of them mean anything to
 *   someone who does not have our tracker, and each one is a pointer into history.
 * - **No narration of how we found it.** "Reported by", "found by", "owner decision", the canary, the fleet
 *   integrator.
 * - **Headings are the six kinds, once each**, and every entry opens with a bold subject (`**Sync:**`) with the
 *   entries of one subject adjacent, so a reader who cares about sync reads one run of lines, not the whole section.
 * - **A release opens with one sentence** saying what it is, then, if anything breaks, a
 *   `| Changes on upgrade | Action |` table with a row per break.
 * - **A ceiling on the size**, which only goes down (see the two constants).
 *
 * ## What it deliberately does not hold
 *
 * That an entry is TRUE or COMPLETE: no test can tell that a dense line kept the fact a reader needed. Every
 * breaking change, env var, route, tool, parameter, metric, config key, status-code change and security fix has to
 * survive a rewrite, and that is a review, not a regex.
 *
 * Run: node --test testing/standalone/the-changelog-is-written-for-its-reader.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CHANGELOG_KINDS as KINDS } from '../../scripts/changelog-section.mjs';

const FILE = 'CHANGELOG.md';

/** An entry is at most this many source lines. Wrapped at 120 columns, two lines is ~240 characters. */
const MAX_ENTRY_LINES = 2;
/** ... and at most this many characters once its lines are joined: the 240 the style asks for plus a margin. */
const MAX_ENTRY_CHARS = 300;
/** The one sentence a release opens with. */
const MAX_OPENING_CHARS = 300;

/**
 * THE CEILINGS ARE A RATCHET: lower them, never raise them. Both are the densified file's own figure plus a margin
 * of about 10 per cent, so a section that grows past its neighbours fails here before it becomes the next thousand
 * lines. A change that genuinely needs more room tightens the entries under `[Unreleased]` to make it — which is the
 * point; a released section stays as published (the hints are SECTION_OVER_HINT and FILE_OVER_HINT below).
 *
 * SECTION_MAX_LINES: the longest section of the densified file (`[Unreleased]`, whose upgrade table is most of it)
 * plus the margin. Every released section is far under it, so for a patch release it is a loose bound; the entry cap
 * above is what keeps a patch short. And at the cut `[Unreleased]` becomes a release section, so it must fit the same
 * ceiling.
 * FILE_MAX_BYTES: the whole file, densified, plus the margin, counted with LF endings so a Windows checkout and CI
 * agree.
 */
/**
 * Raised from 250 by the owner on 2026-12-01 ("A": raise until 7.0.0 is cut) for the 7.0 knowledge work (Q-1014): `[Unreleased]`
 * carries every Plan of the major. The 7.0.0 cut (Q-1010) brings it back to 250.
 * Raised again, from 320, by the owner on 2026-12-04 ("raise until 7.0 cut"): main's `[Unreleased]` had reached 320, so
 * every bundle with a changelog line failed here. The same cut brings it back to 250.
 * Raised again, from 340, under the same "raise until 7.0 cut" (2026-12-11): main's `[Unreleased]` stood one line under
 * it, so bundle-325's one new line failed here although it had already folded its other line into an older one. The same
 * cut brings it back to 250.
 */
const SECTION_MAX_LINES = 360;
/** A `**Subject:**` lead names a product area; longer than this, it is a sentence in bold. */
const SUBJECT_MAX_CHARS = 39;
/**
 * Raised once, from 134 000, by the owner on 2026-10-17 ("B": raise the cap), for the last 5.x lines; the next release
 * is 6.0, whose cut archives every 5.x section (the-changelog-holds-one-major) and brings this ceiling back down.
 * Raised again, from 140 000, by the owner on 2026-12-01 ("A") for the 7.0 knowledge work (Q-1014); the 7.0.0 cut (Q-1010)
 * archives every 6.x section and brings it back to 140 000.
 * Raised again, from 156 000, by the owner on 2026-12-04 ("raise until 7.0 cut"): main stood 2 bytes under it. The same cut
 * brings it back to 140 000.
 * Raised again, from 162 000, under the same "raise until 7.0 cut" (2026-12-10): main stood 5 bytes under it, so each
 * bundle with a line had to shorten older lines it did not write, and twice that day the shortening lost their meaning.
 * The same cut brings it back to 140 000.
 */
const FILE_MAX_BYTES = 168000;

/** The table a release's breaking changes go in. */
const TABLE_HEADER = '| Changes on upgrade | Action |';

/**
 * What an internal id looks like. Each is a pointer into our own tracker or history.
 *   - `Q-343`, `B-5`, `F-31`: a ticket id is ONE capital, a dash and digits.
 *   - `bundle-30`, `bundle-b53`: a work bundle.
 *   - `G18`: a work group inside a bundle.   - `I15`: an inventory id.
 *   - `#1483`: a PR number (three or more digits, so `#1` in prose about a list is not caught).
 */
const INTERNAL_IDS = [
  [/\b[A-Z]-\d+(?:\.\d+)?\b/, 'ticket id (Q-343)'],
  [/\bbundle-\w+/i, 'bundle name'],
  [/\bG\d+\b/, 'group id (G18)'],
  [/\bI\d+\b/, 'inventory id (I15)'],
  [/(?:^|[^\w&])#\d{3,}\b/, 'PR number (#1483)'],
];

/** How we found it, who said so, and what we call ourselves. The reader needs the change, not the provenance. */
const NARRATION = [
  [/\bowner(?:'s)? (?:decision|ruling|rule)\b/i, 'owner decision'],
  [/\b(?:reported|found|noticed|spotted) (?:by|in|while|when|on)\b/i, 'how it was found'],
  [/\bcanary\b/i, 'the canary'],
  [/\bfleet integrator\b/i, 'the fleet integrator'],
  [/\*Docs changed:?\*/i, 'a list of the docs files we touched'],
];

/**
 * Why a change was made. Owner, 2026-10-17: "concise and bloatless and has no explanations of why". The entry says what
 * changed and what the reader does about it; the reason lives in the commit. Held over `[Unreleased]` and every release
 * from 6.0 on: the released 5.x sections stay as shipped and are archived at the 6.0 cut.
 */
const WHY = [
  [/\bbecause\b/i, 'because'],
  [/\bso that\b/i, 'so that'],
  [/\bin order to\b/i, 'in order to'],
  [/\b(?:the|a) reason\b/i, 'the reason'],
  [/\b(?:which|that|this) is why\b/i, 'which is why'],
  [/\bsince (?:it|they|the|a|an|this|that|there)\b/i, 'since …'],
  [/,\s+so\s+(?!far\b)/i, ', so …'],
];

/** A section the why-rule holds: the unreleased one, and every release of major 6 or later. */
const holdsWhyRule = (name) => name === '[Unreleased]' || Number(/^\[(\d+)\./.exec(name)?.[1] ?? 0) >= 6;

/** Strip inline code, so an id-shaped word that is a literal (a config key, a regex in a refusal) is not flagged. */
const withoutCode = (s) => s.replace(/`[^`]*`/g, '``');

/** The file as sections: `{ name, start (1-based heading line), lines }`, `Earlier releases` excluded. */
function sectionsOf(src) {
  const lines = src.split(/\r?\n/);
  const out = [];
  let cur = null;
  lines.forEach((l, i) => {
    if (/^## /.test(l)) {
      cur = /^## \[/.test(l) ? { name: l.replace(/^## /, '').trim(), start: i + 1, lines: [] } : null;
      if (cur) out.push(cur);
      return;
    }
    if (cur) cur.lines.push({ n: i + 1, text: l });
  });
  return out;
}

/**
 * Every list entry of a section, every table row, and every paragraph under a kind heading, each with the lines it
 * spans. An entry is a `- ` line and the non-blank lines after it that are not a new bullet, heading or table row.
 * A paragraph under a `###` heading is an entry too: left out, a block of prose there would escape every rule below.
 * The prose BEFORE the first `###` is the release's opening sentence, which has its own rule.
 */
function entriesOf(section) {
  const out = [];
  let cur = null;
  let underHeading = false;
  const flush = () => { if (cur) { out.push(cur); cur = null; } };
  for (const { n, text } of section.lines) {
    if (!text.trim()) { flush(); continue; }
    if (/^\s*(?:[-*]|\d+\.) /.test(text)) { flush(); cur = { n, kind: 'bullet', rows: [text] }; continue; }
    if (/^\|/.test(text)) {
      flush();
      if (!/^\|[\s|:-]+\|?$/.test(text)) out.push({ n, kind: 'row', rows: [text] });
      continue;
    }
    if (/^#{1,6} /.test(text)) { flush(); underHeading = true; continue; }
    if (cur) cur.rows.push(text);
    else if (underHeading) cur = { n, kind: 'prose', rows: [text] };
  }
  flush();
  return out.map(e => ({ ...e, text: e.rows.map(r => r.trim()).join(' ') }));
}

const src = readFileSync(FILE, 'utf8');
const sections = sectionsOf(src);
const releases = sections.filter(s => /^\[\d+\.\d+\.\d+\]/.test(s.name));

/** Fail with the offenders per section, so a writer sees where to cut rather than a bare count. */
function assertNone(offenders, what, how) {
  const bySection = new Map();
  for (const o of offenders) bySection.set(o.section, (bySection.get(o.section) ?? 0) + 1);
  const summary = [...bySection].map(([s, n]) => `${s}: ${n}`).join('; ');
  const sample = offenders.slice(0, 12).map(o => `  ${FILE}:${o.n}  ${o.why}`).join('\n');
  assert.equal(offenders.length, 0,
    `${offenders.length} ${what}\n${how}\nper section — ${summary}\n${sample}`
    + (offenders.length > 12 ? `\n  ... and ${offenders.length - 12} more` : ''));
}

/** What an author is told when a section is over SECTION_MAX_LINES. */
const SECTION_OVER_HINT = 'Tighten the entries under [Unreleased]; a released section stays as published.';
/**
 * What an author is told when the file is over FILE_MAX_BYTES. Not "tighten older entries": a released section is
 * published text and other checks refuse an edit to it; the file shrinks when a major's cut archives the previous major.
 */
const FILE_OVER_HINT = 'Tighten the entries under [Unreleased]; the next major\'s cut moves the previous major\'s sections into changelog/.';

/**
 * The ceiling check over a changelog text: the sections and the file over their limits, and the hint for the limits crossed.
 * Taking the text and its sections as arguments is what lets a test run it on a fixture over each limit.
 */
function ceilingCheck(secs, text) {
  const over = secs
    .map(s => ({ section: s.name, n: s.start, size: s.lines.length + 1 }))
    .filter(x => x.size > SECTION_MAX_LINES)
    .map(x => ({ ...x, why: `${x.size} lines, ceiling ${SECTION_MAX_LINES}` }));
  const hints = over.length ? [SECTION_OVER_HINT] : [];
  const bytes = Buffer.byteLength(text.replace(/\r\n/g, '\n'), 'utf8');
  if (bytes > FILE_MAX_BYTES) {
    over.push({ section: 'the file', n: 1, why: `${bytes} bytes, ceiling ${FILE_MAX_BYTES}` });
    hints.push(FILE_OVER_HINT);
  }
  return { over, how: hints.join(' ') };
}

describe('the changelog is written for its reader', () => {
  it('finds the sections and entries to check at all (the check itself works)', () => {
    // A regex that stopped matching would turn every assertion below into a pass over nothing.
    assert.ok(sections.some(s => s.name === '[Unreleased]'), '`## [Unreleased]` is missing');
    // Counted independently of `sectionsOf`, so a reader that drops a heading fails here. Not a fixed number: right after a
    // major is cut the current file holds that one release, and a floor of ten failed every 6.0 cut for no fault of the reader.
    const headings = (src.match(/^## \[\d+\.\d+\.\d+\]/gm) ?? []).length;
    assert.ok(headings >= 1 && releases.length === headings,
      `the reader found ${releases.length} release sections of the ${headings} headings in the file; a heading format changed?`);
    const entries = sections.flatMap(entriesOf);
    assert.ok(entries.filter(e => e.kind === 'bullet').length >= 100,
      'fewer than 100 list entries found across the whole file; the entry reader stopped working');
    assert.ok(entries.filter(e => e.kind === 'row').length >= 5, 'no table rows found; the table reader stopped working');
  });

  it('every list entry and table row is at most two lines and 300 characters', () => {
    const offenders = [];
    for (const s of sections) {
      for (const e of entriesOf(s)) {
        const lines = e.rows.length;
        if (lines > MAX_ENTRY_LINES || e.text.length > MAX_ENTRY_CHARS) {
          offenders.push({ section: s.name, n: e.n, why: `${lines} lines, ${e.text.length} chars: ${e.text.slice(0, 70)}…` });
        }
      }
    }
    assertNone(offenders, `entries over ${MAX_ENTRY_LINES} lines or ${MAX_ENTRY_CHARS} characters.`,
      'State what changed and what it means for the reader, in one or two lines. The reasoning goes in the commit.');
  });

  it('no internal id appears in the text a reader sees', () => {
    const offenders = [];
    for (const s of sections) {
      for (const { n, text } of s.lines) {
        const t = withoutCode(text);
        for (const [re, label] of INTERNAL_IDS) {
          const m = re.exec(t);
          if (m) offenders.push({ section: s.name, n, why: `${label}: "${m[0].trim()}"` });
        }
      }
    }
    assertNone(offenders, 'lines carry an internal id.',
      'A ticket, bundle, group or PR number points into our tracker. Say what changed; leave the pointer out.');
  });

  it('nothing narrates how a defect was found or who said so', () => {
    const offenders = [];
    for (const s of sections) {
      for (const { n, text } of s.lines) {
        for (const [re, label] of NARRATION) {
          const m = re.exec(text);
          if (m) offenders.push({ section: s.name, n, why: `${label}: "${m[0]}"` });
        }
      }
    }
    assertNone(offenders, 'lines narrate provenance instead of the change.',
      'The reader needs the behaviour and what to do about it, not the story of how it reached us.');
  });

  it('no entry explains why the change was made', () => {
    const offenders = [];
    let looked = 0;
    for (const s of sections.filter(x => holdsWhyRule(x.name))) {
      for (const e of entriesOf(s)) {
        looked++;
        const t = withoutCode(e.text);
        for (const [re, label] of WHY) {
          const m = re.exec(t);
          if (m) offenders.push({ section: s.name, n: e.n, why: `${label}: ${e.text.slice(0, 70)}…` });
        }
      }
    }
    assert.ok(looked > 0, 'no entry found in [Unreleased]; the why-rule examined nothing');
    assertNone(offenders, 'entries explain why.',
      'Say what changed and what the reader does about it. The reason goes in the commit.');
  });

  it('every heading is one of the six kinds, once per section', () => {
    const offenders = [];
    for (const s of sections) {
      const seen = new Set();
      for (const { n, text } of s.lines) {
        const m = /^### (.+?)\s*$/.exec(text);
        if (!m) continue;
        if (!KINDS.includes(m[1])) offenders.push({ section: s.name, n, why: `"### ${m[1]}" is not one of ${KINDS.join(', ')}` });
        else if (seen.has(m[1])) offenders.push({ section: s.name, n, why: `"### ${m[1]}" appears twice` });
        seen.add(m[1]);
      }
    }
    assertNone(offenders, 'headings are not the six kinds, or repeat.',
      'Breaking changes are rows in the `Changes on upgrade` table; everything else sorts under one of the six.');
  });

  it('every entry opens with a bold subject, and the entries of one subject sit together', () => {
    const offenders = [];
    for (const s of sections) {
      // The leads, in order, per `###` heading.
      let heading = null;
      let order = [];
      const closed = new Set();
      let last = null;
      const bullets = entriesOf(s).filter(e => e.kind === 'bullet');
      const headingAt = new Map();
      for (const { n, text } of s.lines) if (/^### /.test(text)) headingAt.set(n, text);
      for (const e of bullets) {
        const h = [...headingAt].filter(([n]) => n < e.n).map(([, t]) => t).pop() ?? null;
        if (h !== heading) { heading = h; order = []; closed.clear(); last = null; }
        // A subject is a product area, so a short name: the length is the rule, checked beside the shape.
        const m = /^(?:[-*]|\d+\.) \*\*([A-Z][A-Za-z0-9 /&,.'-]*):\*\*/.exec(e.text);
        if (!m || m[1].length > SUBJECT_MAX_CHARS) { offenders.push({ section: s.name, n: e.n, why: `no \`**Subject:**\` lead: ${e.text.slice(0, 60)}…` }); continue; }
        const subject = m[1];
        if (subject !== last) {
          if (closed.has(subject)) offenders.push({ section: s.name, n: e.n, why: `"${subject}" returns after other subjects (${heading})` });
          if (last) closed.add(last);
          last = subject;
        }
        order.push(subject);
      }
    }
    assertNone(offenders, 'entries lack a subject lead or scatter a subject.',
      'Start each entry `- **Sync:** …` and keep one subject\'s entries adjacent under its heading.');
  });

  it('a release opens with one sentence, then optionally the upgrade table', () => {
    const offenders = [];
    for (const s of releases) {
      const firstHeading = s.lines.findIndex(l => /^### /.test(l.text));
      const head = (firstHeading < 0 ? s.lines : s.lines.slice(0, firstHeading)).filter(l => l.text.trim());
      const prose = head.filter(l => !/^\|/.test(l.text));
      const table = head.filter(l => /^\|/.test(l.text));
      const opening = prose.map(l => l.text.trim()).join(' ');
      const at = head[0]?.n ?? s.start;
      if (!opening) { offenders.push({ section: s.name, n: at, why: 'no opening sentence' }); continue; }
      const sentences = withoutCode(opening).replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .split(/[.!?](?:\*\*|\*|_)?\s+(?=[A-Z*_`])/).filter(Boolean);
      if (sentences.length !== 1) offenders.push({ section: s.name, n: at, why: `${sentences.length} sentences in the opening: ${opening.slice(0, 60)}…` });
      else if (opening.length > MAX_OPENING_CHARS) offenders.push({ section: s.name, n: at, why: `opening is ${opening.length} chars` });
      if (table.length && table[0].text.trim() !== TABLE_HEADER) {
        offenders.push({ section: s.name, n: table[0].n, why: `table header is "${table[0].text.trim()}", not "${TABLE_HEADER}"` });
      }
      const lastProse = prose.length ? prose[prose.length - 1].n : 0;
      if (table.length && table[0].n < lastProse) offenders.push({ section: s.name, n: table[0].n, why: 'the table comes before the opening sentence' });
    }
    assertNone(offenders, 'releases do not open with exactly one sentence.',
      'One sentence saying what the release is; then `| Changes on upgrade | Action |` if anything breaks.');
  });

  it('no section, and not the file, grows past its ceiling', () => {
    const { over, how } = ceilingCheck(sections, src);
    assertNone(over, 'sections or the file are over their ceiling.', how);
  });

  describe('the ceiling check names a remedy the branch has', () => {
    /** A changelog text whose `[Unreleased]` holds `lines` body lines, so its section size is `lines + 1`. */
    const withUnreleasedOf = (lines) => `## [Unreleased]\n${Array.from({ length: lines }, (_, i) => `- **Sync:** entry ${i}`).join('\n')}`;
    const ceilingOf = (text) => ceilingCheck(sectionsOf(text), text);

    it('a section over its line ceiling answers the section hint, and no file hint', () => {
      const text = withUnreleasedOf(SECTION_MAX_LINES);
      const { over, how } = ceilingOf(text);
      assert.deepEqual(over.map(o => o.section), ['[Unreleased]']);
      assert.equal(how, SECTION_OVER_HINT);
    });

    it('the file over its byte ceiling answers the file hint, and no section hint', () => {
      const text = `${withUnreleasedOf(3)}${'x'.repeat(FILE_MAX_BYTES)}\n`;
      const { over, how } = ceilingOf(text);
      assert.deepEqual(over.map(o => o.section), ['the file']);
      assert.equal(how, FILE_OVER_HINT);
    });

    it('a text within both ceilings answers no offender', () => {
      assert.deepEqual(ceilingOf(withUnreleasedOf(SECTION_MAX_LINES - 1)).over, []);
    });

    it('both hints open by pointing at [Unreleased], and none asks to edit a released section', () => {
      for (const [name, hint] of [['section', SECTION_OVER_HINT], ['file', FILE_OVER_HINT]]) {
        assert.match(hint, /^Tighten the entries under \[Unreleased\]/, `the ${name} hint does not start by pointing at [Unreleased]`);
        // The gate holds every released section as published; a hint that sends an author to rewrite one is a request the
        // other changelog checks refuse (the-changelog-holds-one-major, and a release's text is its publication).
        assert.doesNotMatch(hint, /\bolder\b|\breleased (?:entries|sections)\b(?! stay)/i, `the ${name} hint points at older or released text`);
      }
      assert.match(FILE_OVER_HINT, /next major's cut moves the previous major's sections into changelog\//);
    });
  });
});
