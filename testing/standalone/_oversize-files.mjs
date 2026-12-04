/**
 * Which source files are over their size limit, in CODE lines. The one measurement, for three readers: the
 * standalone test that reports it, the command line (`node testing/standalone/_oversize-files.mjs` prints one
 * JSON object per file), and the project's ticket check, which requires an open decomposition Work-Item for
 * every file it names.
 *
 * Owner, 2026-09-28: "this rule needs to be adjusted: 1. It should not block current work 2. It should flag the
 * file for decomposition, which is a workitem". Until then a file crossing its limit failed the build, and the
 * way out was a hand-written raise with a paragraph excusing it — a reason nobody queued anything for. Now
 * crossing the limit never fails a build; it puts the file in front of the ticket check, which fails until a
 * Work-Item exists to split it. So the work that caused the growth ships, and the growth becomes work.
 *
 * A file's limit is its FROZEN entry when it has one (the size it already carried), else CEILING.
 */
import { trackedSources, SERVER_CODE_ROOTS } from './_sources.mjs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isEntryPoint } from '../../scripts/_shared/script-cli.mjs';

export const ROOT = process.cwd();

/** Source files that carry behaviour. Specs are excluded — a long test file is usually a thorough one. */
export function sourceFiles() {
  return trackedSources([...SERVER_CODE_ROOTS, 'client/src'])
    .filter(f => f.endsWith('.ts') && !f.endsWith('.spec.ts') && !f.endsWith('.d.ts'));
}

/** Lines that are neither blank nor comment. Block comments are tracked across lines. */
export function codeLines(src) {
  let n = 0, inBlock = false;
  for (const raw of src.split('\n')) {
    const t = raw.trim();
    if (inBlock) { if (t.includes('*/')) inBlock = false; continue; }
    if (!t) continue;
    if (t.startsWith('//')) continue;
    if (t.startsWith('/*')) { if (!t.includes('*/')) inBlock = true; continue; }
    n++;
  }
  return n;
}

/**
 * Ceiling for a file with no entry below. Set just above the largest file that is NOT already frozen, so a
 * new module has room to be substantial without becoming the next thing on this list.
 */
export const CEILING = 650;

/**
 * Files already above the ceiling, frozen at their measured size (2026-08-06).
 *
 * Not an allowlist of things that are fine — a list of what is large, kept visible. Lower a number when a
 * file shrinks; raising one is a decision to make deliberately and to say why in the commit.
 */
