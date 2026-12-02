/**
 * Which image is the previous release, and is it here? (Q-1003, design revision Q7.) The one answer for a sync test that runs this build
 * against the release before it, and for `npm run test:sync:previous`, which starts that stack.
 *
 * ## The rule
 *
 * The line is the major.minor of the newest stable `vX.Y.Z` tag that is an ancestor of HEAD and not at HEAD. The previous release is the
 * newest stable tag overall below `vX.(Y+1).0`, not at HEAD. Its image is `ghcr.io/ythril-network/ythril:X.Y.Z` (every `v*` tag publishes
 * one, `.github/workflows/publish.yml`). `YTHRIL_PREVIOUS_IMAGE` overrides the pick (CI pins a digest there).
 *
 * ## What it prevents
 *
 * - **A peer that goes stale.** `PREDECESSOR_TAG` (`testing/standalone/_previous-release.mjs`) is a literal and named v5.6.10 while v6.5.7
 *   was published. No literal here: the tags are read where the rule runs.
 * - **The wrong release on main.** main merged an older patch of the line while the release branch tagged newer ones, so "the newest
 *   ancestor tag" and "the newest tag below the package version" both pick 6.5.5 where 6.5.7 is what members run.
 * - **A skew test that ran nothing and reads green.** No tag to pick from, or an image that cannot be pulled, FAILS on CI and is a skip
 *   elsewhere (`absentInputReason`): the guard is inside {@link previousReleaseImage} and {@link previousReleaseImageHere}, so no caller can
 *   drop it.
 *
 * ## Run
 *
 * `node testing/sync/_previous-release-image.mjs` prints the image. `node testing/sync/_previous-release-image.mjs --tag-local` pulls it when it
 * is not here and tags it `ythril-previous:latest`, the image `docker-compose.previous.yml` gives B unless `YTHRIL_PREVIOUS_IMAGE` names
 * another; `npm run test:sync:previous` runs it before the stack's start, so the start itself still runs through `start-test-stack.mjs`.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { REPO_ROOT } from '../standalone/_sources.mjs';
import { absentInputReason } from '../_shared/absent-input.mjs';
import { isEntryPoint } from '../../scripts/_shared/script-cli.mjs';

/** The variable that overrides the pick: an image reference, a digest pin on CI. */
export const PREVIOUS_IMAGE_ENV = 'YTHRIL_PREVIOUS_IMAGE';

/** The local tag `--tag-local` gives the picked image, and the image the previous-release stack runs B on by default. */
export const PREVIOUS_LOCAL_TAG = 'ythril-previous:latest';

/** Where every release's image is published. */
export const PREVIOUS_IMAGE_REPO = 'ghcr.io/ythril-network/ythril';

const STABLE = /^v(\d+)\.(\d+)\.(\d+)$/;
const parts = (tag) => tag.match(STABLE).slice(1).map(Number);
const newestFirst = (a, b) => {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return y[i] - x[i];
  return 0;
};

/**
 * The previous release's tag by the rule, from git's lists: every tag, the tags merged into HEAD, the tags at HEAD. Null when no stable tag
 * is an ancestor of HEAD, or none is below the next line. Pre-releases are never the line nor the pick.
 *
 * @param {{ tags: string[], merged: string[], atHead: string[] }} lists
 * @returns {string | null}
 */
export function pickPreviousRelease({ tags, merged, atHead }) {
  const here = new Set(atHead);
  const stable = (list) => list.filter((t) => STABLE.test(t) && !here.has(t)).sort(newestFirst);
  const [line] = stable(merged);
  if (!line) return null;
  const [major, minor] = parts(line);
  const ceiling = `v${major}.${minor + 1}.0`;
  return stable(tags).find((t) => newestFirst(t, ceiling) > 0) ?? null;
}

/** git's three lists for `head` in `repo`. */
export function tagListsAt(repo = REPO_ROOT, head = 'HEAD') {
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    .split('\n').map((s) => s.trim()).filter(Boolean);
  return { tags: git('tag', '--list', 'v*'), merged: git('tag', '--merged', head, '--list', 'v*'), atHead: git('tag', '--points-at', head) };
}

/**
 * The previous release's image: the override when set, else the picked tag's image. Off CI, `{ skip }` names why there is none; on CI that
 * THROWS.
 *
 * @param {{ env?: Record<string, string | undefined>, lists?: { tags: string[], merged: string[], atHead: string[] } }} [opts]
 * @returns {{ tag: string | null, image: string, from: 'override' | 'tags' } | { skip: string }}
 */
export function previousReleaseImage({ env = process.env, lists } = {}) {
  const pinned = env[PREVIOUS_IMAGE_ENV]?.trim();
  if (pinned) return { tag: null, image: pinned, from: 'override' };
  const tag = pickPreviousRelease(lists ?? tagListsAt());
  if (tag) return { tag, image: `${PREVIOUS_IMAGE_REPO}:${tag.slice(1)}`, from: 'tags' };
  return {
    skip: absentInputReason('no stable release tag is an ancestor of HEAD in this checkout, so no previous release can be picked',
      `Check out with fetch-depth: 0 (the tags), or set ${PREVIOUS_IMAGE_ENV}.`),
  };
}

/** Whether `image` is in the local engine, pulling it once when it is not. */
function imagePresent(image) {
  const inspect = () => spawnSync('docker', ['image', 'inspect', image], { stdio: 'ignore' }).status === 0;
  return inspect() || (spawnSync('docker', ['pull', image], { stdio: ['ignore', 'inherit', 'inherit'] }).status === 0 && inspect());
}

/**
 * The previous release's image, pulled when it is not here. Off CI, `{ skip }` names why it cannot be had; on CI that THROWS.
 *
 * @returns {{ tag: string | null, image: string, from: 'override' | 'tags' } | { skip: string }}
 */
export function previousReleaseImageHere(opts = {}) {
  const picked = previousReleaseImage(opts);
  if ('skip' in picked) return picked;
  if (imagePresent(picked.image)) return picked;
  return { skip: absentInputReason(`the previous release's image ${picked.image} cannot be pulled here`, 'Log the job in to ghcr.io, or pin a reachable image in YTHRIL_PREVIOUS_IMAGE.') };
}

if (isEntryPoint(import.meta.url)) {
  const args = process.argv.slice(2);
  const tagLocal = args.length === 1 && args[0] === '--tag-local';
  if (args.length > 0 && !tagLocal) { console.error('usage: node testing/sync/_previous-release-image.mjs [--tag-local]'); process.exit(2); }
  const picked = tagLocal ? previousReleaseImageHere() : previousReleaseImage();
  if ('skip' in picked) { console.error(`previous release: ${picked.skip}`); process.exit(tagLocal ? 1 : 2); }
  if (!tagLocal) { console.log(picked.image); process.exit(0); }
  if (spawnSync('docker', ['tag', picked.image, PREVIOUS_LOCAL_TAG], { stdio: 'inherit' }).status !== 0) process.exit(1);
  console.error(`previous release: ${picked.image}${picked.tag ? ` (${picked.tag})` : ` (${PREVIOUS_IMAGE_ENV})`}, tagged ${PREVIOUS_LOCAL_TAG}`);
}
