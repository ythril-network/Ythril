/**
 * Convert a space's 4.x array entries into link records — for a space that was never converted by a start of 5.x or 6.x.
 *
 * Usage, from the repo root, with the server built:
 *
 *     node scripts/convert-links.mjs --preview            # count what WOULD move, write nothing
 *     node scripts/convert-links.mjs --preview <spaceId>  # the same, one space
 *     node scripts/convert-links.mjs <spaceId>            # one space, and no marker is set
 *     node scripts/convert-links.mjs                      # every space this instance holds, and mark them
 *
 * **Start with `--preview`.** It reads and never writes, and it answers the question an operator actually
 * has before running a migration against live data: how much is there. Run it again afterwards — the link
 * count rises and nothing else moves.
 *
 * **No start converts links from 7.0 on.** Reach for this when a start ends because a space still holds links in the form from before 5.0:
 * its last line names the space, and names this script when nothing else has to be done first.
 *
 * **Converting one space does not mark it.** `completeLinkage` is set only by a full run, per space, and
 * only where that space's walk had no failures. No run converts a space whose older facts collection has to be merged first, a named or a
 * marked one included: it is left as it is and named. No caller can turn the marker off: with the 4.x arrays removed in 5.0 there is no other
 * shape for a space to be read through. A start takes it off a space that lists a link nothing else holds.
 *
 * **A space that cannot be converted does not stop the others, and the exit code says so.** Each space is converted on its
 * own; one that fails is NAMED with its reason, gets no mark, and has its file seqs left unstamped, and the script exits
 * non-zero so a deploy step does not read a partial run as a clean one. So does a space that is converted and whose file records could not
 * all be given their seq.
 *
 * **It may run beside the server.** A space that a restore, an import or another space act still holds is left alone and named; run the
 * script again when that has ended. One of these that is converted already is no failure: a log line says that it was passed over, its file
 * records with it, and the exit code does not count it.
 *
 * Safe to run twice. A link's id is derived from the connection, so a second run recomputes the same ids,
 * finds them already stored, and writes nothing — which also means an interrupted run is fixed by running it
 * again rather than by working out where it stopped.
 *
 * It never removes an array. See `server/src/brain/links-conversion.ts` for why that is a rule and not a
 * conservative default.
 *
 * Reads the same `CONFIG_PATH` and `MONGO_URI` the server does, so point it at the instance you mean.
 */
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const dist = (p) => pathToFileURL(path.join(process.cwd(), 'server', 'dist', p)).href;

const { loadConfig } = await import(dist('config/loader.js'));
const { connectMongo, closeMongo } = await import(dist('db/mongo.js'));
const { convertSpaceLinks, convertAllLinks, previewSpaceLinks, stampFileMetaSeqs, unreconciledReason } =
  await import(dist('brain/links-conversion.js'));
const { getConfig } = await import(dist('config/loader.js'));

loadConfig();

const args = process.argv.slice(2);
const preview = args.includes('--preview');
const only = args.find(a => !a.startsWith('--'));

/*
 * Every space in `config.spaces` holds its own records and is a conversion subject: a pre-6.0 proxy is a personal view now, outside
 * `config.spaces` (Q-531), so the proxy refusal this script carried, and the `linkConversionConcerns` question it asked, went with it.
 */

await connectMongo();

if (preview) {
  // Reads only. Deliberately the first branch and a separate exit: a preview that shares a line of the
  // conversion's control flow is a preview one edit away from writing.
  const spaces = only ? [{ id: only }] : getConfig().spaces;
  try {
    for (const s of spaces) {
      const p = await previewSpaceLinks(s.id);
      const classes = Object.keys(p.records)
        .filter(k => p.records[k] > 0)
        .map(k => `${k}=${p.records[k]} recs/${p.entries[k]} entries`)
        .join(' ');
      console.log(`${p.spaceId}: ${classes || 'no arrays carry anything'} | link records now ${p.links}`
        + `${p.converted ? ' | completeLinkage IS SET' : ''}`);
    }
  } finally {
    await closeMongo();
  }
  console.log('\npreview only: nothing was written. `entries` is the CEILING on new links — an entry naming a '
    + 'record that no longer exists makes none, and two entries naming the same pair make one.');
  process.exit(0);
}