export const FROZEN = {
  // 676 -> 502. It crossed the 650 ceiling when the rights matrix was wired in, was frozen with a note
  // saying the number should go DOWN rather than up again, and the create dialog came out (Q-5).
  //
  // It is now UNDER the ceiling and stays on this list on purpose: an entry here is a ratchet, and removing
  // it would hand the file back the 148 lines of headroom the extraction just removed. The dialog it lost
  // lives in `token-create-dialog.component.ts` at 207.
  // 502 -> 526: the per-row "edit rights" action, its state, and the saved handler. The DIALOG went to
  // `token-rights-dialog.component.ts`; what landed here is the entry point, which belongs to the page that
  // owns the rows. Raised rather than worked around — hiding a row action somewhere it does not belong to
  // keep a number down is the trade this list exists to let us decline.
  // 526 -> 532: the danger zone moved into the token editor, which added the routing method the editor emits
  // into plus its two bindings. Six code lines.
  //
  // Note the direction this file COULD go instead: rotate and revoke are now in the editor, so the two row
  // icons on the list are a second way to reach the same actions and removing them would pay this back with
  // change to spare. Not done here, because dropping a familiar affordance from a page is the owner's call and
  // not a side effect of adding one elsewhere. Recorded under G-1.
  // 532 -> 341 on 2026-08-12. The own-rights panel pushed this file 8 lines past its ceiling, and the ratchet's
  // own rule is to pay that with an extraction rather than raise the number: 199 lines of CSS moved to
  // `tokens.styles.ts`, beside the `dialog.styles.ts` already there. Lowered to what it now measures and KEPT,
  // because deleting the entry is how a file quietly earns the right to grow back.
  // RAISED 341 -> 343 to move the permission pill off the removed `admin`/`readOnly` flags: one import
  // and one accessor. A template needs its callable on the component, so the accessor cannot live in the
  // shared helper — it is a one-line arrow, and the reasoning went into a TS comment because the prose
  // would otherwise sit inside the template STRING and count as code. The flags could not express a
  // per-space grant, so the pill labelled a token that can write in one space "read-only".
  // NO DECOMPOSITION: 343 code lines is not a god file, and the raise was two lines moving a permission
  // pill onto the rights matrix. Splitting a page this size costs a reader more than it saves.
  'client/src/app/pages/settings/tokens.component.ts': 275,
  // `client/src/app/pages/files/file-manager.component.ts` WAS HERE, at 1 618 code lines, and it was the
  // largest file in the repository. It came off this list on 2026-09-03 at 591 — under the ceiling, so it
  // is no longer a god file and no longer needs an entry.
  //
  // **Thirteen cuts, and the entry is DELETED rather than kept at a low number**, because this map is what
  // is large right now and not a monument to what used to be. The story of the cuts is in the CHANGELOG,
  // which is where a reader goes for what happened; what belongs here is only what is still over the line.
  //
  // Worth one sentence, because the shape will turn up again: the last four cuts were the ones that
  // mattered and they were the ones nobody had taken. Chasing "how many API calls does this page still
  // make" moved 65 lines; a THIRD of the file was its inline template and stylesheet, which no store
  // extraction could reach, and taking those out as two components is what ended it.
  'client/src/app/pages/schema-library/schema-library.component.ts': 1112,
  // RAISED 966 -> 975 for `P-32`: a sixth sync family. The push call, the pull call, both watermark
  // entries, and the two signatures widened to accept it — every line of it is the engine deciding what
  // crosses the wire, which is what this file is for. The MERGE it needs is already elsewhere: both
  // directions write file metadata through the one arrival writer (`sync/arrivals.ts`, with the pipelines of
  // `sync/file-meta-write.ts`), instead of this file holding a second.
  //
  // NO DECOMPOSITION: PAID. This raise owed `A-12`, and it has shipped — so the marker is the settled form
  // the three raises above use, not an annotated live one.
  //
  // The six families were written out TWICE in this file, once as `pullType` calls with their
  // result plumbing and once as `pushCollection` calls, so a seventh was six edits. The shape it asked for
  // — a table of `{ collection, payloadKey, extraFilter }` iterated by both halves — shipped as
  // `sync/replicated-families.ts`, OUTSIDE this file, because a refactor that made the engine bigger would
  // have charged the raise a second time.
  //
  // **Do not write the OPEN marker keyword here in order to retract it.** `todo-consistency.mjs` reads that
  // keyword as a claim that the task is still owed and checks its id against the queue — it cannot tell a
  // live marker from one being quoted to say it is finished, so quoting it re-arms a settled debt and then
  // fails against a task that has correctly LEFT the queue. Written the wrong way round first, and both
  // gates said so in turn: the open keyword failed `todo:check`, and dropping every marker failed the
  // "every raise is answered" case here. The settled form answers one and is invisible to the other, which
  // is why it exists; the account of what the debt cost belongs in prose beside it.
  //
  // RAISED 975 -> 979 for `Q-2`, and the four lines ARE the fix. Each direction now builds its transfer
  // set once, as a named object, because the alternative was what was there: the set inline in one
  // argument and a SECOND hand-written list of the same families in the next one. Pull's had six entries
  // and push's five, so file metadata could hold that watermark back and never advance it, and a cycle
  // whose only change was file metadata re-sent the same page for ever. A third list — the local seq bump
  // — omitted it too.
  //
  // Reclaimed seven of the eleven by formatting and by moving the whole-file transfer budget into
  // `peer-fetch.ts`, where the file that owns each budget's meaning can hold the rule. The rest was paid
  // back by the decomposition above, which deleted both enumerations rather than shortening them.
  //
  // RAISED 979 -> 984 for `N-1`, the peer version floor. Five lines: the import, one call to
  // `assertPeerAtFloor`, our version on the outbound self-record, and storing the version a peer
  // piggybacks back. The comparison, the refusal text and the config re-read all live in
  // `sync/peer-floor.ts` — this file holds only the two lines that say WHERE in the cycle the floor
  // applies, which is a fact about the cycle and cannot move out of it.
  //
  // Paid back by the decomposition above, which deleted both six-family enumerations rather than
  // shortening them.
  //
  // 984 -> 986 with the same PR, after CI refused the first rule: the two lines are the
  // `versionCheckedAt` stamp and its `changed` flag, written on the exchange whether or not a version
  // came back. That stamp is what separates 'answered and named none' from 'never exchanged with' —
  // conflating them refused every asymmetric network for ever, so this is the fix rather than growth.
  //
  // LOWERED 986 -> 962 with `F-42`/`Q-59` (sync-carries). The ten hand-written `+=` lines summing a member's counts
  // became one loop over every family, which is also the fix for links never reaching the cycle totals; change-note
  // delivery (one call in the governance step) and the push refusal count (`push-refusals.ts`) live beside it. The
  // ceiling follows the file down, so the reclaimed lines are not room to regrow into.
  //
  // 962 -> 964 in the same PR, after review: a refused record went into the member's incomplete list, which is the
  // FAILURE path — it raised the peer's failure count and, at the threshold, logged "PEER UNREACHABLE" for a peer
  // that had answered 200. The two lines are the separate refusal channel (collected per member, counted per cycle
  // into a partial status). NO DECOMPOSITION: the counting lives in `sync/push-refusals.ts`; what stays here is
  // where in the cycle a refusal is recorded, which is a fact about the cycle.
  // 964 -> 802: file sync (tombstones, manifest, bytes) moved whole into `sync/file-sync.ts` (Q-68), which the
  // fix for a renamed space's files and the last-agreed-hash conflict rule both change.
  // LOWERED 802 -> 746 with `Q-107` part 1: the pull's page write (`batchUpsertBySeq`) moved into the one arrival
  // writer, `sync/arrivals.ts`, which every door now stores through. The ceiling follows the file down.
  // LOWERED 746 -> 740 with bundle-30: the two peer budgets moved into `sync/peer-timeouts.ts`, because the
  // receiver's hold deadline is derived from the batch one (`db/write-bound.ts`).
  // LOWERED 740 -> 739 with bundle-30 §D (`Q-204`): the pull hands its page to the push's page accept
  // (`sync/accept-page.ts`) and reads its verdicts, instead of writing it and reading the writer's refusals.
  // LOWERED 739 -> 733 with bundle-30 I13: the pull's linkage check moved into a `finally` (+4 lines past 739), and
  // vote-round retention (`isRoundPrunable`, `pruneExpiredRounds`) moved out to `sync/vote-round-retention.ts`, a
  // rule about rounds rather than transfers with its own tests.
  // LOWERED 733 -> 640 with bundle-52 (`Q-277`): the per-family pull (`pullType`) and push (`pushCollection`) left for
  // `sync/pull-family.ts` and `sync/push-family.ts`, over the two pagers that own a position inside a run of equal seqs
  // (`sync/seq-run-pager.ts`, `sync/push-seq-runs.ts`). The ceiling follows the file down.
  // LOWERED 640 -> 453 with bundle-106 PR A (§3.3a, §3.4): the per-space turn, the pull and the push moved out to
  // `sync/space-exchange.ts`, where the hold chooses the spaces, the turn enters the fence and every mark asks the hold.
  // LOWERED 453 -> 406 with bundle-106 X11: what a served vote list changes here (shape, evidence, adoption, cast merge) moved out to
  // `sync/served-rounds.ts`; the engine fetches the list and settles what changed.
  // LOWERED 406 -> 405 with bundle-81 I2 (the cycle's accounting moved to `sync/cycle-outcome.ts`, the 5.x refusal is one fold).
  // LOWERED 405 -> 368 with bundle-39 (Q-220): both doors classify a member's turn in `sync/cycle-outcome.ts`, which now holds the
  // failure counting and PEER UNREACHABLE the engine carried twice. LOWERED 368 -> 367 with bundle-39 D5: the in-flight counter became a
  // `DetachedWork` (`util/detached-work.ts`). LOWERED 367 -> 360 with the bundle-39 duplicated-rule merge: both doors run a member's turn through
  // `CycleOutcome.runMember` (`sync/cycle-outcome.ts`), which holds the stop guard and the thrown-turn read the engine wrote twice.
  // LOWERED 360 -> 353 with bundle-231 (Q-675): the progress holder and the sync-cycle boundary grew the file to 372, and the per-network cycle runner
  // (the coalescing runner, the progress type, the cycle counter, `isNetworkSyncing`) moved out to `sync/network-cycle-runner.ts` to pay it back.
  'server/src/sync/engine.ts': 353,
  // 958 -> 684: the per-type editor body moved into `schema-type-editor.component` so the Brain Overview
  // could open the same editor. Lowered rather than left — a frozen number 274 lines above the real size
  // is 274 lines this file could regrow into without the gate saying a word.
  // RAISED 684 -> 685: ONE LINE, `G-12` — the binding that hands the shared type editor the space's
  // entity type names, which is the vocabulary an edge label's ends are picked from. It belongs to the
  // host by construction: the editor has two of them and neither one's state service is injectable from
  // the other, which is why the editing operations are pure functions in the first place.
  //
  // NO DECOMPOSITION: the body of this tab already LEFT — the per-type editor is `schema-type-editor`,
  // which is what made this a one-line change instead of a fifty-line one. What remains is the tab's own
  // shell: the collection sub-tabs, the type list, the import/export toolbar and the save. 685 code lines
  // is not a god file, and splitting a page this size again costs a reader more than it saves.
  //
  // 685 -> 690 (2026-09-17, `B-18`). A type could not be RENAMED — the name is a map key, so the
  // editor offered add and delete and nothing between, and a spelling mistake cost every property on
  // the type. THE DECOMPOSITION THIS GATE ASKS FOR WAS DONE: the name and its edit affordance are
  // `schema-type-name.component.ts`, which took the edit mode, the draft, the refusal message and the
  // commit rules out of here. What is left is five lines of wiring — one element in the template and
  // the closure that tells it what a rename means to this host — and those cannot be split from the
  // thing they wire. Raised rather than worked around.
  'client/src/app/pages/settings/space-schema-tab.component.ts': 690,
  // 839 -> 843: `typeSchemasMode` on the update body and the replace branch in `mergeSpaceMeta`. Both are
  // small and belong beside the merge they qualify — splitting a two-branch decision across files would
  // make the contract harder to read, not easier.
  // 843 -> 844: one Zod line accepting `faceDescriptorDims` on the CREATE body. It is on the UPDATE body too
  // now — refused by state rather than by surface, see `face-width-refused-by-state-not-surface.test.js` —
  // which is a second Zod line in the same file, and both schemas are `.strict()` so there is nowhere smaller
  // to put either.
  // RAISED 844 -> 847 for `suppressEmbeddings`: the field on `SpaceMetaBody`, the field on `TypeSchemaZ`, and the
  // `!== undefined` merge guard. Both schemas are `.strict()`, so an unlisted field is REJECTED rather than
  // ignored — there is no "put it beside this file" for a field the API must accept. Raised rather than split
  // because this is its FIRST raise; `config/types.ts` is the cautionary case, and the rule stands: a fourth
  // raise of one file is the signal to split it instead of raising a fifth time.
  // RAISED 847 -> 849 for the re-embed route: an import and a registration call, nothing else. Inline it was
  // +28 (route body plus its Zod schema), which would have been the SECOND double-digit raise of this file in two
  // PRs — so the route moved to `api/spaces-reembed.ts` instead and only its mount point stayed. That is what the
  // ratchet is for: not to forbid growth, but to make the second raise in two PRs visible enough to answer.
  // RAISED 849 -> 851 for the usage-reset route: an import and a registration call, nothing else. The route
  // body itself is +47 lines and lives in `api/spaces-activity.ts`, the same shape `spaces-reembed.ts` took and
  // for the reason written above it — this file has been raised four times, and the answer to the fifth is to
  // put the route beside its mount point rather than inside it.
  //
  // 851 -> 656, and this is the raise being PAID rather than taken. Four of the five raises above were Zod lines,
  // because `SpaceMetaBody` and `TypeSchemaZ` are `.strict()` and an unlisted field is REJECTED — so there was no
  // "put it beside the feature" for a field the API must accept. The schemas were what kept pulling this file up,
  // so the schemas left: `spaces/body-schemas.ts`. The PATCH decision chain went to `spaces/meta-update.ts` in the
  // same change, because an MCP tool has to reach the same refusals rather than a weaker copy of them (B-2).
  // Lowered to what it now measures and KEPT on this list — deleting the entry is how a file quietly earns the
  // right to grow back into 195 lines of headroom it did not ask for.
  //
  // 656 -> 589 in the follow-up: `applySpaceMetaUpdate` took the writes as well, so `PATCH /:id` is now the two
  // jobs a route should have — read the header, turn an outcome into a status. The 67 lines are the vote round and
  // the peer notify, which moved because the MCP tool needs them and a tool that skipped the vote would be a
  // governance bypass rather than a missing feature.
  // NO DECOMPOSITION: already PAID, 851 -> 656 -> 589, by moving two route bodies out to `spaces-reembed.ts`
  // and `spaces-activity.ts` and keeping only their mount points. This is the answer the rule asks for,
  // done rather than queued.
  'server/src/api/spaces.ts': 589,
  // 769 -> 773: `openBrainDrawer` gained two overload signatures and its `lastSaved` effect reads the
  // record inside each branch so the discriminant narrows it. Four lines of TYPES, no new behaviour —
  // raised deliberately rather than worked around, which is what this list is for.
  // RAISED 773 -> 774 for one import. `canEdit` moved off `me.readOnly` onto the rights matrix, and the
  // import is the whole cost — the alternative is inlining the predicate, which is a second copy of a
  // rule the server already owns.
  // RAISED 774 -> 793 for L-12: tapping a chrono/memory/file node or a synthetic edge opened an empty panel,
  // because every tap fetched an entity. The DECISION — which collection, or why none — was extracted to
  // `graph-record-lookup.ts` first, where it is a pure function with its own spec; what remains here is the
  // wiring and one template block, and there is no version of the fix that adds nothing to this file.
  //
  // This is the largest raise on the list by an order of magnitude, and it is the signal the list exists to
  // give: the component cannot absorb behaviour any more.
  //
  // NO DECOMPOSITION: PAID, twice over. This raise owed G-2, which took the two record cards out (793 -> 688),
  // and then G-7, which took the panel headers and the toolbar and deleted six members nothing read
  // (690 -> 641). The file is now UNDER the 650 ceiling.
  //
  // The marker was CHANGED rather than deleted: a closed task cannot stay named on a raise, because the
  // tracker rule checks that every id named this way is actually in the queue — and an id that is not is
  // indistinguishable from one that was never filed.
  //
  // Note for whoever edits this next: that rule matches the marker pattern anywhere in this file, prose
  // included, so a sentence merely QUOTING a retired marker fails the check. Write the id and the word apart.
  //
  // 793 -> 688. G-2 PAID. It was TWO cards, not one, and ~115 lines rather than ~87: the node card and its
  // near-twin for edges, now `app-graph-node-record-card` and `app-graph-edge-record-card`. Their style rules
  // moved with them — a parent's styles do not reach a child's template, and `.record-card`'s `flex: 0 0 50%`
  // is what makes the panel two columns.
  //
  // The entry STAYS, lowered rather than deleted, for the reason written above `brain.component.ts`: an entry
  // here is a ratchet, and removing it would hand this file back the 105 lines the extraction just took away.
  // It is still over the 650 ceiling, so the next reader can see there is more to take out.
  // 688 -> 689: ONE line, and it is the G-5 fix reaching the card — the `[kind]` binding, without which the
  // branch on kind is inert and a memory still renders a blank name. Raised without argument, for the reason
  // written above `brain.component.ts`: a ratchet that made a one-line bug fix negotiable would be a gate
  // encouraging the wrong outcome. G-7 stood at the time and has since been paid.
  // 689 -> 690: ONE line again, the `[unavailable]` binding that lets the EDGE card say why a synthetic edge
  // has no record. Without it the branch exists and nothing feeds it — the same inert-wiring shape as G-5's
  // `[kind]`, which is why both are pinned by a rendering test rather than a method call.
  // 690 -> 641, and UNDER the 650 ceiling for the first time since it went on this list (G-7 paid).
  //
  // Three things, not one. The two panel headers became `graph-panel-header.component.ts` — one bar rendered
  // twice, differing in a title, a badge and whether the eye button shows. The toolbar became
  // `graph-toolbar.component.ts`, the largest self-contained block left. And six members were deleted because
  // nothing read them: `panelTitle` was computed for exactly this extraction and never wired in, while both
  // headers hand-wrote the same expression; `toggleSort` and `sortArrow` were left behind when the detail
  // table moved to a child that does not sort, and were still covered by four passing specs.
  //
  // The entry STAYS at the real number rather than being deleted, for the reason written above
  // `tokens.component.ts`: removing it would hand the file back the 49 lines the extraction just took.
  // RAISED 641 -> 642: ONE LINE, and it DELETES a copy. The popup's type was the four knowledge kinds
  // written out locally; it now imports the union. The import line is the whole raise.
  // NO DECOMPOSITION: this is the opposite of the growth this list exists to catch — a local duplicate of a
  // shared vocabulary became a reference to it, and the file is 8 lines over a ceiling it was already over.
  // Splitting a page for one import would cost a reader more than it saves.
  // 642 -> 619 (Q-162). Three questions left the page, each to its own module: whether a load is in flight and
  // slow enough to explain (`graph-load-watch.ts`), which linked records the panel's filter leaves showing
  // (`graph-detail-filter.ts`), and what a node or an edge lists (`graph-linked-fetch.ts`, one fetch where the
  // node and edge panels each carried a copy). Lowered to the real number, as the ratchet asks.
  // 619 -> 617 (Q-190). The page had grown to 635 and two more questions left it: what a tap on the canvas
  // selects, the root included (`nodeForTap` and `rootAsNode` in `graph-panel.ts`, which replace two copies of the
  // root-to-node literal), and the two canvas operations the page spelled out inline (`setEdgeLabelsHidden`, which
  // the render already carried a second copy of, and `fitToCanvas`, in `graph-cytoscape.ts`).
  'client/src/app/pages/graph/graph.component.ts': 617,
  // 753 -> 764: `backfillTokenRights`. This file is where config migrations already live — the media
  // master-switch and space-description ones are both here — so a fourth belongs beside them rather than in
  // a module only the loader would ever call.
  'server/src/config/loader.ts': 764,
  // 748 -> 485 (Q-391). The Contradictions section left the tab as the Forks section had: its list and actions are
  // `review-contradictions-state.ts`, its rendering `review-contradictions-panel.component.ts`, and the confidence
  // meter's percent and band, which the Duplicates cards share, `review-score.ts`. Under the ceiling, and kept: an
  // entry here is a ratchet, and removing it would hand the tab back the lines the extraction just took.
  'client/src/app/pages/brain/review-tab.component.ts': 485,
  // 744 -> 689, and this one is PAID rather than raised.
  //
  // The history matters because the pattern is what goes wrong: 739 -> 744 was a raise, taken deliberately to
  // ship a 5x embedding fix an operator was already paying for, with the debt recorded instead of forgotten.
  // The four pure functions — merge, rank, and the two text projections — then moved to `recall-shape.ts`,
  // which took 124 lines out and left the part that genuinely needs a database.
  //
  // Frozen at what the file now IS, not at the old ceiling. A freeze left above the real number is a budget
  // for the next 55 lines nobody argued for.
  // 689 -> 690: ONE line, and the reduction from four is the point.
  //
  // Widening recall's filter to accept raw MongoDB first threaded a second `mongoFilter` parameter through three
  // signatures — four added lines, and this gate objected. It was right to: the behaviour belonged beside this file, not
  // inside it. It lives in `recall-filter.ts` now, and the two grammars travel in ONE parameter, which is a smaller design
  // than two mutually-exclusive channels a reader has to know about.
  //
  // What is left is the import of `isRawFilter` and its type. A file cannot use a guard without importing it, so this line
  // is the irreducible cost of the feature reaching the code that runs it.
  // 690 -> 683. `DupeCheckOpts` moved to `write-options.ts`, and it is a WRITE type: five writers and the
  // write routes' shared helper import it, while this file only declared it. Adding one optional field —
  // the record tier of `suppressEmbeddings`, which no create could state — pushed this file past its
  // freeze, and that was the gate working: every addition to what a CREATE accepts had been landing in the
  // recall module because that is where the type already was.
  //
  // Lowered rather than raised, which is the outcome this list is for.
  // RAISED 683 -> 684: ONE LINE, and it deletes a copy. `RecallKnowledgeType` was the five record kinds
  // written out here; it is now an alias of the one tuple, and the import line is the whole raise.
  // NO DECOMPOSITION: this is the opposite of the growth this list catches — a local duplicate of a shared
  // vocabulary became a reference to it. `recall.ts` is 34 over a ceiling it was already over, and the
  // seed traversal already moved out to its own module.
  // RAISED 684 -> 686 for `P-34`: TWO LINES, and each one closes a defect rather than adding behaviour.
  // `MAX_PER_TYPE_CANDIDATES` is the absolute bound the per-type over-fetch never had — the owner's
  // ruling removed the ceiling on `topK`, and a fetch that scales off it without a limit of its own is an
  // oversized request becoming an oversized query. `includeFreshWrites?: boolean` on `recallGlobal`'s
  // options is the other: the MCP tool's cross-space branch had nowhere to put that flag, so the one
  // parameter whose purpose is "find what I just wrote" was silently inert on the idiomatic call.
  // NO DECOMPOSITION: two declarations, one a constant with its reasoning attached. Splitting a file to
  // house a number is the make-work this list's own rule warns against, and the real decomposition of this
  // module already happened — the seed traversal is its own module and the create-shape vocabulary moved
  // out, which is what took it from 718 down.
  // RAISED 686 -> 689 for `F-26`: TWO IMPORTS AND A CONTINUATION, and there is no smaller form.
  // A chrono hit's status is now resolved per TYPE, and the one thing this file must not do is resolve it
  // itself — a `?? 'overdue'` here would be the second implementation, and the symptom is a recall hit
  // disagreeing with a direct read of the SAME record, which is the defect the owner's ruling was made to
  // end. So it imports the resolver and the existing `getSpaceMeta`, and the reasoning that would otherwise
  // sit here as a comment lives in `brain/chrono-date-policy.ts` beside the function.
  // NO DECOMPOSITION: the alternative to these three lines is not a smaller file, it is a duplicate policy.
  // The real decomposition of this module already happened — the seed traversal and the create-shape
  // vocabulary are their own modules, which is what took it down from 718.
  // 689 -> 690: one parameter. The rerank step could only increment a counter, so a reranker that was
  // unreachable or refusing the batch size reached a dashboard and never the caller — against a
  // `degraded` reason the integration guide already documents. Routing it through the helper that
  // reports both is the whole change; there is no new behaviour here to put beside the file.
  // 690 -> 691: one IMPORT line. `A-5` routes every collection name through `spaceCollection`, which
  // carries the space-id charset check a template string cannot. No behaviour moved into this file —
  // the change is that a name it used to build itself is now asked for.
  // 691 -> 660: the collection suffix per knowledge type, the field projection per type and the parent-file attachment for chunk
  // results are `recall-rows.ts` (49 code lines), a different subject from the search that stayed: they answer "which collection and
  // which fields is a recall result read from", with no deadline, embedder or ranking in them. (The file measured 705 when moved.)
  'server/src/brain/recall.ts': 660,
  // 678 -> 687: two conditional notices on the face card — the enable pin stating what it does NOT reach, and
  // "configured but not in use" for a stored endpoint awaiting acknowledgement. Nine lines of markup, and the
  // first attempt wanted THIRTY because the reasoning was written as HTML comments inside the template. That
  // was the signal: prose in an Angular template is counted as code AND lexed as markup, and the lexing part
  // had just blinded `infra-managed-locks-every-field` to two enclosing guards. The reasoning moved to a JS
  // doc comment above the class (`FACE_CARD_NOTES`), which is where it was always safer, and what is left is
  // the two blocks a reader has to see to know the notices exist.
  // LOWERED 687 -> 666. Three document cards needed a Save each, which is 27 lines past the freeze — and
  // that is this gate doing its job rather than an inconvenience: the Save block was the SAME FIVE LINES in
  // ten places, differing only in the card id. It is `card-save.component.ts` now, so the tab shrank by more
  // than the three cards added. `display: contents` on that component keeps the button a flex item of the
  // footer row, so every ordering rule that was already there still matches.
  'client/src/app/pages/settings/media-processing/models-tab.component.ts': 666,
  // 675 -> 677: `rights` on TokenRecord, plus its import. FOURTH raise of this file in one session, and the
  // first attempt wanted SIX lines because the shape was written inline. That was the signal, so the shape
  // moved to `config/rights-shape.ts` — a leaf both this file and `auth/` can import without a cycle — and
  // what is left here is one field and one import. The answer to a file that keeps growing is to stop
  // putting things in it, not to raise the number again. The domain split is filed in ARCHITECTURE-TODO.
  // 674 -> 675: `spaceOrigins` on NetworkConfig. **THIRD raise of this file in one session** (672 -> 673 ->
  // 674 -> 675), and that is the signal this list exists to send rather than a run of bad luck. Each was one
  // honest line of type whose behaviour lives elsewhere, and each was individually correct — which is
  // precisely how a god-file grows. Filed as work in ARCHITECTURE-TODO: this file is the config CONTRACT for
  // every subsystem, and it wants splitting by domain, not another line.
  // 673 -> 674: `faceDescriptorDims` on SpaceConfig. One line of type again, and the behaviour it names is
  // in `vector-index.ts` and `lifecycle.ts`. A space's shape belongs in the space's type; the alternative is
  // a side-table of per-space settings, which is a worse trade than one line.
  // 672 -> 673: `allowInProcessFallback` on `faceRecognition.externalModel`. ONE line of type, and the
  // behaviour it names lives in `face-external.ts` and `face-embedder.ts`, not here. The alternative —
  // a face-only config module re-exported from this file — would split the config contract across two
  // places to save a single field, which is the trade this list exists to let us decline.
  // LOWERED 677 -> 645 (Q-3, slice 1). The knowledge-schema vocabulary — merge functions, `PropertySchema`,
  // `TypeSchema`, `ValidationMode`, `KnowledgeType`, `SpaceMeta` — moved to `config/types-knowledge.ts`, a leaf
  // that imports nothing. This entry took FOUR raises in two days and the comment below said the fifth should
  // be a split instead; that is this. The number matters less than where the growth now goes: per-type schema
  // fields land in the leaf, so Q-2's `suppressEmbeddings` is not a fifth raise of this file.
  // LOWERED 645 -> 578 (Q-3, slice 2). The network types moved to `config/types-networks.ts`, which imports
  // `SpaceMeta` from the slice-1 leaf rather than back from `types.ts`. 677 -> 645 -> 578 across the two slices,
  // and the first attempt at this move — before the leaf existed — reached 609 while silently degrading
  // `NetworkConfig` to `any` in a caller. The number was never the point; where the growth goes is.
  // RAISED 578 -> 579 for `FileMetaDoc.sha256`: one optional field, and there is nowhere else a field on a
  // document type can live. It is what lets the media dispatcher tell identical bytes from new ones, so a
  // re-upload stops re-running vision and speech-to-text over content already embedded. Optional on purpose:
  // absent means "unknown", which processes rather than assumes, and it fills itself on the next write —
  // file records SYNC, so a boot migration would have been the wrong shape.
  // NO DECOMPOSITION: a type file grows with the domain it types, and the raise was ONE optional field on a
  // doc type. Splitting shared interfaces by size would put a record's fields in a different file from the
  // record, which is worse to read and worse to keep correct.
  // RAISED 579 -> 580 for `LinkDoc`, twelve lines of one new record type. The file was at 568 when this was
  // measured, so the recorded ceiling had eleven lines of slack in it and the true growth is twelve.
  // NO DECOMPOSITION: the argument above still applies and this is the case it was written for — a record's
  // fields belong in the same file as the records it is deliberately not. `LinkDoc` exists to say what an
  // `EdgeDoc` is not, and reading the two apart is how they drift back together.
  // RAISED 580 -> 581 for `SpaceConfig.completeLinkage`, one optional field. Same answer as `sha256` above and
  // for a sharper reason: WHICH interface a flag sits on IS the behaviour here. `SpaceMeta` is voted and
  // applied network-wide, `SpaceConfig` is local — so moving this field to save a line would arm one
  // instance's conversion marker on peers that had converted nothing. There is no smaller place for it.
  // RAISED 581 -> 582 by ONE line: `CHRONO_STATUSES` becomes a TUPLE and `ChronoStatus` derives from it.
  // The five status names were written out FIVE times across the server — the REST route, the batch
  // importer and three MCP schemas — and a sixth copy in the shared write-shape table had `ongoing` and
  // `unknown` where the product has `active` and `overdue`. Every unit test passed, because they assert
  // that a BAD status is refused and a wrong list still refuses bad ones; a Docker suite asking for
  // `status=overdue` is what found it.
  // NO DECOMPOSITION: a union type cannot be iterated at run time, which is WHY every door built its own
  // list. The tuple has to live beside the type it derives, and that is here.
  // RAISED 582 -> 583 for `FileMetaDoc.seq`, one optional field, and it is the same answer as `sha256` and
  // `LinkDoc` above: a record's fields belong in the file that declares the record.
  // NO DECOMPOSITION: splitting shared interfaces by size would put a record's fields in a different file
  // from the record, which is worse to read and worse to keep correct.
  //
  // It is the ordering primitive `P-32` needed. A file's metadata did not replicate, so it had no place in
  // the seq order — and its absence was also the only lost-update race in the brain collections, since two
  // writers appending to a file's `entityIds` had nothing to order them.
  //
  // 583 -> 546 (`Q-166`): the two job-queue documents moved WHOLE to `types-jobs.ts`, each record with all its
  // fields — the split the note above allows, by question rather than by size.
  //
  // 546 -> 533 (`Q-390`): the duplicate and contradiction scanners' configs and documents moved WHOLE to `types-scanners.ts`
  // (it measured 615 over 546 before the move: `DupeScanStateDoc.cursorPos` and the resolve vocabulary had pushed it over).
  // The ceiling follows the file down to what it now measures.
  //
  // 533 -> 525 (`Q-426`): the conflict documents (a file copy and a file's losing metadata) moved WHOLE to
  // `types-conflicts.ts` (it measured 556 over 533 with the metadata conflict added). The ceiling follows the file down.
  //
  // 525 -> 518 (bundle-237): `EmbeddingConfig` moved WHOLE to `types-embedding.ts` (it measured 527 over 525 with
  // `embedding.maxInputBytes` and `FileMetaDoc.wholeDocument` added). The ceiling follows the file down.
  //
  // 518 -> 506 (bundle-236): `FaceRecognitionConfig` moved WHOLE to `types-face-recognition.ts` (`FileMetaDoc.sourceSha256` would have taken the
  // file past 518). The ceiling follows the file down.
  //
  // 506 -> 490 (Q-730, bundle-322): the file measured 507 over 506 (`fileChangeFeedWindowDays`). The OIDC sign-in types (`OidcClaimRule`,
  // `OidcClaimMapping`, `OidcConfig`) moved WHOLE to `types-oidc.ts`, whose one reader is the sign-in flow; the four fields `FileMetaDoc`
  // gained (Q-797: `_expireAt`, `syncBase`, `suppressEmbeddings`, `authoredKeys`) are in the 490. The ceiling follows the file down.
  //
  // 490 -> 479 (Q-125, bundle-33): the file measured 491 over 490 (`TokenRecord.lastUsedIp`). The views migration types
  // (`UnclaimedViewRecord`, `ViewsMigrationReport`) moved WHOLE to `view-record.ts`, beside `ViewRecord`. The ceiling follows the file down.
  'server/src/config/types.ts': 479,
  'client/src/app/pages/settings/data.component.ts': 644,
  // RAISED 646 -> 647 by ONE line: the Q-6 narrowing swapped `resolveMemberSpaces` for `memberSpacesForRequest`,
  // and this file no longer needed the old import, so it gained an import line and lost none. Not growth in any
  // meaningful sense — but the ratchet cannot tell a net line from a meaningful one, and quietly special-casing
  // "it was only an import" is how a ceiling stops meaning anything.
  // NO DECOMPOSITION: PAID. This raise owed G-4 — 882 lines total, a router with several route bodies inline,
  // the exact shape `spaces.ts` paid down — and the entry below records what paid it.
  //
  // The marker was CHANGED rather than deleted, as G-7's was: an id named this way must still be in the queue,
  // and one that is not is indistinguishable from one nobody ever filed. Whoever edits this next should write
  // the id and the word apart, because the tracker rule matches the pattern anywhere in this file, prose
  // included.
  // 647 -> 455, and UNDER the 650 ceiling. G-4: the upload route — 196 code lines, by far the largest body
  // here — moved to `files-upload.ts`, and the four request-shape helpers it SHARES with the routes that
  // stayed went sideways into `files-request.ts` rather than travelling with it.
  //
  // Lowered rather than deleted, for the reason written above `tokens.component.ts`: an entry here is a
  // ratchet, and removing it would hand the file back the 192 lines the extraction just took.
  // 455 -> 456: the same single `spaceCollection` import as `recall.ts` above, for the same reason.
  // 456 -> 458 (Q-92): one import and one line handing a spill's deprecated `path` to `answerSpillPath` in
  // `api/brain/spills.ts`, where the rest of it lives. Removed with `path` at the next major.
  // 458 -> 422 (bundle-30 I14): the directory delete's cascade — tombstones, tree, jobs, sidecars, metadata — moved
  // to `files/delete-cascade.ts` beside the one-file cascade whose order it shares, and with it eight imports.
  // 422 -> 394 (bundle-44, Q-351): the mkdir route moved to `api/files-mkdir.ts` (registered like the upload route), so
  // the destination guard it gained did not grow this file; a file act's refusals are answered once in send-failure.ts.
  // 394 -> 316 (bundle-44, Q-438): the delete route's own decision — stat, directory or not, `confirm`, the root — became
  // `deletePath` in `files/delete-cascade.ts`, the one function all three delete doors call.
  // 316 -> 206 (bundle-70, Q-341): the merged listing (roll-up, prefix, live stage, enrichment) moved WHOLE to `files/merged-listing.ts`, where the
  // listing's report of a failed metadata read lives (it measured 308 before the move; the report would have taken it past 316).
  // 206 -> 182: the download answer (headers, the active-content guard, the stream) moved to `api/files-download.ts` when a HEAD
  // learned to stop after its headers there, so the stop did not grow this file.
  'server/src/api/files.ts': 182,
  // 645 -> 660: the data-model panel’s mount and its card header. The panel ITSELF is a separate
  // component (er-model-panel) and its geometry a separate module (er-layout) — which is what this
  // ratchet asks for. What landed here is the 13 lines that place it in the grid, plus the two inputs
  // it needs. Raised deliberately: refusing would have meant hiding a panel mount somewhere it does not
  // belong purely to keep a number down.
  // 660 -> 601: the statistics strip and the Instance card were deleted (owner, 2026-08-08) — the ER
  // diagram supersedes the counts, and instance identity belongs to the About page, not a space overview.
  // Ratcheted DOWN to what the file now measures, which is what makes this a ratchet: leaving 660 would
  // have handed the file 59 lines of free headroom it did not earn.
  // 601 -> 634 for the usage reset: the button, its confirmation handler, the two inputs and the inline result.
  // The confirmation lives HERE rather than in the shell because this panel already owns the dialog for reindex
  // and retry-failed, and a third destructive action confirming somewhere else would be a second pattern for one
  // decision. Raised rather than split: the alternative was a component wrapping one button.
  'client/src/app/pages/brain/overview-tab.component.ts': 634,
  // FIRST entry for this file: 659, over the 650 ceiling, for the usage-reset handler (request, in-flight flag,
  // result string, reload) and its bindings.
  //
  // It crossed on a ~25-line addition, which is the honest reading: this file was already at 634 and the ceiling
  // was one small feature away. It is the Brain SHELL — it owns the tab strip, the space list, every panel's
  // inputs and eight tabs' worth of load orchestration — so the split that helps is moving a tab's
  // orchestration out, not shaving a handler. That is its own change with its own tests; recorded here rather
  // than done badly in a PR about a button.
  // 659 -> 660: ONE line, and it is a bug fix. The activity loader set its zeroed "nothing was asked" row and
  // returned before clearing its pending flag, so every space with no traffic — and every space just after the
  // usage reset — showed that card spinning for ever. The added line is the settle.
  //
  // Raised without argument. A ratchet that made a one-line fix negotiable would be a gate encouraging the wrong
  // outcome, which is the opposite of what this list is for.
  // 660 -> 571. The Overview panel's five loaders, their signals and the pending flags moved to
  // `overview-data.service.ts` — 136 lines out of the shell, which is now well under the 650 ceiling.
  //
  // The entry STAYS, lowered rather than deleted, for the reason written above `tokens.component.ts`: an entry
  // here is a ratchet, and removing it would hand this file back the 89 lines of headroom the extraction just
  // took away. G-2's own note said to delete it; the precedent in this file is better and wins.
  // RAISED 571 -> 572: one field, `lastAppliedSpaceParam`, so the query-parameter handler can tell a value it
  // has already acted on from a fresh one. The whole fix is that field plus two lines using it.
  // NO DECOMPOSITION: 572 code lines is 78 UNDER the 650 ceiling — this entry is a ratchet on a file that was
  // decomposed to well below the line (G-2, 660 -> 571), not a god file. Queueing a split for one field would
  // make the ratchet argue against the very extraction it is here to protect.
  'client/src/app/pages/brain/brain.component.ts': 572,
  //
  // RAISED 643 -> 650 for `N-1`: the member row now shows WHY a peer is refused on version grounds.
  // Seven lines, and they are the difference between a diagnosable state and an invisible one — a
  // refused peer has no failure streak (nothing was dialled) and no sync timestamp, which is exactly
  // what a brand-new member looks like, so without this row an operator cannot tell them apart from
  // this page at all.
  //
  // DECOMPOSED: the member row left as `network-member-row.component.ts`,
  // taking the failure badge, the endpoint link and its four style rules with it. The page keeps the
  // network-level state it actually owns.
  //
  // Three things in this template are still really their own components — the network card, the vote
  // list and the invite panel. None of them is owed by a raise, so none is queued; the next raise here
  // has three obvious candidates rather than needing one found.
  //
  // 650 -> 598 with `N-2`, which is the raise PAID BACK rather than merely fitted under. The member row
  // is its own component now, and it was the right thing to take out: every new per-member FACT lands in
  // that markup — the peer-floor badge was the second in a year — so the growth was structural.
  //
  // LOWERED rather than left at 650. A frozen number above the real size is that many lines the file can
  // regrow into with the gate saying nothing, which is how a decomposition gets spent twice.
  //
  // 598 -> 506 with `Q-621`: the sync-history panel (markup, styles, state, load) is its own component,
  // network-sync-history.component.ts. It had grown back to 605 since `N-2`.
  //
  // 506 -> 480 with `Q-701`: the sync schedule box (input, Save, its saving state and its unsaved draft) is its own
  // component, network-sync-schedule.component.ts. Holding the draft in the page had taken it to 510.
  'client/src/app/pages/settings/networks.component.ts': 480,
  // FIRST entry for this file: RAISED 650 -> 662 for the re-key branch in `updateEdgeById` — the If-Match
  // check that `writeFilterFor` cannot make on a path with no `findOneAndUpdate`, the call, the deleteFields
  // replay onto the moved document, and the metric.
  //
  // The re-key ITSELF is not in this number: it went to `edge-rekey.ts` as its own module, both because this
  // file was at the ceiling and because `merge.ts` is the other caller — importing it from here would put the
  // two largest brain modules in a runtime dependency for one function.
  //
  // The cut this entry called for — filed as A-4 — was MADE; see the 688 -> 487 entry below. It is written
  // without the DECOMPOSE marker on purpose: that marker is a promise of work still owed, and the gate reads
  // it as one, so leaving it here would keep demanding a queue row for something finished.
  //
  // What was left at the time was genuinely two files. `edges.ts` held the edge CRUD and, appended to it,
  // the whole recall seed traversal — `SeedTraverseNeighbor`, `frontierEdgeQuery`, `traverseFromSeeds`,
  // `traverseRecallSeeds`, `stampTruncation` and the two hop types. That second half has one consumer
  // (`graph-spill.ts` → recall) and no edge-write path touches it, which is what makes it a clean cut rather
  // than a shuffle. It is queued rather than done here because a PR that re-keys edges and moves 150 lines of
  // traversal in the same diff is two reviews wearing one hat.
  // 662 -> 672, and RAISED for a correctness fix found in review before this shipped. The re-key on the PATCH
  // path is a delete and an insert, and it ran outside any transaction — a failure between them left the
  // caller's relationship in NEITHER id. `merge.ts` already wrapped its re-keys; this path had nothing. The
  // added lines are the session, the `withTransaction` and its `finally`.
  //
  // Raised without argument, for the reason written above `brain.component.ts`: a ratchet that made a
  // correctness fix negotiable would be a gate encouraging the wrong outcome. The decomposition it was
  // waiting on landed two entries below.
  // 672 -> 675: THREE LINES, and they are a bound. Each traversal now passes its own node cap into the shared
  // link scan, which had none — one hub entity returned its whole mention set per class, per member space,
  // per hop, and on the recall path since 3.6. Raised without argument, for the reason written above
  // `brain.component.ts`. The decomposition it was waiting on landed one entry below.
  // RAISED 675 -> 688: the same bound now says when it stopped reading. Thirteen lines across four functions
  // — a per-hop flag in `traverseGraph`, a walk-level one in `traverseFromSeeds`, its merge in
  // `traverseRecallSeeds`, and the destructures at three call sites. The alternative was a module-level
  // mutable that every one of them writes, which is smaller and much worse to read.
  // The decomposition it was waiting on is the very next entry.
  // 688 -> 487, and UNDER the 650 ceiling. A-4 PAID: the recall-augmenting traversal became
  // `recall-seed-traversal.ts` (192 lines) — a different subject from the walk that stayed, which starts at ONE
  // node where this one starts at the records a search matched.
  //
  // `frontierEdgeQuery` and `TraverseNarrowing` went sideways into `frontier-query.ts` because BOTH traversals
  // apply them. That helper exists because the rule was once written twice with the copies disagreeing, so
  // duplicating it during the extraction that separates its two callers would have been the same defect again.
  //
  // Lowered rather than deleted: an entry here is a ratchet.
  // RAISED 487 -> 490: THREE LINES, for the record tier of `suppressEmbeddings` reaching the edge create.
  // One declares the option, and two hoist the suppression answer out of the inline-embed condition so the
  // ENQUEUE below can consult the same one — computing the vector inline and queueing a job anyway stores
  // exactly what the flag forbids, moments later, with nothing to come back and remove it.
  //
  // Raised without argument, for the reason written above `brain.component.ts`: this is the write path
  // honouring a documented field it silently dropped on create, on all four record types, and a ratchet
  // that made THAT negotiable would be a gate encouraging the wrong outcome.
  //
  // NO DECOMPOSITION: already PAID, 688 -> 487 -> 490, and the entry above says how. 490 code lines is not a
  // god file — it is 160 under the ceiling — and the SECOND SUBJECT is what made this file worth splitting
  // rather than its size: the recall-augmenting traversal is gone, and what remains is the edge CRUD, which
  // is one subject. Splitting a module this size again costs a reader more than it saves, which is the same
  // answer `tokens.component.ts` and `spaces.ts` give at 343 and 589.
  //
  // **The four raises above it kept saying A-4 still stood, three of them written BEFORE the payment and one
  // after.** An append-only comment block contradicting itself is how a finished task keeps being owed — and
  // `todo:check` was satisfied the whole time by the id appearing in a tracker's PROSE rather than in a row.
  // Stripping that prose is what surfaced it.
  // RAISED 490 -> 491 by ONE line: `ALL_LINK_LABELS`, the six synthetic link labels as a set.
  // The three named constants beside it are the ENTITY classes and keep their names because `edgeLabels`
  // callers and four test suites already spell them — but they stopped being the whole set when `M-2` gave
  // readers to `chrono.memoryIds`, `file.memoryIds` and `file.chronoIds`, and a caller building a filter
  // from the three would silently exclude half the graph. Derived from `LINK_CLASSES`, so a seventh class
  // joins it on the commit that declares it.
  // NO DECOMPOSITION: one derived export beside the three it completes. Moving it would separate a set from
  // its members.
  // LOWERED 491 -> 376 with bundle-30: the re-key's hand-written session, hold and transaction moved into
  // `brain/held-transaction.ts` (`inHeldTransaction`), the one held transaction; the ceiling follows the file down.
  // LOWERED 376 -> 366 with bundle-30 (Q-107 part 3b): `deleteEdge`'s read, delete, retire, tombstone and emit moved
  // into `brain/edge-removal.ts` (`removeEdges`), the one remover the entity cascade uses too.
  // LOWERED 366 -> 253 with Q-360: `traverseGraph`, its result types (`TraverseNode`, `TraverseResult`) and the link-label
  // constants moved to `brain/traverse-graph.ts` — the walk is not edge CRUD, and the file measured 386 over its own 366
  // before the move. The ceiling follows the file down, to what it now measures.
  // LOWERED 253 -> 227 with Q-652: `listEdges`, the edge-list read, moved to `brain/list-edges.ts` — a read by filter, page and
  // sort shares nothing with the write paths here, and bundle-67 had left the file at 257 over this ceiling.
  'server/src/brain/edges.ts': 227,
  /*
   * A BARREL of API response shapes, and the one entry here that is not a decomposition debt.
   *
   * It crossed the ceiling by two lines when `TypeSchema` gained the two edge-endpoint fields. The gate's own
   * message asks for a split responsibility or a note, and the honest answer is the note: this file declares
   * no behaviour. There is no logic to tangle and no path where "every change lands here because this is where
   * the code already is" produces a defect — which is the failure the ceiling exists to prevent.
   *
   * It is the client's mirror of the API's shapes, and its consumers import one module deliberately: splitting
   * it by domain would mean a component that touches two domains importing from two barrels, and the drift
   * would be between the halves rather than inside one file.
   *
   * **Frozen rather than exempt.** It cannot grow from here without this line being edited, which is the point:
   * if it reaches a size where a split is genuinely better, the argument happens in a diff.
   */
  // RAISED 652 -> 654: TWO LINES, the two response fields B-1 added. The budget reported one figure that
  // claimed to be bytes and counted characters; it reports both units now, so a recall envelope carries
  // `budgetChars` and `charsReturned` beside the two that existed.
  //
  // NO DECOMPOSITION: this is the entry above's own argument — a barrel of response shapes grows with the
  // API it describes, and splitting it would scatter one import into several for no reader's benefit.
  // RAISED 654 -> 655: ONE LINE. The knowledge types are now a TUPLE with the union derived from it, which
  // is two declarations where there was one — a union cannot be iterated, and four consumers in this client
  // were each writing the list out because of that.
  // NO DECOMPOSITION: the file's own note below already argues this case, and it is the one that applies —
  // this is the client's single mirror of the API's shapes, and its consumers import one module on purpose.
  // A second module holding one tuple would be the split this file exists to avoid.
  // RAISED 655 -> 657: TWO LINES, the second record-kind tuple and its derived union. Four sites in this
  // client were writing that list out because a union cannot be iterated and there was nothing to import.
  // NO DECOMPOSITION: this file's own note below is the argument that applies — it is the client's single
  // mirror of the API's shapes, and its consumers import one module deliberately. A second module holding
  // one tuple would be the split this file exists to avoid.
  // RAISED 657 -> 659: TWO LINES, the collection tuple and its derived type. Three types in this file were
  // each writing that list out; they are one word now.
  // NO DECOMPOSITION: the note below is the argument that applies — this is the client's single mirror of
  // the API's shapes and its consumers import one module deliberately. A third file holding one tuple
  // would be the split this one exists to avoid.
  // RAISED 659 -> 660: ONE LINE, `WipeResult.links`. The wipe response gained a key on the server and this
  // is the mirror of it; a mirror that is a field short is the shape that makes a client silently ignore
  // part of a response. There is nowhere else a field of a response type can live.
  //
  // RAISED 660 -> 662 for `N-1`: two fields on `NetworkMember`, `version` and `belowFloor`. This file
  // is the mirror of the server response shapes, so it grows by exactly what the API grew by — there
  // is no version of this change that adds a field to a response and not to its type.
  //
  // NO DECOMPOSITION for these two lines. The file is one interface per response shape and nothing
  // else, which is the shape a mirror should have; splitting it by domain would put the halves of a
  // request/response pair in different files. If it is ever split, the axis is the API section it
  // mirrors, and that is a move rather than a decomposition.
  //
  // RAISED 662 -> 666 for `Q-36`: `superseded` on `Fact`, `Entity`, `Edge` and `ChronoEntry`. The server
  // declares it on all four record documents and returns it on all four, so the mirror grows by exactly
  // what the API grew by — a mirror that carries the field on three of four is the shape that makes one
  // list silently stop badging. There is nowhere beside this file a field of a response type can live.
  //
  // NO DECOMPOSITION: same reason as the raise above it, and the same axis if it is ever split.
  'client/src/app/core/api.types.ts': 666,
};

/** Every tracked source file with its code-line count. */
export function measuredFiles() {
  return sourceFiles().map(f => ({ file: f.replaceAll('\\', '/'), code: codeLines(readFileSync(join(ROOT, f), 'utf8')) }));
}

/** The files over their limit: `{ file, code, limit }`, largest overshoot first. */
export function oversizeFiles(measured = measuredFiles()) {
  return measured
    .map(s => ({ ...s, limit: s.file in FROZEN ? FROZEN[s.file] : CEILING }))
    .filter(s => s.code > s.limit)
    .sort((a, b) => (b.code - b.limit) - (a.code - a.limit));
}

// As a script: one JSON object per oversize file, which is what the ticket check reads.
if (isEntryPoint(import.meta.url)) {
  for (const o of oversizeFiles()) console.log(JSON.stringify(o));
}
