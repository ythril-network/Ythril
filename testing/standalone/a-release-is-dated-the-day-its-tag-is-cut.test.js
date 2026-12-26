/**
 * A release's CHANGELOG section is dated the day its tag is cut, on the Europe/Berlin calendar (`Q-717`).
 *
 * ## What it prevents
 *
 * Two releases in a row (6.4.0, 6.5.0) needed a follow-up commit because the section was dated the day the bump was written,
 * not the day the tag was cut. The date reaches the release notes, the GitHub Release and the npm package, and none of the three
 * can be taken back. The release gate checked that the section was dated, never which date.
 *
 * ## The rule
 *
 * - On the tag (the publish workflow), the section's date must be the tag's day in Europe/Berlin: anything else is a failure.
 * - Before the tag exists (the release branch, `--releasing` by hand), a date that is not today in Europe/Berlin is a warning:
 *   a bump may be written the evening before it is tagged, and the tag-time check is the one that refuses.
 * - The zone is Europe/Berlin, not UTC: v6.4.0 was tagged at 00:29 CET on 2026-11-03, which is still 2026-11-02 in UTC, and is
 *   dated 2026-11-03.
 *
 * The rule is a pure function held on a truth table here; the gate is held to calling it with the heading's date and the tag's
 * instant. The publish workflow is held to having the tag itself: `actions/checkout` writes a pushed annotated tag as a plain
 * pointer to its commit, and git then answers with the commit's day. A release merged before midnight in Berlin and tagged after
 * it failed on that.
 *
 * Run: node --test testing/standalone/a-release-is-dated-the-day-its-tag-is-cut.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { stripComments } from './_strip-comments.mjs';
import { expressionOf, loadWorkflow, shellOf, stepsOf, usesOf } from '../_shared/ci-workflow.mjs';
import { makeScratchRepo } from '../_shared/scratch-git-repo.mjs';

const mod = await import('../../scripts/_shared/release-date.mjs').catch((err) => ({ missing: err }));
const need = (name) => {
  assert.ok(!mod.missing, `scripts/_shared/release-date.mjs does not exist (${mod.missing?.message}): nothing checks a release's date`);
  assert.equal(typeof mod[name], 'function', `scripts/_shared/release-date.mjs exports no ${name}`);
  return mod[name];
};

describe('calendarDayIn: the day an instant falls on in Europe/Berlin', () => {
  const rows = [
    ['a CET tag between 00:00 and 01:00 is the next day in Berlin, still the day before in UTC', '2026-11-02T23:29:00Z', '2026-11-03'],
    ['the same instant written with its offset', '2026-11-03T00:29:00+01:00', '2026-11-03'],
    ['a CEST tag between 00:00 and 02:00 is the next day in Berlin', '2026-07-14T22:30:00Z', '2026-07-15'],
    ['an evening tag in CET stays that day', '2026-11-06T21:30:00Z', '2026-11-06'],
    ['the last second before midnight in Berlin', '2026-11-06T22:59:59Z', '2026-11-06'],
    ['midnight in Berlin', '2026-11-06T23:00:00Z', '2026-11-07'],
  ];
  for (const [name, instant, day] of rows) {
    it(name, () => {
      assert.equal(need('calendarDayIn')(new Date(instant)), day);
    });
  }
  it('the zone is Europe/Berlin, whatever zone the runner is in', () => {
    assert.equal(mod.RELEASE_ZONE, 'Europe/Berlin');
  });
});

describe('releaseDateProblem: on the tag a wrong date fails, before the tag it warns', () => {
  const tagInstant = new Date('2026-11-03T00:29:00+01:00');
  it('on the tag, a section dated the day before fails, naming both dates', () => {
    const p = need('releaseDateProblem')({ sectionDate: '2026-11-02', tagInstant, now: new Date('2026-11-03T08:00:00Z') });
    assert.equal(p?.level, 'fail');
    assert.match(p.why, /2026-11-02/);
    assert.match(p.why, /2026-11-03/);
  });
  it('on the tag, a section dated the tag\'s day in Berlin passes, though UTC says the day before', () => {
    assert.equal(need('releaseDateProblem')({ sectionDate: '2026-11-03', tagInstant, now: new Date('2026-11-03T08:00:00Z') }), null);
  });
  it('on the tag, the publish running the next day changes nothing: the tag\'s day decides, not the run\'s', () => {
    assert.equal(need('releaseDateProblem')({ sectionDate: '2026-11-03', tagInstant, now: new Date('2026-11-05T10:00:00Z') }), null);
  });
  it('before the tag, a section not dated today in Berlin is a warning, not a failure', () => {
    const p = need('releaseDateProblem')({ sectionDate: '2026-11-06', tagInstant: null, now: new Date('2026-11-06T23:30:00Z') });
    assert.equal(p?.level, 'warn');
    assert.match(p.why, /2026-11-07/);
  });
  it('before the tag, a section dated today in Berlin is clean', () => {
    assert.equal(need('releaseDateProblem')({ sectionDate: '2026-11-07', tagInstant: null, now: new Date('2026-11-06T23:30:00Z') }), null);
  });
  it('a section with no readable date is a failure, never a pass', () => {
    assert.equal(need('releaseDateProblem')({ sectionDate: undefined, tagInstant, now: new Date() })?.level, 'fail');
  });
});

describe('the release gate asks the rule with the heading\'s date and the tag\'s instant', () => {
  const gate = stripComments(readFileSync(new URL('../../scripts/release-gate.mjs', import.meta.url), 'utf8'));
  it('imports releaseDateProblem from the shared module, so the rule is spelled once', () => {
    assert.match(gate, /import\s*\{[^}]*\breleaseDateProblem\b[^}]*\}\s*from\s*['"]\.\/_shared\/release-date\.mjs['"]/,
      'release-gate.mjs does not import releaseDateProblem from ./_shared/release-date.mjs');
  });
  it('calls it with the date the heading carries and the tag\'s own date from git', () => {
    assert.match(gate, /releaseDateProblem\(\s*\{[^}]*sectionDate\s*:/, 'the gate does not pass the section\'s date');
    assert.match(gate, /creatordate/, 'the gate does not read the tag\'s date from git');
  });
});

describe('the publish workflow has the tag itself before the gate asks for its day', () => {
  const steps = stepsOf(loadWorkflow('.github/workflows/publish.yml').jobs['build-and-push']);
  const isFetch = (s) => /\bgit fetch\b[^\n]*refs\/tags\//.test(shellOf(s));
  const fetchStep = () => {
    const found = steps.filter(isFetch);
    assert.equal(found.length, 1, 'publish.yml has no step that fetches the tag: the gate reads the day of the commit, not of the tag');
    return found[0];
  };

  it('the step stands between the checkout and the gate, and runs for a tag only', () => {
    const at = steps.indexOf(fetchStep());
    const checkout = steps.findIndex((s) => usesOf(s)?.action === 'actions/checkout');
    const gate = steps.findIndex((s) => /release:gate/.test(shellOf(s)));
    assert.ok(checkout >= 0 && gate >= 0, 'publish.yml has no checkout or no gate step: this test measures nothing');
    assert.ok(checkout < at && at < gate, `checkout is step ${checkout}, the tag's fetch ${at}, the gate ${gate}`);
    assert.equal(expressionOf(steps[at].if), "github.ref_type == 'tag'", 'a manual run on a branch has no tag to fetch');
  });

  it('after it, a tag cut past midnight has its own day, though its commit is of the day before', () => {
    const script = shellOf(fetchStep());
    const origin = makeScratchRepo({ prefix: 'tag-day-origin-' });
    const work = makeScratchRepo({ prefix: 'tag-day-work-' });
    /** Runs git in the origin at a given moment: git dates a commit and an annotated tag by this variable. */
    const at = (moment, ...args) => {
      process.env.GIT_COMMITTER_DATE = moment;
      try { return origin.git(...args); } finally { delete process.env.GIT_COMMITTER_DATE; }
    };
    const day = () => need('calendarDayIn')(new Date(work.git('for-each-ref', 'refs/tags/v9.9.9', '--format=%(creatordate:iso-strict)').trim()));
    try {
      at('2026-11-02T23:58:00+01:00', 'commit', '-q', '--allow-empty', '-m', 'release');
      at('2026-11-03T00:00:18+01:00', 'tag', '-a', 'v9.9.9', '-m', 'v9.9.9');
      work.git('remote', 'add', 'origin', origin.dir);

      // What actions/checkout does for a pushed tag: the ref becomes a pointer to the commit.
      work.git('fetch', '-q', '--no-tags', 'origin', `+${origin.git('rev-parse', 'HEAD').trim()}:refs/tags/v9.9.9`);
      assert.equal(day(), '2026-11-02', 'the checkout no longer hides the tag: this test measures nothing');

      execFileSync('bash', ['-e', '-c', script], {
        cwd: work.dir, stdio: 'pipe', env: { ...process.env, GITHUB_REF_NAME: 'v9.9.9', GITHUB_REF_TYPE: 'tag' },
      });
      assert.equal(day(), '2026-11-03');
    } finally {
      origin.cleanup();
      work.cleanup();
    }
  });
});