let reports;
// Every space this run did NOT convert, each with its reason: what the output names and the exit code answers for.
let failedSpaces;
// Every space that IS converted and whose file records did not all get a `seq`, each with its reason.
const unstampedSpaces = [];
try {
  if (only) {
    // One named space converts but is NOT marked complete: `completeLinkage` says every link in the space is
    // a record, and a single-space run is the shape an operator uses to try one first. Marking it from here
    // would let a partial pass answer for the whole instance.
    try {
      const report = await convertSpaceLinks(only);
      reports = [report];
      failedSpaces = report.failed > 0 ? [{ spaceId: only, reason: unreconciledReason(report) }] : [];
    } catch (err) {
      // A space that could not be converted at all is named, with its reason: a stack trace names a line of ours.
      reports = [];
      failedSpaces = [{ spaceId: only, reason: err instanceof Error ? err.message : String(err) }];
    }
  } else {
    // Each space on its own: one that fails is named in `failedSpaces` and the others are still converted and marked.
    ({ reports, failedSpaces } = await convertAllLinks());
  }

  /*
   * THE SEQ STAMP RIDES HERE, and it used to ride inside `convertSpaceLinks`.
   *
   * Giving a pre-4.0 file record the `seq` it never had is a one-time migration over a collection that
   * REPLICATES, and the rule for those is that they migrate lazily — every instance would otherwise stamp
   * the same records with its own counter at whatever moment it restarted, and each would win the
   * last-writer-wins comparison against the others in turn.
   *
   * So it lives on the operator path, which is this file, and it covers BOTH branches from one place —
   * a second call inside the `if` above is the shape that lets one branch drift away from the other.
   *
   * NOT for a space that failed. A file's `seq` is what makes it page to a peer, and a space whose walk was partial is a
   * space the operator is about to run again: stamping its records now would hand them a counter value from a run that
   * did not finish. The output says so beside each such space.
   */
  const failedIds = new Set(failedSpaces.map(f => f.spaceId));
  for (const r of reports) {
    if (failedIds.has(r.spaceId)) continue;
    // Each space on its own, like the conversion: one whose file rows cannot be written, or that an act took meanwhile, is named and the
    // next one is still stamped. Its links are converted, so it is not a failed conversion.
    try {
      r.fileSeqsStamped = await stampFileMetaSeqs(r.spaceId);
    } catch (err) {
      unstampedSpaces.push({ spaceId: r.spaceId, reason: err instanceof Error ? err.message : String(err) });
    }
  }
} finally {
  await closeMongo();
}

const failedIds = new Set(failedSpaces.map(f => f.spaceId));
const unstamped = new Map(unstampedSpaces.map(f => [f.spaceId, f.reason]));
for (const r of reports) {
  if (failedIds.has(r.spaceId)) continue;
  const scanned = Object.entries(r.scanned).map(([c, n]) => `${c}=${n}`).join(' ');
  const done = `${r.spaceId}: ${scanned} | links added ${r.added} | failed ${r.failed}`;
  if (unstamped.has(r.spaceId)) console.error(`${done} | converted | file seqs NOT stamped (${unstamped.get(r.spaceId)})`);
  else console.log(`${done} | file seqs stamped ${r.fileSeqsStamped ?? 0}`);
}
for (const f of failedSpaces) {
  console.error(`${f.spaceId}: FAILED (${f.reason}) | not converted, its mark is as before | file seqs NOT stamped`);
}
if (failedSpaces.length > 0) {
  console.error(`\n${failedSpaces.length} space(s) were NOT converted: ${failedSpaces.map(f => f.spaceId).join(', ')}. `
    + `${only ? '' : 'Every other space was converted. '}No start retries them: run this again once the cause is fixed.`);
}
if (unstampedSpaces.length > 0) {
  console.error(`\n${unstampedSpaces.length} space(s) hold file records without a seq, which do not reach a peer: `
    + `${unstampedSpaces.map(f => f.spaceId).join(', ')}. Run this again once the cause is fixed.`);
}
if (only) console.log('single space: completeLinkage was NOT set — run without an argument to mark the instance.');

// A non-zero exit when a space was left unfinished, so a run inside a deploy step does not report success over a partial walk.
process.exit(failedSpaces.length > 0 || unstampedSpaces.length > 0 ? 1 : 0);
