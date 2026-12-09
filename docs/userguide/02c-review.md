# Brain — Review tab

> Part of the [Ythril User Guide](../userguide.md).

## Brain — Review tab

> **A passage the embedder refuses as too large is not retried.** An embedder that answers *payload too large* fails the job at once instead of
> after five attempts, and a file passage stored before a size limit existed, larger than the embedder accepts, is listed as failed with the way to fix it:
> convert its file again (the file's **Retry** where it shows one, or the `retry_embed_file` tool); the document's text is then split into parts the embedder takes.
>
> **An embedder that cannot be reached is waited out.** A job whose embedding call could not reach the embedder (the connection was refused or reset, there was no route, the name did not resolve, or no answer came in time) keeps its five attempts: it stays queued and tries again after a growing pause, from five seconds up to half an hour, and the embedding worker itself takes no new job for a pause that grows from five seconds to a minute until the embedder answers once. A job is not marked failed because the embedder could not be reached, nor because it answered that it is busy or unavailable. **Files wait too**: a file whose analysis was cut short by, or met throughout, an embedder that is unavailable reads *processing* and is analysed again without using up its attempts (unless that keeps happening to the same run many times over), and while the embedder is down no file is started at all. A file that has not been tried yet starts within a minute of the embedder coming back; a file that was already sent back to wait also waits out its own pause first, up to five minutes. **A wrong hostname reads as an outage**: the job waits too, so a queue that does not drain while the Server Log keeps saying *Embedding endpoint unreachable* is the sign to check the address in the embedding settings.
>
> **A failed embedding job is retried once per upgrade, automatically.** What still ends a job failed is a failure of the record or of the settings, not of the connection: an answer that refuses the request (a bad model name or key), an address the server will not call, a header value or a certificate the runtime rejects. Such a job is retried five times with a growing pause (the last wait is up to half an hour) and then marked failed and left alone, which is right for one bad record, until somebody presses **Retry all failed**; starting a **new version** re-queues everything
> that failed under the old one, once, and says how many in the log. Restarting the same version re-queues
> nothing — a record that genuinely cannot be embedded must not be retried on every boot for ever. **One space
> that does not answer does not hold back the others**: the others are re-queued, the log line then says *in N of M
> spaces*, and the embedding worker's stall check, which runs **once a minute**, asks the missing spaces again until
> each has had its one retry. A space that failed for another reason is named in the Server Log as
> `Embed revive failed for space '…'`.
> **Reindex tells you it STARTED, not what it found.** The button schedules the work and returns at once —
> a whole-space re-embed is far too long to hold a request open — so there is no count to report yet, and
> the notification says the job is running in the background. The **Indexing** panel then shows
> *Reindexing: N left to rebuild, F failed* while it runs, both Reindex buttons stay disabled, and the line goes
> when every record has been rebuilt. Every record is rebuilt, passages of documents and captions of media
> included, so a large space takes a while; the work waits behind anything you write meanwhile, so the rest of
> the app stays responsive. A reindex left running when the server restarts continues where it stopped. If a space could not be read while
> the server was starting, its run is picked up by a watcher that looks every **5 seconds**; a run whose server
> stopped while sweeping is taken over after **a minute**, and only one sweeper ever works on a run. The Server
> Log names a space the watcher could not read (`Reindex resume failed for space '…' … — retried next tick`), and the
> gauge `ythril_reindex_in_progress` keeps its last value meanwhile instead of showing too low a count. Records
> whose rebuild fails are counted as *failed* and listed with the space's embedding jobs; if the embedding
> service is unreachable, the reindex waits for it, and a record whose text is unchanged keeps its vector meanwhile. A record whose rebuild fails for another reason (a wrong
> key, a wrong model name) keeps its stored vector while the text is unchanged: for good when it was made under the embedding settings in force (the same model, vector width and prefix scheme), so a wrong key does not empty a space's search by meaning; otherwise only while its job is still tried again.
> A vector stored before this release records no settings and is kept only until the job gives up; new weights published under the same model name are not told apart. A record the embedder refuses as too
> large, or whose text changed meanwhile, loses it at once, because a vector kept beside other text, or for a model the space no longer uses, would be searched.
>
> **A personal view has no Reindex button at all.** It holds no records of its own — the spaces it reads do — so it has
> no index to rebuild. Open one of those spaces to reindex it.

The **Review** tab inside a space's Brain is that space's record-QA queue, split into sub-tabs:
**Duplicates**, **Contradictions**, **Suggestions**, **Forks** and **Unconverted**. (Contradictions needs an NLI model configured
under **Settings → Media Processing**; until the scanner has run, the tab explains what it needs.) Two copies of one *file* are not a Review sub-tab: they are settled on the **Conflicts** page in the sidebar ([Conflict resolution](03-files-and-schemas.md#conflict-resolution)), where one choice applies to every conflict you tick. The API's bulk resolve has the same shape: `ids` names the conflicts and `action` the one choice for all of them. Choosing **Move to space…** on a conflict opens a second list of every other space, and the space you pick there is sent as `targetSpaceId`; the page will not move anything until one is chosen. The page never sends a `rename`, which is the API's way to place the incoming copy of **Keep both** under a name of your own; it also names the moved copy when the copy is saved to another space.

**Forks** lists the records (facts, entities, chrono entries and edges, chosen with the kind switch) that two instances wrote
*differently* while both held the same version of them. Ythril does not pick one silently: it keeps both, the second as a **fork**
beside the first, and this tab is where you choose. Each card shows the fork beside the record it forks with the differing words marked
in place (words only in the fork, words only in the other version; each mark also says so in words, so colour is never the only signal),
every other differing field on its own line, who wrote each version and when, and how many edges and links point at the fork. An edge shows the names of its two ends, as the Edges list does (an end that is gone shows its id). A card that another instance already resolved says which one by the name this instance knows it under (the same name the author line uses), and by the first eight characters of its id only when it knows none.
**Show both versions in full** opens both texts whole. **Keep this version** writes the fork's whole content onto the record (a space whose schema is strict refuses a version that breaks it, names the
property, and writes nothing); **Keep the
other version** leaves the record as it is. Both ask for a confirmation that names what is deleted, and both do the same three things:
the record is saved as a new edit of its own, newer than both versions, so any peer holding either one takes it; this instance's copy of
the fork is deleted; and every edge and link that pointed at the fork points at the record instead. A record may hold only so many forks;
the card says when it is at that number, because the next differing copy of it would be dropped until one is resolved (the Server Log
names the dropped record). A fork whose original has been deleted is listed too, marked as such: keep it to make it the record, or let
the deletion stand.

**Resolved elsewhere.** A resolve removes this instance's copy only. Another instance whose deletion rules do not accept that removal
keeps its copy and lists it here as "resolved on" that instance, with the side that instance kept, until its own user decides; keeping the
other side there overrides the first choice on every instance. The audit entry of each resolve keeps both versions for as long as audit
entries are kept. The same two actions are the API's `GET`/`POST …/forks` routes and the `list_forks` and `resolve_fork` tools.

**Unconverted** lists the records a conversion could not convert (see [Converting records](04-settings.md#converting-records)). Converting updates records to follow a changed schema; a record it cannot update is left exactly as it was and listed here, on this instance only (the list is never synced). Each card shows the record's type, a badge for the reason, when it was found, the record's summary in bold and its short id, with a sentence on why and one on what to do. Each property that does not fit is a chip with its name and what is wrong, in your language (*age: must be a number, not text*); past six, one chip counts the rest, and pointing at a chip shows the server's exact sentence, as on every list of what is wrong with a record (a refused or warned save, the schema check). The switch *Why the records could not be converted* sorts the list by reason and counts the open records of each: **Does not fit** (*Does not fit the new schema*: after the change the record would break the schema, so give it the properties the card names and use Convert again, or dismiss it if it is fine as it is), **Already exists** (*The relationship already exists*: renaming the label would give an edge the same start, end and label as one that is already there, so delete one of the two edges and use Convert again) and **Steps refused** (*The steps were refused here*: this instance refused the steps the record needed, so correct them on the type and use Convert again). The **Record type** select narrows the list to one type, and the second select shows **Open**, **Dismissed** or **All** records; with a filter that matches nothing the page says so and tells you to choose All, and while a conversion is still running it says how far it is and that the list grows as it goes. The Review tab and the **Unconverted** sub-tab both carry the number of open records.

**Open the record** opens the record to fix it by hand. **Dismiss** stops listing one record: it moves to **Dismissed**, and it is not converted and not changed; a run that meets the same version of the record again, toward the same schema, does not list it again, while a new version of the record or another schema can. **Dismiss all N shown** dismisses every open record the filters show, after a confirmation that names the number (*Dismiss N records?*) and says they stay under Dismissed; if the list changed meanwhile it says so and asks again with the new number, and above a fixed number of records it asks you to narrow the list by type or reason first. Dismissing needs the write right on the space's records, and **Convert again**, which tries every open record of the chosen type again with the current schema and no extra steps, needs a record type chosen first and the admin right of the space.

**Suggestions** is the space's completeness report, worked as a queue. A space is "set up" long before
it is *usable* — schemas declare types nothing instantiates and properties nothing fills, entities pile
up with no edges between them, files land that recall cannot see. None of that produces an error. Overview shows the score and its three heaviest deductions; this is
where you fix them.

Each failing check is a card: what it found ("6 of 12 entities have no edges"), **why it costs points**,
a sample of the offenders, how much of that check's weight the space kept, and a button that jumps
straight to the tab holding those records. Entity samples are shown by **name**, not by id. The sample
is capped at five, and a card whose finding is bigger than its sample says so rather than letting five
entries read as the whole story.

Checks that already pass are listed too, collapsed under a count — on a healthy space they are the whole
answer, and a blank page would read as *we checked nothing* rather than *nothing is wrong*. Three states
are kept firmly apart: **nothing to suggest** (every applicable check passes), **nothing to measure**
(the space declares no schemas and holds no records, so there is nothing to check it against), and a
**report that failed to load** — which never renders as a clean space.

A check that cannot be asked is simply absent. A space that declares no schemas has opted out of schema governance on purpose; it is not scored down for that. The record-type dropdown does not apply here either — suggestions are findings about the schema and the space, not about individual records.

**Contradictions** lists records in this space that *disagree*. Each card says **why**: a **Field conflict**
names the property and shows both values (deterministic — the two records simply set the same single-valued
property differently), while a **Model verdict** shows an entailment model's judgement and its confidence.
That distinction is the point — "these disagree on `port`" is a fact, "a model thinks these disagree" is an
opinion. Contradictions are never merged: both records are real and which one is wrong is your call, so you
either **dismiss** it (sticky, like a duplicate dismissal), mark it **resolved by edit** after correcting a
record, **link** the two as a contradiction, or pick a winner with **Keep A** / **Keep B**. A resolved pair has no
**Dismiss**: the decision stands, with its link and mark, and a dismiss that races a resolve is refused with a message
saying the pair was already resolved. Resolving, and dismissing or reopening a pair whose resolve stopped half-way (which undoes the link and mark it drew), need the write right on the space's records as well as on its review queue; without it the pair is reported as not found and nothing changes.

**Keep A / Keep B** is usually what you actually mean: *this one is right, that one is stale*. It records who decided, marks the losing record itself as superseded, and draws the `supersedes` link from the winner to it. **Nothing is deleted.** The superseded record stays exactly where it was and still turns up in search, now labelled, because it was true once and that history is often the reason you were looking.

**Your decision is kept even when the link cannot be drawn.** If the space's schema refuses the `supersedes`
link — it is declared functional and the record you kept already supersedes another, or its endpoint rule does
not allow these records — the losing record is still marked and the card closes. One message lists everything
that did not happen as asked: the refused link (naming the rule), or a record of the pair that was deleted in
the meantime. The resolved card keeps the same lines; open one to read the server's exact reason.

If someone else resolved the same pair a different way first — or you clicked **Keep B** on a card a moment ago resolved as **Keep A** — the second choice is refused and nothing changes: reload to see the decision that stands. Clicking the same choice again is harmless.

A card that says it is **being resolved** has a decision in progress — or one that stopped part-way. Choose the
same side again to finish it, or **Dismiss** to release it; after ten minutes any other decision can be taken
too. Releasing or overriding a stopped decision undoes exactly the link it drew and the mark it set — nothing
else, so a mark you set by hand or a link you drew yourself stays, and so does a mark another resolved pair
has come to rely on since — and the message after it says what was undone and what was kept.

Before deciding, use **Show both in full** on the card: the two lines you see are summaries, which is enough to triage a pair and rarely enough to judge one.

The view carries the same controls as Duplicates: a **search box** (which matches the disagreeing field
values as well as the record summaries, so "the one about `port`" finds it), a **status filter**, and a
**Scan now** button. The status filter matters more here than on Duplicates, because there are three piles
rather than two — **open**, **dismissed** and **resolved** — and dismissing or resolving a pair moves it out
of the default view. Switch the filter to find it again. If a scan finishes while the entailment model is
unreachable, it says so: nothing was judged, which is not the same answer as nothing disagreeing. If the space's search index was not ready for some records, it says that too, in its own message: the scan stopped early and only part of the records were compared, so "nothing found" is not "nothing disagrees", and the next scan resumes where this one stopped once the index is ready (the **Server Log** names the hold, and warns once it has lasted 20 hours). If the space could not be scanned at all
it says that too, and the reason is in the **Server Log** (`Contradiction scan failed for space '<id>': … — retried next scan`).

An empty list tells you *which* empty it is. With no entailment model configured it says so and names what
still ran — the deterministic field check runs regardless, so contradiction detection is never simply off.

Facts, entities and **chrono entries** are reviewed. For a chrono pair, a field conflict includes its
**status** — the same event logged twice, once as *completed* and once as *cancelled*, is exactly the kind of
disagreement worth your attention. The **dates** are deliberately left out: two hand-logged occurrences of a
repeating event ("Team sync", every Monday) would otherwise be reported as contradicting each other every
single week, which is the fastest way to make a review queue not worth reading.

**Filtering by record type:** a **Record type** dropdown under the sub-tabs narrows *both* views to one kind
of record — handy once a space's queue mixes facts, entities and chrono entries. It lists only the types
actually present, and disappears when everything is the same type. If a filter empties the list, the page
says *no findings of this type* rather than pretending the queue is clear.

Both lists return at most **500 findings per space**. When that cap is reached the filter says so, because a
filter applied to a capped list can only mean "among the first 500" — clear the filter or resolve some
findings to see the rest.

**Duplicates** surfaces near-duplicate records found by the background semantic-duplicate scanner, **for that space**. A duplicate pair only ever means something *inside* one space, so it lives beside that space's data. (The `/settings/duplicates` link redirects to the Brain.)

A summary row at the top shows how many pairs are **open**, the **average match confidence**, and how many are **shown**, alongside a **search box**, a status filter (**open / dismissed / all**) and a **Scan now** button. **Scan now** scans this space; if the space could not be scanned it says so in an error message instead of finishing quietly, and the reason is in the **Server Log** (`Dupe scan failed for space '<id>': … — retried next scan`). If the space's search index was not ready for some records, the scan says so in its own message instead of reporting "0 pairs": only part of the records were compared, and the next scan resumes where this one stopped once the index is ready. A script that scans every space through the API still scans all it can and is told which ones failed — see [a scan that could not scan a space](../integration-guide/14-duplicates-and-webhooks.md#a-scan-that-could-not-scan-a-space). The search box narrows the list by record summary, type, or space — handy once a **dismissed** pile has grown. Each duplicate pair is a **comparison card**: the space and record type, a **confidence meter** (the similarity as a coloured percentage), when it was detected, and record **A** shown side-by-side with record **B**. For an entity pair you can **Merge** the two records (the older one is kept); any open pair can be **Dismiss**ed — dismissing asks for confirmation first, since it removes the pair from the open list.

**Dismissed pairs stay dismissed** — a routine re-embed, a peer re-sync, or an index rebuild does not drag them back onto the list. A dismissed pair **only resurfaces on its own when its content materially changes** (a real edit to one of the records); a re-write that leaves the content the same keeps it dismissed. To bring one back for review sooner, switch the filter to **dismissed** (or **all**) and use **Re-rate** on the card.

The scanner sweeps **facts, entities and chrono entries** by default — logging the same event twice is one of the commonest ways a knowledge base goes redundant.

**Per-space rules:** how the scanner reacts is configured per space on the **Settings → Spaces → (space) → Duplicates** tab. Each rule pairs a **minimum-confidence slider** with an action — `flag` a pair for review, `automerge` it (asks for confirmation, since it's destructive and unattended), or `notify` a webhook. An automerge the space would refuse — a result its **strict** rules break, or a record with more relationships to move than one merge takes (see *A merge happens whole or not at all* above) — is left open for you to review, with one line in the **Server Log** naming the pair and why; it is not retried until one of the two records changes. With no rules, pairs are simply flagged for review. You also choose which record survives a merge (older or newer). The scanner is opt-in and off by default.
