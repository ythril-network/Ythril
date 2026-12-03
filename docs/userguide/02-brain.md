# Brain and Graph

> Part of the [Ythril User Guide](../userguide.md).

## Brain and Graph

## Brain

The Brain is where all your knowledge lives. It has nine tabs: **Overview**, **Query**, **Graph**, **Review**, **Entities**, **Edges**, **Facts**, **Chrono** and **Files**. **Review** has its own section further down this page.

**Overview** is the **default landing tab** — opening a space lands here first. It is a per-space dashboard assembled from what the Brain already knows: a **Storage** panel (storage used against the space's quota — and when the instance could not read part of that space's file directory the figure is prefixed **≥** with a **partly unreadable** warning beside it, because a number that is silently short reads as a quota nowhere near its limit), an **Indexing** panel (the vector index's state, plus a **Reindex** button — behind a confirmation — when embeddings have gone stale), an **Embedding queue** panel (pending / processing / failed background-embedding job counts, with the file + reason for any failures, and a **Retry all failed** button — behind a confirmation — that re-queues every failed job in the space at once), a **Networks** panel (the networks this space syncs with and its aggregate sync status, or a note when it belongs to none; when a network offers another RDF base for the space, one line says so, with **Open RDF names**), an **RDF export** panel (the space's records as one RDF file in the format you choose, with the size so far, **Stop export**, and what the finished file left out; a space with RDF names off says so and offers **Open RDF names** — see [Where RDF lives in the screens](03-files-and-schemas.md#where-rdf-lives-in-the-screens)), a **Governance** panel (open votes in this space's networks — what each is, when it opened, its deadline, the tally and what the change is, shown in full and wrapping; a vote past its deadline is not listed. With none open the panel stays as one line pointing to **Recent decisions** on the network card in [Settings → Networks](04d-networks.md#voting), where how each vote ended is kept), a **Data model** panel (the space’s entity types drawn as a diagram, with each type’s declared properties, how many records it actually holds, and the relationships between types — inferred from the schema AND from the records, so a type that has records but was never declared shows up rather than being silently left out; a record count is a link that opens that type in the Entities tab, and a token that holds the schema right on the space gets a pencil on each type that opens the space's settings on the Schema tab with that type selected (a type that has records but was never declared is declared first), where you can rename it or its properties and convert the records. **Facts, chrono entries and files appear as boxes too** — one per kind, carrying that kind’s total, joined to each entity type they link to with the per-type count on the join. They are drawn dashed and unfilled because they have no schema of their own, and a kind with no links anywhere gets no box rather than an empty one; their counts open the matching tab; **the boxes are drawn at one of three heights and a row of them shares a top and bottom edge**, and **the types that participate in no relationship are laid out along the bottom across the full width of the card**, so a diagram of twenty types keeps straight horizontal lines; the counts are current as of the last change to the space, and reopening the panel on a large space is as quick as on a small one; an edge whose far record is gone is counted under the diagram, one warning per kind of record — entity, fact, chrono entry or file — while an edge to a fact, chrono entry or file that exists is not), a **Usage** panel (how often this space was called over the last seven days, how many of those calls were recall, and what share of them actually answered — demand without the answer rate is not usefulness; admins get a **Reset usage** button there, which deletes the recorded history for this space behind a confirmation and is irreversible), and — **for admins only** — a **Token access** panel (which API tokens can reach this space and at what level: admin, read/write, or read-only, with network-peer and all-spaces tokens flagged and any expiry shown).

At the top of the page a row of **space chips** lets you switch space; each chip shows the space's total record count. The tab buttons themselves carry small count badges for the collection they open.

At the **far right of the tab strip**, past Files, a **cog** opens the settings for the space you are already
looking at — the same editor as **Settings → Spaces**, with its Settings, Schema, Duplicates and Danger Zone
tabs. It is not a tenth tab: it opens a dialog over the page, so nothing you were reading is lost, and closing
it returns you to the tab you were on. The cog is greyed out until a space is selected.

The admin list at **Settings → Spaces** is the place to create, reorder and compare
spaces; the cog is the shortcut for the one you are working in.

The same state is on both APIs as `needsReindex` on a space's meta, with a running reindex's progress beside it
as `reindexRun`, so an agent can check both without watching the screen.

If the stored embeddings were made by a different model than the one configured (for example after the embedding model changes), a banner appears reading *"Embeddings are stale — the embedding model has changed and this space needs reindexing."* Semantic search in that space is switched off until the reindex has finished, because ranking new questions against another model's vectors gives plausible answers in the wrong order. Click **Reindex now** to rebuild them.

> **Reindex and rebuild are different repairs.** *Reindex* re-embeds your content against the current model. It does **not** help when the search index itself is missing or broken — the symptom there is search finding nothing older than the last few minutes, and the answer saying so: an integration sees `index_not_ready` (missing or still building) or `index_unavailable` (refusing) in the answer's `degraded` list, and the server log names a refusing index. A missing index that never comes back, or a refusing one, needs **Rebuild search indexes** on the space's **Danger Zone** tab (see below); one that is still building only needs time.
>
> **A late search service heals by itself.** If the search service starts after Ythril, the space's Overview shows the index as *Waiting for search service* and semantic search fails with a retryable error in the meantime (try again shortly). Once the service answers, results can still miss older records until the indexes are built. You do not need to reindex or rebuild: Ythril keeps asking, builds the missing indexes when the service answers, and the state changes without a reload. The Graph tab names the same wait when it is slow to load. Only if the state never clears, use **Rebuild search indexes** on the space's **Danger Zone** tab.

### Personal views

A **personal view** reads several spaces together, as you. It is how you ask one question of many spaces — a recall, a filter, a graph, a file list — without merging any data and without asking each space in turn. In the web app it is a *personal view*; in German a *persönliche Sicht*, in Polish a *widok osobisty*.

#### What you can rely on

- **It is yours alone.** Only the token that made it sees it. Another token that asks for your view's id is told there is no such space, exactly as for an id that never existed.
- **It reads what you can read, at the moment you ask.** Each time you use it, every space it lists is read with your own rights. A space you can no longer read is left out of the answer, and the answer says so. Nothing is copied into the view and nothing is stored in it.
- **It says what it read.** The page shows a **Reads from:** line naming the spaces that answered and, in words, any that were left out. Over the API and the MCP tools every answer carries the names it read as `viewMembers`.
- **It never writes.** A personal view has no records of its own. To add or change something, open the space that holds it, or write to that space by its own id.
- **It ends with its owner.** Revoking a token deletes that token's views at once. A connector sign-in that expires keeps its views for 30 days. Deleting a view deletes the view only; no space and no record is touched.
- **Limits.** Up to 50 views per token and up to 1 000 spaces in one view. A view cannot list another view.

**Making one.** On the **Brain** page, just below the space chips, the **My personal views** list has **New personal view**. Give it a name — lower-case letters, digits and hyphens, up to 40 characters, unique among your own views — and choose either **Only the spaces I choose** (a list of the spaces you can read, with a checkbox each) or **Every space I can read, including ones added later**. The view is opened as `@name`. Each view in the list carries the words *personal view* beside its name, so you can tell it from a space, and has a pencil to rename it and a bin to delete it; deleting asks for confirmation and says it removes the view only.

**Using one.** Click it, or open the Brain, Graph or Files page with `?space=@name` in the address. You get the read side of those pages: **Overview** (which says what a view is and which panels need a single space), **Query**, **Graph**, the **Entities**, **Edges**, **Facts** and **Chrono** tabs, and **Files**. Everything that would change data is absent, and so is the **Review** tab. The space-settings cog is greyed out, and the panels that describe one space — index status, completeness, schema, schema layers, activity and token access — say *Not available for a personal view*; open one of the spaces it reads to see them. A link to a view that is not yours, or that has been deleted, shows the space you were on instead and says so.

**Over the API.** The same views are made with `POST /api/views` (`{ "name": "research", "members": ["notes", "papers"] }`, or `["*"]` as members for every space you can read) and the MCP tool `view_create`, and read by passing `"@research"` as the `space` of any read. A view can also be defined by a SPARQL CONSTRUCT query (`sparql` on `POST /api/views` and `view_create`; the web app does not set one): the RDF export, the SPARQL endpoint and the view's Linked Data address read such a view as the statements its query makes, and the web app's tabs and every other door say, in your language, that they cannot read it. See the Integration Guide for the full list of calls and [Personal views](../integration-guide/06d-personal-views.md#a-view-defined-by-a-sparql-construct).

**Copying a view to another token** is done from **Settings → Tokens** (see [Settings](04b-tokens.md#copying-your-personal-views-to-another-token)). **After the 6.0 upgrade**, spaces that used to read others on everyone's behalf became personal views of the instance administrators; see [Settings](04-settings.md#after-the-60-upgrade-what-became-of-the-read-across-spaces).

### Facts

Facts are the core knowledge unit — plain-language statements you want to remember.

**Creating a fact:** Click **+ Add fact**. Fill in:

| Field | Notes |
|-------|-------|
| **Fact** | The statement to store. Required. |
| **Description** | Optional context or rationale. Same size as Fact. |
| **Tags** | Comma-separated keywords for filtering. At most 100 per record — the same on every door, and what a peer accepts when the space syncs. |
| **Entities** | Type in the inline entity search to find one (name or semantic) and click a result to link it — add several in a row. Linked items appear as chips above the search; click a chip's × to unlink. |
| **Properties** | Click to open the JSON editor. Enter any key-value pairs you want to attach. |

Click **Save**. The fact is indexed immediately and available for search.

The dialog has no expiry field. A fact's own expiry is set through the API on the write (`ttlDays`); without one,
the type's and the space's retention windows apply (see [Space settings](04-settings.md#space-settings)).

**Searching:** The top search bar is **Semantic** (meaning-based) — type and it returns a ranked, non-paginated set. Plain-text (substring) search is in the column headers: use the **freetext box under the Fact column** (see Filtering). Clearing the top bar restores the normal paginated list.

**Filtering:** Each column that can be filtered has its control docked directly under the column header — a **freetext box** under the main text column (Name / Relation / Fact) that matches a substring of the row's text, a type/kind dropdown under the **Type**/**Kind** column, and a tag box under the **Tags** column. Clicking a tag or entity badge on a row still fills the matching filter (the active entity filter shows as a chip above the table, with **×** to clear). Filtering happens on the server across the whole list, and clears back to everything when you empty the control.

**Sorting:** Click a column header with a caret (▾) to sort the list by that column — click again to flip the direction, and a third time to return to the default order, which is **landing order**: the record that most recently arrived on this instance is at the top, whether you wrote it here or a peer delivered it (a record a peer delivered an hour ago is not buried under newer edits elsewhere). The caret fills in and points up or down to show the active sort. Sorting happens on the server, so it orders the **whole** list across every page, not just the rows currently on screen. Sortable columns vary by tab: **Entities** — Name, Type, Created · **Edges** — From, Relation, To, Weight, Created · **Facts** — Created · **Chrono** — Title, Kind, Status, Starts, Ends, Created. **Type definition (every tab).** A record keeps the definition its type had when it was last saved. The detail drawer shows it in a **Type definition** row after Seq: *Current*; *Older (from …)* with **Compare**, which opens the type's history with that definition chosen; *No version* (the record was last saved before this instance kept versions, or by a write the schema did not check); or *Cannot tell* (the record carries a version this instance does not have, or that a newer release wrote). The **?** beside it explains the four. Without the right to read the space's schema the row is not shown. A type's history on the Schema tab opens a tab here filtered to the type and a definition: the chips above the table read *Type: …* and *Type definition: not current* (or the definition's dates), with a link *History of …* back to the history, and while a definition filter is set the table has a **Type definition** column with the same words per row. The pager is the tab's own (Prev, the range, Next). An instance too old to filter by definition says *This instance cannot filter by definition yet.*

**Editing:** Click the **⊙ view-details** button on any row to open the full editable drawer — the same drawer
the entity and edge tabs use. Every field you can set when creating a fact can be changed there, including
tags, linked entities and properties.

**Deleting:** Each row has a **✕** button. A small inline confirmation appears — click **Yes** to confirm, **No** to cancel.

**Conflict copies:** when two connected brains change the same record (a fact, an entity, a chrono entry or an edge) differently
before they sync, both versions are kept: one stays the record and the other becomes a **fork**, a conflict copy that names the record it
diverged from (`forkOf`). Which one stays the record is not decided by which brain synced first: the version with the lower content hash is
the record on every brain, so two brains end with the same record and the same fork. On a brain whose own version has the lower hash that is
the one it already had; on the other, the version it held becomes the fork and the incoming one becomes the record, and you may see the text of
a record change after a sync. Nothing is lost either way: the other text is in the fork. Forks are listed, embedded and found by search like any record, and settled in **Review > Forks**. A fork cannot be edited,
only kept there or deleted; deleting or expiring the original deletes its forks with it. In the Entities, Edges, Facts and Chrono lists a fork
carries a **Fork in Review** marker that opens Review > Forks on that kind. To list them here: the **Query** tab, Filter
mode, filter `{"forkOf": "<the original's id>"}`, or `{"forkOf": null}` to leave every fork out.

**Wiping everything:** There is no "Wipe all" button on the Brain toolbar. To clear a space's data, go to **Settings → Spaces → (space) → Danger Zone** and use **Wipe all data**. You will be asked to type the space ID to confirm.

---

### Entities

Entities are named concepts — people, services, projects, tools, anything you want to connect knowledge around.

Each entity has a **name**, a **type** (e.g. `person`, `service`), optional **tags**, an optional
**description**, and optional **properties** (key-value pairs like `{ "version": "3.0", "active": true }`).

> **The type is required.** It is what tells Ythril which set of properties this kind of thing has, so an
> entity without one is an entity none of the space's rules can check. If the space has declared its entity types you pick
> from them; if it has not, type whatever the thing is.

**A property value has to be plain — a word, a number, or true/false.** You cannot nest one property inside
another, and that is on purpose: something with parts inside it is a set of connected things, and those work
better as their own entities joined with edges. A plan with three phases stored as one nested value has to be
rewritten whole to change one phase, and nothing on the Graph tab can see the phases at all. Three entities
with an edge each can be edited one at a time, and they show up.

**Creating an entity:** Click **+ Add entity**, fill in the fields, and click **Save**.

When a **type** is selected and the space has a schema defined for that type, the properties section is automatically pre-populated with all property fields from that type's schema:

- **Required properties** — shown with a `*` badge; must be filled in before the record can be saved (strict mode) or will generate a warning (warn mode).
- **Optional properties** — shown with a remove (×) button; any field left blank when you click Save is silently omitted from the stored record.
- Switching the type dropdown **immediately rebuilds** the properties form for the newly selected type: what the old type only pre-filled, and you did not touch, is dropped; the new type's fields are added; **everything you typed or the record already stored stays**, even when the new type does not declare it.
- **A property the type does not declare is marked *not declared*.** A type that declares properties is a closed list, so a property you type under another name (or that a record carries from before) shows the marker, with a remove button, rather than disappearing silently — and a stored one is never removed for you. In a **strict** space, *adding* such a property is refused; in a **warn** space it is saved and named in a notice. **A property in several languages has one line per language:** when the type marks a property as *text in several languages* (see [What a value carries](03-files-and-schemas.md#what-a-value-carries)), the editor shows its plain text first (*no language*), then each language on its own compact line: a short tag field (`de`, `fr`, `sr-Latn`), the text, and a remove button that appears when you point at the line or move into it with the keyboard (always shown on a touch screen). **+ language** adds a line and puts you in its tag field; a tag is shown in its standard spelling once you leave the field (`zh-hant` becomes `zh-Hant`). A text stored right to left carries a small **rtl** mark, and its field reads right to left; pressing the mark removes the direction and keeps the language. A tag that is no language (`english`) is kept as you typed it and marked with the sentence the server would answer, so nothing you type is lost. A line whose tag you empty, or whose tag names a language another line already holds (`de` and `DE` are one language, and so are `ar` and `ar--rtl`), keeps the text the record stored whatever you type in it, is marked with a sentence and is not saved under the new tag; a tag you retype keeps its stored direction unless you type one. Removing a line removes that language from the record when you save. **A quantity has its unit beside it:** a property marked as *a quantity with a unit* shows its number and a unit field, which holds the type's usual unit unless the record says otherwise. A value in another unit says what it **compares as** in the usual unit (*300 g compares as 0.3 kg*); a unit that is no unit, or of another kind (`m` for a weight), is marked with the server's sentence before you save. A unit is saved only beside a number, and only when it differs from the usual unit or the record already held one. If the language and unit checks cannot be loaded (a lost connection), the editor says so under the properties and Save checks them instead.
- **A refusal is shown where you are looking.** The editor lists what does not match the schema under the form (*This change does not match the schema*), and marks the refused property; each row says whether *this change* caused it or it was *already the case before this change* — only the first kind stops a save. A rule that is broken reads as the rule's own message. **A save that goes through in a warn space keeps a notice** (*Saved, with warnings: this record does not match the schema*), and *Some warnings were left out of this answer* when there were more than fit.
- **Changing the type of a record in a strict space can leave properties the new type does not declare.** The save is then refused, and the app asks instead of failing: **Remove properties the new type does not declare?** lists each property and its value (at most 20, then *and N more*) and says **This cannot be undone**; **Remove N properties** saves the change with those properties taken off, and cancelling puts the old type back. Nothing is removed in a warn or off space.

**Searching:** The top search bar is a **semantic entity finder** — type to see meaning-ranked matches in a dropdown, then click one to narrow the list to it (it fills the Name column filter). For an **exact / partial name** lookup (e.g. a specific ID like `ADR002`), use the **freetext box under the Name column** — semantic recall is poor at exact IDs, so the column filter is the reliable path. Column filters and sorting work as on Facts.

**Editing:** Click the ⊙ view-details button on any row to open the full editable drawer.

**Merging two entities can leave a link that no longer fits its rule, and you will be told which.** When two
records turn out to be the same thing, merging moves every link off the record being absorbed and onto the one
you keep. If a link's label says what kind of thing may sit at each end — *"reports to runs from a person to a
person"* — and the record you keep is a different kind, that link now breaks its own rule. The merge still goes
ahead and lists the links it affected.

That is deliberate. Merging is often exactly how you fix a record that was the wrong kind in the first place,
so a rule added later must never leave you stuck with two copies of something. Fix the listed links
afterwards, or widen the rule on the space's Schema tab.

**A merge happens whole or not at all — and a very large one is refused before it starts.** Everything that
pointed at the absorbed record moves in one step; a relationship to a *different* record that merely has the same
id (a fact or an event can) is left where it is. If that record has more than **2500** links, relationships and
face labels between them, the merge is refused with *merge_too_large*, and nothing changes: a step that size
would pause syncing of the whole space while it ran. The message names both records and how many of each kind
the absorbed one has, and says what would fit: delete at least as many of its relationships or links as it is
over — a relationship cannot be moved to another record, only deleted — or, when the message says so, keep the
other record instead. On the Review page the record that is kept follows the space's **Merge survivor** setting
(Settings → the space → **Duplicates**). A space set to **strict** likewise refuses a merge whose result would
break its own rules, and says which: a property the record you keep already carries is never blamed, but one it takes
over from the other record that its type does not declare is, and so is a rule the merge newly breaks. **On the Review
page a refused merge stays on the list** (*Not merged: "A" and "B"*, with a dismiss button) instead of flashing and
vanishing, because it lists what you have to fix.

**Deleting:** Each row has an inline **✕ → confirm** flow.

**A delete can be refused, and that is usually the right answer.** If anything else in the space still points
at the entity — a link you drew, or a fact, timeline entry or file that names it — the delete is turned away
and the message lists what is holding it. Clearing those first is deliberate: deleting the entity would leave
every one of them pointing at a record that no longer exists.

For a **link**, the message also says which end of it this entity is, `from` or `to`, because that is what
tells you where to look. **Both ends count.** A link that runs out of this entity blocks the delete exactly as
one that runs into it does — either would be left half-attached.

**Faces do not block.** A photo where this person was recognised is listed, so you can see the labels that
are about to come off, but it never stops the delete — the labels are removed with the entity.

**You can also delete it together with what points at it, in one action.** The refusal opens a
confirmation that tells you **how many** records would go, counted by kind, so a hub record announces
itself as *"127 relationships"* before anything is removed. Clearing them by hand first is still perfectly
good, and is what to do when you only meant to remove some of them.

**Nothing at the other end is deleted.** A link that runs from this entity to another is removed; the
record it pointed at stays exactly as it is. That is the whole of what the cascade does — it clears what
is holding the delete, not the neighbourhood.

**A change made while you were looking is not swept up.** The confirmation is bound to the exact set it
showed you, so if anything gained a link to this entity in the meantime, the delete stops and asks again
with the new list rather than removing something you were never shown.

**A relationship saved at the very moment its entity is deleted or merged is moved to the entity that remains, or taken back.** If another save lands against an
entity while it is being deleted, the relationship (or link) your instance wrote is taken back with it (one that was already there is not: deleting an entity
this way, as an expiry does, leaves older relationships as they were); if the entity was merged, it moves to the entity that remains, as the merge moves all the
others, a relationship a peer sent included. A save that loses this race against a delete is refused with *"the entity ... was deleted or merged while it was
being saved"* and nothing is stored, and one that loses it against a merge is simply saved on the entity that remains. A link created on its own is refused the
same way, and a fact, event or file saved with a link to a deleted entity is kept, without the link, and shows a warning. A delete never removes what a peer
sent you: it is theirs.

**A fact, event or file that names the entity stops the whole thing, before anything is removed.** Those are
records of their own, so the cascade never deletes them — and when one is there, the cascade removes no link
either. Edit those records to drop the reference, then try again. A very large hub is removed a few hundred
links at a time; if something fails part-way, what was removed stays removed (with the note peers need to
remove it too) and repeating the delete finishes the rest.

If a space has turned linkage checking off in its settings, none of this applies there and the delete just
happens.

Results are paginated — use **← Prev / Next →** to page through them. The list also reports the **total** number of matching records, not just the ones on screen, so "first page of 4,831" is visible rather than something you have to page to the end to discover.

---

### Edges

Edges connect two records and describe the relationship between them (e.g. *service-a* `depends_on` *service-b*).

Each edge has a **from** record, a **to** record, a **label** (the relationship name), and optional **type**, **weight**, **tags**, **description**, and **properties**.

**An endpoint does not have to be an entity.** Either end can be an entity, a fact, a chrono entry
or a file, and the edge records which kind it is. Think of a photo taken at a party: the photo can point at
the people in it (entities), at the party itself (a chrono event), and at what happened there (a fact) —
three different kinds of record, from one file.

> **The Edges tab still creates entity-to-entity edges only.** The pickers offer entities, and an edge you
> create here has no kind recorded, which means entity. Edges with other
> kinds of endpoint are written through the API or by an agent. They **display** properly in this table: a
> fact endpoint shows its fact, a chrono endpoint its title, a file endpoint its path. Pickers for the other
> three kinds are not in this release.

**An agent or the API can save a record together with its edges, and a refused edge stores nothing.** If one of the
edges is refused — a relationship name the schema does not allow, or, in a space with the strict reference setting on,
an end that does not exist — the record is not saved either, and the refusal says which edge. A space with the strict
reference setting off (**Strict linkage** on the space's Schema tab) saves the edge to a missing end anyway. If a
failure comes after the record was stored, the answer says so and names the record: do not save it again, add its
missing relationships to it instead.

**Searching:** The top search bar is **Semantic** (ranks edges by meaning), same as Facts. Plain-text matching (label / endpoint names) is the **freetext box under the Relation column**.

**Creating an edge:** Click **+ Add edge**. Use the entity pickers to select the source and target, choose or type a label, and click **Save**.

When a **label** is selected and the space has a schema defined for that label, the properties section is pre-populated with all fields from that label's schema — the same required/optional behaviour as entities applies.

**Editing / Deleting:** Same as entities — ⊙ view-details drawer or inline ✕ confirm.

> **Deleting an entity that other things point at.** In a space with the strict reference setting on,
> deleting an entity is refused while edges still connect it to something — the message lists them. There
> are two ways forward: delete those edges yourself, or use the API to **preview** exactly what would go and
> then repeat the delete quoting the token the preview gives back.
>
> The token is tied to the exact list you were shown. If anything changes in between, the delete is refused
> rather than quietly taking something you never saw. There is no button for this in the Edges tab yet — it
> is an API capability in this release.

---

### Links — the other kind of connection

An edge says **how** two things relate. A link says only that one record **is about** another, and that is
a different thing you already use every day: the entities you attach to a fact, the entities and facts
you attach to a chrono entry, the three lists on a file. Those attachments are links.

Each one is a record of its own, so that everything asking *"what is connected to this?"* — the graph,
search, the ER model — looks in one place.

**Attaching a record is what makes the link.** Attach an entity to a fact and the link is made for you.
Remove it and the link goes. There is no separate box to tick and no extra step.

Every kind of attachment is followed, including a timeline entry pointing at a **fact**, and a file pointing
at a **fact** or at a **timeline entry** — so a graph from a fact reaches the timeline entry about it.

**Where to see them:** the **Query** tab, Filter mode, with the collection picker set to **links** — one
row per connection, showing which record it hangs off and which record it names.

> **A link is not an edge and cannot become one.** It carries no label, no weight and no properties, on
> purpose. If you want to record *why* two things are connected, that is an edge, and the Edges tab is
> where you make one.

**Making one directly** is an API capability in this release — `POST /api/brain/spaces/:spaceId/links` or the
`save_link` tool, needing the same **write knowledge** right as an edge. There is no button for it,
because the ordinary way to make a link is to attach the record, which the tabs already do. If the database is not
answering when a link is made, the answer is `503`, *database unavailable, try again*, on both; it never says that
one of the records is not found when the database simply could not be asked.

### Two things changed in 5.0, and the conversion runs itself

Upgrading from 4.x: connections stored as lists of ids on the record are converted to link records on the
first 5.0 start, with nothing for you to run. Two rules follow.

**1. Deleting a record that something still points at is refused** — but only in a space with the strict
reference setting on. Delete a fact that a timeline entry refers to and you get a message naming what refers
to it, instead of the delete going through and leaving the timeline entry pointing at a fact that no longer
exists.

**2. Writing a connection as a list of ids on the record through the API is refused**, with the error naming
the field to send instead — the same ids, a different name. The conversion turns every stored list into links
before the lists are removed, so nothing stored is lost. Attaching a record in the tabs works as usual.

**A space whose conversion failed says so** rather than answering that it has no connections, and names
itself in the message. That is the one case where you have to do something, and the server log says what
went wrong. A personal view is never among them: it holds no records of its own, so there is nothing in it to
convert, and the connections it shows are those of the spaces it reads.

---

### Chrono

Chrono stores time-anchored entries: events, deadlines, plans, predictions, and milestones.

**Creating an entry:** Click **+ Add entry**. Required fields are **title**, **type**, and **starts at** (date and time). You can also add a description, tags, status, linked **entities**, linked **facts**, and **properties** — the fact field is a searchable picker (type to find a fact by its fact and click to link it; linked facts show as chips), and the properties editor lets you fill in any fields the chrono type's schema defines (switching the type reseeds its property fields). The same pickers and properties editor are available when editing an entry in its detail drawer.

> **Clearing a property on a chrono entry removes it.** Properties are *merged* when you save — the ones
> you do not touch are kept — and removing a property in the editor removes it from the entry. The entry's **title**, **type** and
> **starts at** cannot be cleared, because an entry without them could not be shown; change them instead, or
> delete the entry.

**Searching:** The top search bar is **Semantic** (ranks entries by meaning). Plain-text matching (title / description) is the **freetext box under the Title column**.

**Filtering:** The filter bar above the table lets you narrow by tag text and status. Filters apply immediately.

> **"Overdue" is worked out from the clock, and you can decide what a past date means.** By default an entry
> you left as *upcoming* whose date has passed shows as **overdue** on its own — nobody has to mark it. That
> also means filtering by *upcoming* or *active* leaves those entries out, because they are counted as
> overdue now. Set an entry to *completed* or *cancelled* to stop it being counted that way.
>
> **Not every entry is a deadline.** If a chrono type records something that HAPPENED — a deploy, a backup
> run, an alert episode — then a date in the past is the normal condition and does not mean late. For those,
> set **`whenDuePasses` to `nothing`** on that type in the space's schema, or on the space itself to cover
> every type that does not say otherwise, and those entries keep the status you gave them. Leave it alone and
> nothing changes.
>
> **What you see here is WORKED OUT; what is stored can differ, and that matters the moment you look
> somewhere else.** This page shows *overdue* for an entry that is stored as *upcoming* or *active* —
> the clock decides, on every read. A backup, an export, or anything reading the space through the API
> sees what was STORED, so an entry this page calls overdue reads as active there. Neither is wrong;
> they answer different questions, and nothing is out of step. Anyone reading over the API can ask for
> either.
>
> The status dropdown does offer **overdue**, and filtering by it finds those entries too. You rarely want
> it: an entry marked overdue by hand stays overdue after you move its dates forward, where one left as
> *upcoming* corrects itself.

**Editing:** Click the **⊙ view-details** button on any row to open the editable drawer, as on the other record
tabs. Title, type, dates, status, tags, description and properties can all be changed there.

**Deleting:** Inline ✕ confirmation per row.

---

### Query

The Query tab has two modes, switched with the buttons at the top: **Semantic Search** and **Filter**. Filter is the same query the `filter` tool and `POST /api/filter` run, which is why it carries their name (it was called *Advanced Query* before).

#### Semantic Search

Type a natural-language query and press Enter (or click **Search**) to find the most relevant records
across the space. **The question sits beside two cards — a JSON filter and a JSON projection** — because
those three are what decide *what* is searched; everything below them decides how much comes back and in
what shape.

**Three fields are never shown, whatever the two cards say:** the embedding vector, the instance a record arrived
from (`deliveredBy`) and an edge's write guard (`_functionalGuard`). They belong to this instance, not to the
record. A projection that names one simply leaves it out — `{"embedding": 1}` and `{"_id": 1}` both answer each
record's id and nothing else — and a filter that names one directly (`{"deliveredBy": "…"}`, or `"$embedding"`
inside `$expr`) is refused with a message naming the field, in the Semantic Search and the Filter mode alike.
The one test a filter may make of them is whether they exist: `{"embedding": {"$exists": true}}` still works.

**A search that matches nothing says so.** If you see "no records matched", the search ran and the space
holds nothing that fits — try a broader question, fewer filters, or a lower minimum score. An error message
means something different: the search did not finish, so it found nothing because it never looked.

**It matches meaning *and* exact wording.** Two rankings run and are combined: one by meaning (so
"how do we handle a data breach" finds a passage titled "incident reporting"), and one by the words
themselves (so a part number, form id or clause name is found even though such a string carries almost no
meaning for a language model). A record that scores on both ranks highest. If your administrator has
configured a reranking model, the top candidates are then re-scored by a model that reads your question
and each passage together. **Searching a personal view ranks the spaces it reads together:** the results of every
space are combined into one ranking, so the best matches come first whichever space they live in — a space whose
records matched your exact words is not pushed below one that only matched their meaning. See *Personal views* below.

None of that needs setting up, and none of it can make a search fail — a stage that is unavailable is
simply skipped.

**Reranking is the one stage that can quietly stop happening on long records, and the results still look
right.** It reads your question together with each candidate passage, so its work grows with how much TEXT
those candidates carry — not with how many there are. On records of several kilobytes it costs seconds per
result, and there is a time limit. When the limit is reached the search still answers, using the ranking by
meaning alone; nothing is missing from it, it is just ordered less precisely, and there is no sign of this on
the page.

Measured on a live instance with records of six to nine kilobytes: asking for one result took five seconds,
three took sixteen, and above four the reranker ran out of time. Another instance on the same server, same
model, reranked a similar-sized set in under three seconds — the difference was the length of the records.
So there is no single number to expect. **If your records are long and you want reranking on more than a
handful of results, ask your administrator to raise the reranking time limit** (`modelSlots.rerank.timeoutMs`,
described in the hosting guide's model-slot table).

**A reranker that fails or crawls is set aside for a while, so a search does not keep waiting for it.** When a
reranking pass fails, runs out its time limit, or takes more than half of it, the searches after it skip reranking
straight away — for 30 seconds at first, doubling each time it happens again, up to 5 minutes — and answer in the
order by meaning, in well under a second instead of the full time limit. Ythril checks the reranker in the
background and uses it again as soon as it answers within that half. Each search in between says the reranker did
not run (`rerank_unavailable`), so a quiet reranker is never mistaken for a working one.

**The search bars in the Entities, Facts, Edges and Chrono tabs, and the entity pickers, skip reranking.** You are
waiting on them as you type, and on a busy model the reranking can take seconds for an order you will not read before
the next keystroke. Only the newest search is kept: typing again cancels the one before. The **Query** tab reranks, as
the API does by default, and has a **Rerank** switch to see the order without it.

**If nothing is ever reranked, the cause may not be the time limit.** Some reranking servers refuse a request
carrying more than a few dozen passages outright, and the search then falls back to ranking by meaning every
single time — which looks identical to a search with no reranker configured. Ythril sends them in batches
small enough for a standard server by default; an administrator can raise the batch size
(`mediaEmbedding.rerank.maxPassagesPerRequest`) on a server that accepts more.

**Once a search answers, the form folds to one line** that still holds your question — press Enter to search again,
or **More options** to open every setting. The answer's header says how long the search took, measured from the
moment you pressed Search, and **Expand all** / **Collapse all** open or fold every record in the answer at once,
in either view.

**The answer arrives in its own card, and you can read it two ways.** *Rendered* is the default: one card
per result with its score, its neighbourhood underneath it, and the record itself as a tree you can fold. Any
nested part — a properties bag, a tag list — starts collapsed with a count beside it (`{…} 4 keys`), so a
long record is a few lines until you open the part you want. *JSON* shows the whole response exactly as the
API returned it, which is what an assistant calling the same search receives; **Expand all** and **Collapse
all** appear beside it. Every level has a copy button that copies that part alone.

The **Search** button sits at the top right of the panel and stays there while you scroll, so a parameter
changed at the bottom of a long form does not send you back up to run it.

**Each result says which score put it there.** The label is the API's own field name — `rerankScore`,
`fusedScore` or `score` — because the same name appears in the JSON view and in what an assistant receives.
Which one you see is which stage decided: if your administrator has configured a reranking model, that is
the number the order came from and plain similarity is not. Any other stage that ran is shown beside it,
dimmer. A stage that did not run is left out rather than shown as zero — no reranker configured is not the
same as a reranker scoring nothing. A `fusedScore` comes with the two ranks it was computed from — *rank 1 by
meaning · 2 by text*, or *not found by text* — so you can check the figure: it is `1/(60 + rank by meaning) +
1/(60 + rank by text)`, and the text rank counts only records of the same type. The reranking model scores the top 100 candidates; a longer answer lists
the rest after them, labelled with the score that placed them, because a reranked result always ranks above
one the model did not read.

**If a match's graph could not be read whole, the panel names the match** and why, instead of showing it with
part of its graph. Every match that is shown carries all of its graph.

**You can create a record and its relationships in one go.** Anything that writes a fact, an entity or a
timeline entry — the app, the API, or an AI assistant — can attach it to other records in the same action,
rather than saving it and then connecting it four more times. Two kinds of connection, and they behave
differently when you change them later:

- **A plain connection** says two records are about each other, with no name on it. Changing the set
  replaces it: clearing it detaches everything of that kind, and connections of other kinds are untouched.
- **A labelled connection** says HOW they are related — *reported by*, *governed by*, *supersedes*. Writing
  the same one again updates it, and none are ever removed by a write. Deleting one is its own action, on
  purpose: a labelled connection can carry its own notes and may have been made by somebody else.

The record at the other end has to exist already.

Two options sit next to the query box:

- **topK** — how many results to return. **There is no upper limit**, and asking for more than exists is
  not an error — you get what there is. What bounds a large request is the SIZE of the answer, described
  under *When the answer itself does not fit* below: a result is returned whole or not at all, and the
  answer always tells you when something was left out.
- **minScore** — drop results below this similarity score (0–1). This is always the **meaning** score, even
  when word-matching or reranking has changed the order — so a threshold you set once keeps meaning the
  same thing. **The threshold is applied before topK, not after**, so a topK of 10 with a threshold set
  gives you ten results that clear it rather than however many of the top ten happened to.

**Nothing is hidden behind a disclosure.** The form is laid out in five groups — **the question**, **ranking**,
**the graph**, **the answer** and **Size and paging** — side by side across the width of the page, because a control you cannot see
is a capability you do not know you have. Everything the API accepts is on screen, so a search you can
describe is a search you can run without writing a request by hand:

- **Types** — restrict the search to specific record types (fact, entity, edge, chrono). For each ticked type you can also set a per-type **minimum** number of results to guarantee.
- **Max per type** — the ceiling to that floor. This is how you stop one long file passage from crowding out several one-line records that would answer the question more cheaply; a slot freed by the cap goes to another type.
- **Tags** — a tag filter applied to results. **Language** — a language tag such as `de` or `de-AT`. Each property that holds text in several languages then answers in that one language, in the result and in every record and relationship of its graph; leave it empty to get every language as stored. A tag the server cannot read (a list, `*`) is refused with its reason.
- **Fields returned** — a JSON object choosing which fields each result carries, e.g. `{ "description": 1 }`; it can exclude as well as include. Leave it empty for whole records. Worth being careful with rather than clever: a selection that omits the field you are reading gives you a result that looks complete and is missing the answer.
- **Skip results** — start further down the ranking. When an answer is shortened it tells you where to continue from; that number goes here. It counts from the top of the ranking, not from the last page, so it replaces the previous value rather than adding to it.
- **Save what did not fit** — keep the matches that were cut off, so you can download them as one JSON file. They are kept for **you alone** — the sign-in or token that ran the search — for up to a day, and may go sooner if you run many large searches, because each caller's newest saved results make room by removing its own oldest. **A search never changes a space**, with this ticked or not: what is kept is not a file in the space, does not appear in its file manager or storage figures, never reaches another instance in a network, and is not in any backup. If the results could not be kept — you already hold as much as one caller may, or the instance holds its maximum — the answer says why, and **Skip results** still reaches every one of them.

**The request this would send** sits beside the form and updates as you type. It is the exact body the
**Search** button sends, with a **Copy** button — paste it into a `recall` call over MCP or REST and you get
the same answer. Two uses, and the second is the reason it is there:

- it answers *"what would this look like from an agent"* without anybody having to write it out in prose;
- and it is how you can tell the screen is not lying to you. It is not a description of the request assembled
  a second time — the panel and the preview call the same code, so a request you can see is a request you can
  send. If one of the two JSON boxes above is not a valid object it says so and shows nothing, rather than
  leaving the last good request on screen.
- **Filter** — a JSON object of extra field constraints, validated before the search runs. Every record that satisfies the filter competes for the results, however far down the meaning ranking it sits — a filtered search never quietly misses a match, and if one could not be completed the answer says so. The filter accepts any field, and **raw MongoDB** — `$or`, `$and`, `$in`, `$regex` and the comparisons — for conditions the simple form cannot express, such as *"status is open OR kind is ask"*. Filters on `tags`, `type`, `name`, `status`, `label` and on properties the space schema declares are fast; any other filter reads through the matching records first, so on a large space declare the properties you filter on often. The answer's filter path says which: `prefilter` (fast) or `exhaustive` (slower, still complete). The three fields no search shows (the vector, `deliveredBy`, the write guard) are the exception: a filter naming one is refused, except to ask whether it exists.
- **Graph hops** — follow the knowledge graph outward from each match, 0–5 hops. Connected entities come back **grouped under the match that reached them**, each carrying the relationship that connects it and every route back to the match, so you can ask "what surrounds this answer" in one search and still see which answer it surrounds. The result count stays the number of matches. Leave it at 0 for an ordinary search; deep values on a densely connected space are slow, so narrow the matches with a filter or tags first.

  **You can narrow the walk**, and once the hops are above 0 the controls for it appear beside them:

  - **Follow edges** — outward, inward, or both. It is not a detail: outward from a person reaches what they own, inward reaches who named them, and a walk that ignores the difference answers a different question and looks identical. Leave it on *Server default* to let the instance decide.
  - **Only these edge labels** — follow just these relationship types, comma-separated. This matters most on a space where a few records are connected to almost everything: an unnarrowed hop off one of those returns whichever neighbours fitted, and nothing distinguishes that from a deliberate answer.

  **The walk follows edges only, unless you ask for more.** A fact, timeline entry or file that names an entity is related to it — but that link is a field on the record, not an edge, so the hops above do not follow it. Three checkboxes turn each kind on: **Also return chrono entries / facts / files reached**. They are off by default because a search answer has a size budget and each match is counted together with everything hanging off it, so records nobody asked for are paid for in answers that no longer fit. With one on, a match that is itself a fact also stops coming back with an empty neighbourhood — the walk starts from the entities that fact names.
- **When the surroundings do not fit** — every match you get comes with its *whole* neighbourhood, to the
  number of hops you asked for, or it does not come at all. A match whose neighbourhood is too large to walk,
  whose links could not all be read, or that ran out of time is **left out**, and the panel names it above the
  results with the reason — so you know it exists, and a short graph never reads as "this record has few
  relationships". Narrowing the edge labels or asking for fewer hops brings it back whole. The other matches
  are unaffected.

  **A search also has one walk budget and one time limit.** When a search runs out of either, it stops at the
  last whole match and says so in the shortened-answer notice, the same way it does when the answer is too big.
  Nothing is written anywhere unless you tick **Keep what did not fit**.
- **When the answer itself does not fit** — a search result is also bounded by SIZE, not only by `topK`. Ask
  for a hundred matches with their surroundings and the answer can be larger than anything that should arrive
  in one piece, so what fits comes back in full and the answer says where to carry on from. Two things are
  guaranteed and they are the ones that matter: **every record you get is whole** — never half a passage, never
  a record missing part of its graph — and the results you get are the **top of the ranking**, in order, with
  nothing skipped in the middle. So a shortened answer is still the best answers, and the next request picks up
  exactly where this one stopped.

  **What that guarantee costs, and it is the thing to know before blaming the search.** A match is counted
  together with its whole graph, so asking for deeper or wider relationships means **fewer matches fit** — and
  the ones that do not fit are absent, not shortened. A search for a hundred matches that comes back with
  eleven has usually not found eleven things: it has found a hundred and spent the room on the relationships
  around the first eleven. Turn the expansion down, or raise the size ceiling, and the rest appear. And **the page tells you when it happened** — a notice above the results says
  how many of how many came back, states both guarantees, and says what to do about it — **naming the field
  to raise**: the one whose ceiling the next match would have passed, or two of them when it would have passed
  both. When the search stopped because its graph walk ran out rather than because of its size, the notice
  says so and gives no size advice, because a bigger ceiling would not help: continue with **Skip results**,
  or ask for fewer graph hops.
  - **The size ceiling is on the form in three units, each its own field labelled Max response size.**
    **Max response size (bytes)** sits under **The answer**; **(characters)** and **(tokens)** sit under
    **Size and paging**. **Set more than one and the smallest wins** — which is the rule that makes offering all
    three safe. Three is the honest number: the units are not interchangeable outside plain English, and tokens
    is the one an agent's budget is actually written in. The API calls them `maxBytes`, `maxChars` and
    `maxTokens`, and a shortened answer names the one to raise in `budgetBoundBy`.
  - **Characters carry the default; bytes have none.** Leave the character and token fields empty for the
    default character ceiling; leave the byte field empty for no byte ceiling at all. **The default here is the
    larger one.** An agent talking to this instance over MCP gets a smaller default than this page does, because an
    agent's tool result has to fit inside its own client and a browser's does not — so a search that comes back
    whole here can come back shortened for an agent asking the same question, and that is deliberate rather
    than a discrepancy.
    - **Characters and bytes are not the same ceiling.** `maxChars` counts characters and `maxBytes` counts
      real bytes — the same thing for English, and not for German, Polish or anything with an emoji in it,
      where a character can take two or three bytes. Use the byte ceiling when your limit genuinely is in
      bytes. Upgrading a script from before 3.7: `maxBytes` counted characters there, so send `maxChars` to
      keep a character ceiling.
  - Narrowing the search — fewer results, fewer graph hops, a tighter filter — does the same job from the other
    end, and a search that comes back shortened is usually a sign the question was broader than intended.
  - **Getting the whole tail in one piece is a request you make, not something that happens to you.** Tick
    **Keep what did not fit**, or as an API caller add `remainderDump`, and everything that did not fit is kept
    for the caller that asked, for up to a day, to download or page through. Nothing is kept unless it was
    asked for, and nothing is ever written into the space.
- **maxTimeMS** — a time limit for this one search. It can only make the search stricter than the instance's own budget, never looser. When the limit is reached you get a **partial** answer rather than an error or a hang: whatever finished is returned, and the result says it was cut short.
- **Something you wrote seconds ago is findable, with nothing to switch on.** Meaning-matching
  reads an index, and that index takes a few seconds to catch up after a write — measured here at about
  three. Every search also scans the newest records directly, so the gap is covered without you doing
  anything. One limit worth
  knowing: a record still WAITING to be processed for meaning-matching has nothing to match against yet,
  and the Embedding queue on this page is where you see whether that queue is behind.
- **Include passage text** — on by default. Turn it off to get passage *locations* without their text: useful when you want to find which document holds something and read only that part, since passage bodies are the largest thing a result carries.
- **Include diagnostic fields** — off by default, and off is right for ordinary searching. Turn it on to see *why* a result ranked where it did: the exact text that was embedded, the embedding model, the sync counter, and the score from each ranking stage separately. It follows graph hops too, at every depth, so a search with **Graph hops** set shows the same detail on the connected records. The embedding vector itself is never returned and there is no option that asks for it.
- **Include storage bookkeeping** — off by default, and off is what you want almost always. A result normally tells you what was remembered; this adds back where it is filed: when the record was written and when it was last changed. (The ids of linked records are not part of it: links are their own records, and the graph view is how you follow them.) Those fields are large and repeat on every result — measured on a real space, only about a third of an answer was the remembered content and most of the rest was this — so leaving it off gets you more actual fact inside the same size limit. One trap worth knowing: the creation date is when the RECORD was written, not when the thing you are remembering happened. That date lives in the record’s own properties, put there by whoever stored it.

**If a search fails, read whether it says it can be retried.** Some failures are the question — a filter the
system cannot parse, a value out of range — and those will fail the same way however many times you try. But a
search can also fail because the part of the database that does meaning-matching was momentarily unavailable:
most often for a while after the server restarts, while it rebuilds its search indexes. **That kind of failure
is not your search and is not your data, and the message says so in as many words.** Try it again; it
clears on its own, in seconds after a blip and in longer after a big rebuild. Nothing is lost while it lasts,
and word-matching searches and the structured Query tab keep working throughout, because they do not use the
same index.
**Results that exist in the graph carry a graph button.** An entity result opens the Graph tab focused on that
entity; an edge result opens it on the entity the relationship starts from — the same jump the Entities and Edges
tabs offer. Facts, chrono entries and file passages have no node in the graph, so they show no button rather
than one that lands nowhere.

**File results are grouped by document.** Searching over files matches *passages*, not whole documents, so a
long paper that is relevant in five places would otherwise fill the list with five near-identical rows. Each
document instead appears once — named, with a badge saying how many passages matched, and each passage listed
under the heading it sits beneath with its text.

Because several rows collapse into one, the header states both counts: *"1 result from 6 matching passages"*.
So a **topK** of 10 can legitimately show fewer than ten rows — the passage count tells you nothing was lost.

**A record can be deliberately kept out of semantic search, and then no search option brings it back.** The
setting is called **`suppressEmbeddings`** and it exists at three levels, all under that one name: on a single
record, on a record *type* (**Settings → Spaces → Schema**, where it reads *"Suppress for this type"*), and on
the whole space (**Settings → Spaces → Danger Zone**). The most specific one wins — record, then type, then
space.

**The two you can set in the app are the type and the space.** The per-RECORD one is API-only today: there
is no control for it on a record's form, either when creating it or when editing it, so an operator who
wants one record out of search sets it on its type instead — or asks whoever writes to the API. It is worth
knowing the tier exists, because a record with no embedding and nothing suppressing its type or space was
set that way through the API. It is meant for records that are **state rather than prose**: a row whose text never changes while its
numbers are updated constantly, which would otherwise be re-embedded on every write for no gain.

What it does is remove the record's embedding, not hide the record. So a suppressed record is still returned by
**Filter**, still opens from its tab, still exports, and is still reached by **Graph hops** from a match
next to it — it simply stops competing on meaning. If a record you know exists never appears in a search, check
these three levels before treating it as a fault.

Turning it **on** removes the stored text vectors of what it now covers when you press **Save** (the Danger Zone tab and the
Schema tab both say so before you confirm) — whether you turned it on, for the
space or in a type's schema, or a network whose schema this space follows did — files and their passages included. Only
the **text** vectors go: a face's vector follows **face recognition's own switch**, which suppression does not touch. A record's text is kept, so
**Lexical** search still finds it. A record that arrives from a peer while its type or space is suppressed here
is stored without a vector, whatever this instance held for it before. The same holds for a **file**: while the
file or its space is suppressed, the passages of its converted text and the captions, transcripts and video
sections of its images, audio and video are stored with their text and no vector, whether you uploaded the
file or a peer sent it.

> Turning suppression off does not go back and embed what was written while it was on, and neither does Save. Turn
> it off, save, then use **Backfill
> missing embeddings** on the space's Danger Zone tab, which embeds only what has no vector or whose text changed since its vector
> was made, or re-save an individual record. One press handles a limited number of records, so press it again
> until it reports none remain.
> **Reindex** works too, but it rebuilds every vector in the space to fill that gap.
>
> The per-record setting is API-only today — there is no checkbox for it in the UI. Upgrading a script
> from before 3.1: the old name `excludeFromVectorSearch` is refused, so send `suppressEmbeddings`.

**A record can also be marked as no longer TRUE, which is a different thing entirely.** A fact you stored
last year may simply have stopped being the case — somebody changed job, a service moved host, a policy was
replaced. Marking it **superseded** says so on the record, and the mark travels with the record itself — into an
export, across a sync to another instance, and into every answer an AI assistant reads out of this space.

**It does not remove the record from search, and that is deliberate.** A superseded fact still appears in
results, still ranks, and simply arrives labelled. Hiding it would answer *"where does she work now?"* by
making *"where did she work before?"* impossible to answer at all — and the older answer is often the reason
the record was kept instead of edited.

| the record is | use | what happens in search |
|---|---|---|
| no longer true | **superseded** | still found, arrives labelled |
| not worth searching by meaning | **suppressEmbeddings**, above | stops competing on meaning |
| no longer wanted at all | retention, or delete it | gone when the window passes |

**Which record replaced it is a separate link**, drawn as a **supersedes** connection from the new record to
the old one. Follow it with **Graph hops** from either end. It is separate because not every retirement has a
replacement: *"she left and has not started anywhere new"* is a real thing to record, and forcing a
replacement would make it unsayable.

**The Review tab writes both for you.** When you settle a contradiction by picking a winner
(**Review → Contradictions → Resolve**), the losing record is marked superseded and the supersedes link is
drawn — for facts, entities and chrono entries alike — so the next search returns the loser labelled. A pair
of edges is marked too, but no link can join two edges, and the card says so. Resolving needs write on the records too.

**A marked record is labelled everywhere it is listed** — an amber **superseded** pill beside it in search
results and in the Facts, Entities, Edges and Chrono tabs. Hover it for the one-line reminder that the
record is kept and still searchable.

> **Setting the mark is a different matter.** Resolving a contradiction is how you set it from the app, and
> it is the only way: there is no checkbox for it on a record's form, as with the per-record suppression
> above. Whoever writes to the API can set it directly.

**In a network, each instance searches with its own model.** A record that
arrives from another instance is prepared for search **here**, using this instance's own model — the sending
instance's version is never used, because two instances configured with different models produce numbers that
cannot be compared, and the result would be a search that looks fine and ranks wrongly.

The three levels above are read **here** as well, so this instance decides what its own search contains. The
one part that travels with the record is the per-record setting: if the author of a record marked it *"keep this
out of semantic search"*, that mark arrives with it and is respected on every other instance.

#### Filter

Runs a structured MongoDB-style query against one collection. Select a collection (`facts`, `entities`, `edges`, `chrono`, `files`, or `links`), optionally set a **limit** and **max time (ms)**, enter a filter as JSON, and click **Run**. Results appear below.

**`links` is the newest one and it is worth knowing what it holds.** When a fact, a chrono entry or a file
names other records — the "related entities" and similar fields — each of those mentions is also stored as its
own small record in `links`. Nothing new to fill in: you still write the connection on the record itself, and
this collection is where you can list them, count them, or find the ones pointing at something. A row is just
the two ends and what kind of record each end is.

The API behind this tab also takes **`skip`** (page through the results), **`sort`** and **`dir`** (order by a field), and returns a **`total`** — every record the filter matches, not just the page. Those are useful when you are driving it from a script rather than this form; see [Structured Query](../integration-guide/04d-brain-ops-api.md#structured-query-read-only) for the parameters and the sortable fields per collection.

Example — find all entities of type `service`:

```json
{ "type": "service" }
```

Example — find facts tagged `infra`:

```json
{ "tags": "infra" }
```

#### SPARQL

There is no SPARQL mode on the Query tab: a space with RDF switched on can also be asked in SPARQL 1.1 from any SPARQL client (`GET` or `POST /api/brain/spaces/<space>/sparql`) or by an assistant (MCP `sparql_query`): the query sees the statements the RDF export writes (the Overview's RDF export panel, or `GET /api/brain/spaces/<space>/export/rdf` with `format` and `edgeDetails`, see [Exports](../integration-guide/06f-exports.md)), and a personal view queries several spaces at once, each member its own named graph. A stored index makes queries faster and changes no answer: Ythril builds it in the background (after an upgrade or a restore too), and until it is built the space is read from its records, only more slowly. What it sees follows your token's rights (without `files: read` the file statements are left out, and the answer says so). An answer is whole or refused: over `sparql.maxResults` rows (default 10 000) it is refused, so page with `LIMIT` and `OFFSET`; a query also stops at `sparql.timeoutMs` (default 30 000 ms) and `sparql.maxRecordsRead` (default 200 000) or, when read from the index, `sparql.maxIndexRowsRead` (default 4 000 000), and an answer holding more than `sparql.maxResultBytes` of values (64 MiB by default) is refused too; an operator sets these in `config.json`. `SERVICE` and `LOAD` are not offered. A SPARQL Update changes records (`POST /api/brain/spaces/<space>/sparql/update`, or MCP `sparql_update`, with write access to the space's knowledge): its statements become ordinary record writes, judged by the space's schema like any other write, and it lands whole or not at all; one refused statement, or a deleted entity that something still names, means nothing is written, and an Update that changes more than `sparql.maxRecordsChanged` records (default 1 000) is refused. Every query is audited as `brain.sparql_query`, never with its text; a `GET` carries the query in its URL, which a web server in front of the instance may log, so prefer `POST`. The protocol, formats and refusal codes are in [SPARQL API](../integration-guide/04j-sparql-api.md).

---

### File metadata (merged into Files)

File metadata has no tab of its own. The metadata Ythril keeps for each uploaded file — the searchable side of a file (its caption/extracted text, tags, and links to entities, facts, and chrono entries) as distinct from the raw bytes — lives in the **[Files](03-files-and-schemas.md#files)** tab, so files and their metadata are one explorer-style view. Each file row shows its **embedding status** (or a live stage bar while it is being processed) and its **tags** inline, and opening a file docks a detail pane beside the preview with the full metadata record — description, tags, entity/fact/chrono links. See [Files](03-files-and-schemas.md#files).

---

## Graph

> Graph is a **tab inside Brain**, not a separate page. Open Brain and click the **Graph** tab.

The Graph view lets you explore how entities relate to each other visually.

**Getting started:**

1. Open the **Graph** tab in Brain.
2. Select a space from the **space chips above the tab strip** — not from the tab's own toolbar, which has no space control.
3. Type an entity name in the search bar and click the result to load its graph.

**Or jump straight there from a table.** The **Entities** and **Edges** tables carry a graph button beside
each row's *View details* eye. It opens this tab rooted at that node with **both directions at depth 2**, so
you land on the neighbourhood rather than on a lone node — then adjust with the toolbar as usual. From the
Edges table the view is centred on the edge's **from** endpoint; the `to` endpoint is one hop away, so the
edge itself is always on the canvas.

**When the graph takes a while, it says why.** After three seconds of waiting the canvas says the server has
not answered yet and names what it knows the space is doing: its search indexes being built (for example right
after an upgrade), or records still waiting to be embedded. After thirty seconds without an answer the wait
ends in an error with the same reasons and a **Retry** button, so a busy instance never shows an empty spinner.

The Facts, Chrono and Files tables have no such button, because the search bar here finds entities.
Those records are reachable *within* a graph — turn on the matching toggle and a walk brings back the facts,
timeline entries and files that MENTION what it passes through, and the ones that mention each other as
well. Use the **Entities** column in those tables to find the entity you want, then open the graph from
there.

**A record you drew an EDGE to appears whether or not its toggle is on, and that is the difference between
the two.** A toggle governs mentions — a fact that happens to name an entity — and those are numerous enough
that showing them all by default would bury the entities you came to look at. An edge is something you drew
on purpose, so there are only as many as you meant, and the graph shows them — including an edge you drew
from one fact to another.

**Two more kinds of relationship are drawn.** A record joined to ITSELF — a status that routes on its own
state, a task that blocks itself — draws as a small loop at that node. And where you drew **two different
edges between the same pair**, both are drawn side by side instead of one standing in for both.

**Toolbar controls:**

| Control | What it does |
|---------|-------------|
| **Search** | Find and load an entity as the root node |
| **Depth** | How many hops out from the root to show (1–10). The graph asks for the depth once the slider comes to rest, so dragging across several steps is one request for where you stopped, and the canvas always shows the depth the slider reads — never a slower answer for a step you dragged past |
| **Direction** | Show outbound edges, inbound edges, or both. It applies to the edges you drew between entities — not to the facts, timeline entries and files that merely MENTION an entity. A mention runs one way, from the record to the entity, so there is no second direction to choose and those are always reached the same way |
| **Labels** | Toggle edge labels. The pill is lit when labels are SHOWN, so switching it off hides them. By default a label is shown only on the edges of the node you have selected, and on an edge you hover — labelling every edge at once is unreadable on a dense graph, because the labels overlap each other and the nodes |
| **Fit** | Zoom to fit the whole graph in view |
| **Reset** | Clear the graph |

**Interacting with the graph:**

- **Single-click** a node to select it and open the detail panel below.
- **Double-click** a node to make it the new root.
- **Click** an edge to see its details in a popup.
- The **👁** icon on nodes and edges opens a full detail popup.

The detail panel below the canvas shows all facts and chrono entries linked to the selected entity. Use the type filter and description filter to narrow what you see.

**For an assistant or a script, one call brings the whole neighbourhood with its content.** The graph API
normally returns just the names and connections it walked; ask it for a `projection` (for example
`{"description": 1, "properties": 1}`) and every node and every connection comes back with those fields too,
so reading a whole subgraph needs no second lookup per record. The Graph tab itself loads a record's details
when you click it. See the integration guide's graph page, *Bodies in one call*.

**Editing from the graph:** click any fact or chrono row in that panel to open the same editable detail drawer used on the Brain tabs — including tag suggestions, the entity and fact pickers, and the property fields defined by the record type's schema. Saving updates the row in the panel behind it.

---

---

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
under **Settings → Media Processing**; until the scanner has run, the tab explains what it needs.)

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

---
