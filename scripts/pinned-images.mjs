/**
 * Every container image this repository names, read from the files that name it: `node scripts/pinned-images.mjs`.
 *
 * ## What it prevents
 *
 * A second list. Two jobs of `.github/workflows/image-pin-check.yml` ask about these images: can each still be pulled, and does
 * one have a critical security hole with a fix. A list written by hand, or read twice in two ways, loses the image that was
 * added last. The images come from every `image:` line of the compose files and Kubernetes manifests, and from every `FROM` line
 * of a tracked Dockerfile, except one that names an earlier build stage: the pinned faster-whisper-server digest, for one,
 * stands only in `sidecars/whisper/Dockerfile`.
 *
 * It uses nothing but Node, so a job needs no `npm ci` before it.
 *
 * ## The command line
 *
 * Without an argument it prints every image, one a line. `--first-party-pattern` prints the pattern of the images built here.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isEntryPoint } from './_shared/script-cli.mjs';

/**
 * Images built in this repository or published by its release pipeline: no upstream can take them away. The search for holes reads
 * what they are built from (base images, requirements files, `package-lock.json`), not the finished image. Every local tag here
 * is named `ythril-*`.
 */
export const FIRST_PARTY = String.raw`^(ghcr\.io/ythril-network/ythril|ythril-)`;

const IMAGE_FILES = ['docker-compose.yml', 'testing/docker-compose.test.yml', 'kubernetes/manifests'];

/** The tracked files below `paths`, never the ones only a working folder holds. */
export function trackedFiles(root, paths) {
  return execFileSync('git', ['ls-files', '-z', '--', ...paths], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
}

/** The images the `FROM` lines of one Dockerfile name, earlier build stages left out. */
export function baseImages(dockerfile) {
  const stages = new Set();
  const found = [];
  for (const [, image, stage] of dockerfile.matchAll(/^[ \t]*FROM[ \t]+(?:--\S+[ \t]+)*(\S+)(?:[ \t]+AS[ \t]+(\S+))?/gim)) {
    if (!stages.has(image.toLowerCase())) found.push(image);
    if (stage) stages.add(stage.toLowerCase());
  }
  return found;
}

/**
 * @param {string} root  the repository
 * @returns {{ upstream: string[], firstParty: string[] }} each image once, sorted
 */
export function pinnedImages(root) {
  const textOf = (file) => readFileSync(join(root, file), 'utf8');
  const named = trackedFiles(root, IMAGE_FILES).flatMap((f) =>
    [...textOf(f).matchAll(/^[ \t]*(?:-[ \t]+)?image:[ \t]*["']?([^\s#"']+)/gm)].map((m) => m[1]));
  const bases = trackedFiles(root, ['Dockerfile', '*/Dockerfile']).flatMap((f) => baseImages(textOf(f)));
  const all = [...new Set([...named, ...bases])].sort();
  const ours = new RegExp(FIRST_PARTY);
  return { upstream: all.filter((r) => !ours.test(r)), firstParty: all.filter((r) => ours.test(r)) };
}

if (isEntryPoint(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length === 0) {
    const { upstream, firstParty } = pinnedImages(resolve('.'));
    console.log([...upstream, ...firstParty].join('\n'));
  } else if (args.length === 1 && args[0] === '--first-party-pattern') {
    console.log(FIRST_PARTY);
  } else {
    console.error('usage: node scripts/pinned-images.mjs [--first-party-pattern]');
    process.exitCode = 2;
  }
}
