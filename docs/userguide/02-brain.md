# Brain

> Part of the [Ythril User Guide](../userguide.md).

## Brain

The Brain is where all your knowledge lives. It has ten tabs: **Overview**, **Query**, **Graph**, **Data model**, **Review**, **Entities**, **Edges**, **Facts**, **Chrono** and **Files**. **Review** has its own section further down this page.

**Overview** is the **default landing tab** — opening a space lands here first. It is a per-space dashboard assembled from what the Brain already knows: a **Storage** panel (storage used against the space's quota — and when the instance could not measure a part of what the space holds, a folder it cannot read or records its database did not answer for, the figure is prefixed **≥** with a **partly not measured** warning beneath it, because a number that is silently short reads as a quota nowhere near its limit; beneath it stands how much of it is files, records, unfinished uploads and vectors still to be computed, and when the quota is nearly or fully used, that new data is refused), an **Indexing** panel (the vector index's state, plus a **Reindex** button — behind a confirmation — when embeddings have gone stale), an **Embedding queue** panel (pending / processing / failed background-embedding job counts, with the file + reason for any failures, and a **Retry all failed** button — behind a confirmation — that re-queues every failed job in the space at once), a **Networks** panel (the networks this space syncs with and its aggregate sync status, or a note when it belongs to none; when a network offers another RDF base for the space, one line says so, with **Open RDF names**), an **RDF export** panel (the space's records as one RDF file in the format you choose, with the size so far, **Stop export**, and what the finished file left out; a space with RDF names off says so and offers **Open RDF names** — see [Where RDF lives in the screens](03-files-and-schemas.md#where-rdf-lives-in-the-screens)), a **Governance** panel (open votes in this space's networks — what each is, when it opened, its deadline, the tally and what the change is, shown in full and wrapping; a vote past its deadline is not listed. With none open the panel stays as one line pointing to **Recent decisions** on the network card in [Settings → Networks](04d-networks.md#voting), where how each vote ended is kept), a **Usage** panel (how often this space was called over the last seven days, how many of those calls were recall, and what share of them actually answered — demand without the answer rate is not usefulness; admins get a **Reset usage** button there, which deletes the recorded history for this space behind a confirmation and is irreversible), and — **for admins only** — a **Token access** panel (which API tokens can reach this space and at what level: admin, read/write, or read-only, with network-peer and all-spaces tokens flagged and any expiry shown).

**Data model** draws the space's types in 3D, filling the window below the tab strip. Each type is a glass box that faces you, with its name, how many records it holds and its declared properties; types that are joined stand near each other, nearer boxes are larger and brighter, and the farthest fade out. One line joins two types that have relationships, with their number at its middle; a type joined to itself has a ring on its corner. Facts, chrono entries and files that link to a type are dashed boxes of their own (green, cyan and pink), joined to each type they link to with the number of links. A type with no records and no relationships, and a kind no record of which links to a type in the model, is not drawn: the button in the bottom left corner lists them. A token that holds the schema right on the space gets a pencil on each type that opens the space's settings on the Schema tab with that type selected (a type that has records but was never declared is declared first); once you save there, the tab shows the new schema and keeps what you selected. The model is inferred from the schema and from the records actually stored, so a type that has records but was never declared shows up (of more than 5,000 such types, the 5,000 with the most records). The **?** in the tab's bar says what the view shows and how to move in it. In a space of many types the places are worked out in the background first: a line in the scene's place says how far that is, meanwhile the list, the panels, the switches and the search work, and what you select is brought forward once the scene stands; if the places cannot be worked out, the tab says so and offers **Retry**. The scene is drawn with WebGL2: a browser without it says it cannot draw the data model, and if the browser takes the graphics context away the scene says so; both offer **Retry**, which draws it again, and meanwhile the drawing a phone shows (below) stands in for the scene, with the list and the panels still working. Drag to turn the view as far as you like, right-drag or Shift-drag to pan, use the wheel to fly in and out and Ctrl with the wheel to zoom, and `+` and `-` zoom in and out; the keys `[` and `]` turn, Page Up and Page Down tilt, Shift with the arrow keys turns and tilts, and Home goes back to the first view. The bar's four switches, **Types**, **Facts**, **Chrono** and **Files**, hide or show each kind's boxes and the lines at them; the boxes left stay where they were, and a selected box you hide is let go. The search in the middle of the bar marks every shown box whose name holds what you type: press `/` or Ctrl+F to reach it, the up and down arrows to move between the matches, and Enter to select the current one; the **.\*** button beside it reads the text as a regular expression, and a pattern that could take too long is refused with a note under the field. **Reset view** shows every kind again, clears the search, lets go of the selection and turns back to the first view; it is offered while the space draws any box. **Zoom to fit** frames the boxes shown, and is offered while any box is shown. Click a box or a line, or select a box in the list after the scene, to bring it and its neighbours forward onto a plane that faces you, with the lines between them running at right angles; Escape or a click beside the boxes leaves the selection. The lines are drawn as soon as the boxes land, leaving the selected box first, and improve while they are worked out: the selected box's lines pulse until the first worked-out lines are drawn, and a later, better route fades in only once the view has been still for a second, so no line changes while you turn the view or point at it (with reduced motion each improvement replaces the last at once and nothing pulses; with help on, the words "Routing lines" say so too). The scene is one picture, so the keyboard reaches its boxes through the list after the scene. That list names every shown type, most records first, with its record count, its relationships and the other end of each, then every shown dashed box; Tab reaches it after the scene, the up and down arrows move in it, the box of the item you are on is ringed in the scene (and brought into view when it is off the scene or faded out), Enter selects, and while you are in it it shows over the scene's top left corner. A screen reader hears each selection and each step through the search's matches. A personal view has no Data model tab. A panel at the left of the scene describes what is selected; pointing at a box never changes it. With nothing selected it lists the five busiest types with their record count and their share of the records read, the types with no records, the types with no schema declared, the relationships whose other end is gone, and a warning when the model was cut short. When types or relationships are left out of the model, the panel says how many, whatever is selected. Select a type to see its count and share, how many of its records fill each field, its newest and last changed record with their dates, the facts, chrono entries and files that link to it, and its relationships out and in; these figures are read a moment after you select the type, and the panel says while it waits, when the server is busy, when your token may read the schema but not the records, and when the answer does not come. Select a line to see its relationships both ways, or a dashed box to see how many of its records link to each type. Every name in the panel is a button that selects that item; a kind you switched off is not listed. While something is selected, a second panel at the right of the scene shows its schema. For a type: its description; its record count as a link that opens the Entities tab filtered to that type; each field with its type, description, whether it is required, its allowed values and its pattern, an inherited field naming the type it comes from; the rules a record of the type must meet, written as sentences (a rule the server skips because it no longer works is left out, and in a space whose validation is off a line above them says that records can break them); and its relationships. A token that holds the schema right gets the same pencil there as on the box. For a line the panel lists each relationship with its description, and for a dashed box how many of its records link to the types shown. When the space's schema cannot be read, the panel says so once and shows what the records alone give. Each panel's arrow button folds it to a narrow strip and opens it again without changing the selection; on a narrower window the left panel starts folded, and where the window has no room for both, opening one folds the other. Escape in the right panel closes it and puts the focus back on the box's item in that list; Page Up, Page Down and Home scroll a panel instead of moving the view; Reset view closes the right panel before it turns back to the first view.

On a window narrower than 600 px (a phone), the **Data model** tab draws no 3D scene. A **Type** list above the drawing picks a type or a dashed box; while a search has matches, they head that list. The picked box stands at the left and every type or dashed box it is joined to stands in one column at its right, with the lines between them running at right angles and their number on each line; tap a box, or Tab to the drawing and use the up and down arrows with Enter or Space, to pick that box instead, and Escape leaves the selection. The lines are drawn as soon as the boxes stand and improve while they are worked out: a changed line glides to its new path, and a thin line under the drawing grows until they are final (with reduced motion each improvement replaces the last at once; with help on, the words "Routing lines" say so too, and a screen reader hears "Routing lines" while they are worked out). A model with more joins than fit on a phone says how many lines are not drawn, and the types and kinds of record with nothing to draw are counted under the drawing. The statistics and details panels fold to bars under the drawing; tap a bar's arrow to open it. When the window grows to 600 px or wider, as a phone turned on its side often does, the tab switches back to the 3D scene and keeps what is selected.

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
| **Description** | Optional context or rationale, stored as the fact's `description`; the list shows it in its own column. Same size as Fact. |
| **Tags** | Comma-separated keywords for filtering. At most 100 per record — the same on every door, and what a peer accepts when the space syncs. |
| **Entities** | Type in the inline entity search to find one (name or semantic) and click a result to link it — add several in a row. Linked items appear as chips above the search; click a chip's × to unlink. |
| **Properties** | Click to open the JSON editor. Enter any key-value pairs you want to attach. |

Click **Save**. The fact is indexed immediately and available for search.

The dialog has no expiry field. A fact's own expiry is set through the API on the write (`ttlDays`); without one,
the type's and the space's retention windows apply (see [Space settings](04-settings.md#space-settings)).

Three more options of the write have no field in the dialog and only the API takes them. `edges` draws labelled connections from the new fact to records that already exist, in the same call, where the **Edges** tab draws them one at a time afterwards. `suppressEmbeddings` keeps this one fact out of meaning-based search, as described under **Query** below. `superseded` marks the fact as no longer true, which leaves it in search but labelled, and **Review → Contradictions → Keep A / Keep B** sets it for you when you pick a winner.

**Searching:** The top search bar is **Semantic** (meaning-based) — type and it returns a ranked, non-paginated set. Plain-text (substring) search is in the column headers: use the **freetext box under the Fact column** (see Filtering). Clearing the top bar restores the normal paginated list.

**Filtering:** Each column that can be filtered has its control docked directly under the column header — a **freetext box** under the main text column (Name / Relation / Fact) that matches a substring of the row's text, a type/kind dropdown under the **Type**/**Kind** column, and a tag box under the **Tags** column. Clicking a tag or entity badge on a row still fills the matching filter (the active entity filter shows as a chip above the table, with **×** to clear). Filtering happens on the server across the whole list, and clears back to everything when you empty the control.

**Sorting:** Click a column header with a caret (▾) to sort the list by that column — click again to flip the direction, and a third time to return to the default order, which is **landing order**: the record that most recently arrived on this instance is at the top, whether you wrote it here or a peer delivered it (a record a peer delivered an hour ago is not buried under newer edits elsewhere). The caret fills in and points up or down to show the active sort. Sorting happens on the server, so it orders the **whole** list across every page, not just the rows currently on screen. Sortable columns vary by tab: **Entities** — Name, Type, Created · **Edges** — From, Relation, To, Weight, Created · **Facts** — Created · **Chrono** — Title, Kind, Status, Starts, Ends, Created. **Type definition (every tab).** A record keeps the definition its type had when it was last saved. The detail drawer shows it in a **Type definition** row after Seq: *Current*; *Older (from …)* with **Compare**, which opens the type's history with that definition chosen; *No version* (the record was last saved before this instance kept versions, or by a write the schema did not check); or *Cannot tell* (the record carries a version this instance does not have, or that a newer release wrote). The **?** beside it explains the four. Without the right to read the space's schema the row is not shown. A type's history on the Schema tab opens a tab here filtered to the type and a definition: the chips above the table read *Type: …* and *Type definition: not current* (or the definition's dates), with a link *History of …* back to the history, and while a definition filter is set the table has a **Type definition** column with the same words per row. The pager is the tab's own (Prev, the range, Next). An instance too old to filter by definition says *This instance cannot filter by definition yet.*

**Editing:** Click the **⊙ view-details** button on any row to open the full editable drawer — the same drawer
the entity and edge tabs use. Every field you can set when creating a fact can be changed there, including
tags, linked entities and properties.

**Relations:** below the fields, the drawer of an entity, fact or chrono entry lists its relations under **Starts here** and **Ends here**, ten at a time (**Show 10 more**); the other record's name opens it and the label opens the relation, and a record without any says *No relation starts or ends at this record.* An edge's drawer lists its two ends instead.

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

The dialog has no expiry field: an entity's own expiry is set through the API on the write (`ttlDays`, a number of days, where `0` means never expire), and it wins over the type's and the space's retention windows. The dialog has no field either for `suppressEmbeddings`, which keeps this one entity out of meaning-based search, or for `superseded`, which marks it as no longer true and leaves it in search but labelled (both are described under **Query** below, and **Review → Contradictions → Keep A / Keep B** sets `superseded` for you).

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

The edge dialog has no expiry field: an edge's own expiry is set through the API on the write (`ttlDays`, a number of days, where `0` means never expire), and it wins over the type's and the space's retention windows. An edge is a record that search can rank like any other, so the API also takes `suppressEmbeddings` to keep this one edge out of meaning-based search and `superseded` to mark it as no longer true; neither has a field in the dialog (both are described under **Query** below).

An edge can also say from when until when the relationship holds (`validFrom` and `validUntil`). The dialog has no field for them either: they are set through the API, and **Raw JSON** in the editor that the Graph page opens for an edge shows, changes and removes them.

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

### Two things changed in 5.0

Upgrading from 4.x: connections stored as lists of ids on the record are converted to link records by a
start on the latest 6.5 release. Do that start before you upgrade to 7.0, which no longer converts them and does not start while a space still
holds some. Two rules follow.

**1. Deleting a record that something still points at is refused** — but only in a space with the strict
reference setting on. Delete a fact that a timeline entry refers to and you get a message naming what refers
to it, instead of the delete going through and leaving the timeline entry pointing at a fact that no longer
exists.

**2. Writing a connection as a list of ids on the record through the API is refused**, with the error naming
the field to send instead — the same ids, a different name. The conversion turns every stored list into links
before the lists are removed, so nothing stored is lost. Attaching a record in the tabs works as usual.

**A space that was not converted keeps the server from starting**, because its connections would be lost. The last line in the server's log names
the space and says what to do; until then nothing of it is changed. A personal view is never among them: it holds no records of its own, so there is nothing in it to
convert, and the connections it shows are those of the spaces it reads.

---

### Chrono

Chrono stores time-anchored entries: events, deadlines, plans, predictions, and milestones.

**Creating an entry:** Click **+ Add entry**. Required fields are **title**, **type**, and **starts**. **Starts** and **ends** (`startsAt` and `endsAt` in the API) each have a **Whole day** box: tick it for a day without a clock time, which is the same day for every reader, wherever they are. You can also add a description, tags, status, linked **entities**, linked **facts**, and **properties** — the fact field is a searchable picker (type to find a fact by its fact and click to link it; linked facts show as chips), and the properties editor lets you fill in any fields the chrono type's schema defines (switching the type reseeds its property fields). The same pickers and properties editor are available when editing an entry in its detail drawer.

The create dialog has no **confidence** field: the number from 0 to 1 that says how sure you are of an entry is entered in the entry's detail drawer (**⊙ view-details**) and saved with it as `confidence`. A write through the API that carries the `id` of an entry that already exists updates that entry instead of adding a second one, merging the properties you send into the stored ones, so a repeated call is safe; the app never sends an `id`, it creates a new entry or saves an edit to the one you opened. Four more options of the write have no field in the dialog and only the API takes them: `edges` draws labelled connections from the new entry to records that already exist in the same call, `ttlDays` sets the entry's own expiry in days (`0` means never expire, and it wins over the type's and the space's retention windows for the entry itself, but not for its detail: a content window set for the type still drops the entry's detail when it runs out), `suppressEmbeddings` keeps the entry out of meaning-based search, and `superseded` marks it as no longer true and leaves it in search but labelled (the last two are described under **Query** below).

> **Clearing a property on a chrono entry removes it.** Properties are *merged* when you save — the ones
> you do not touch are kept — and removing a property in the editor removes it from the entry. The entry's **title**, **type** and
> **starts** cannot be cleared, because an entry without them could not be shown; change them instead, or
> delete the entry.
>
> **Emptying a field in the detail drawer removes its value**, on every kind of record: a relation's **type** and **weight**, for example, or
> an entry's **ends** and **confidence**. A number or date that is only half typed holds the save back, and so does a **starts** that you empty:
> the drawer names the field and goes to it. A property that something else added while you had the record open stays, unless the drawer
> shows a field for it (your save then stores what that field holds), or you change the record's type and agree to remove what the new type does
> not declare. From an entity or a relation you can take all tags off, but not a
> single one: the drawer then names the tag and does not save.

**Searching:** The top search bar is **Semantic** (ranks entries by meaning). Plain-text matching (title / description) is the **freetext box under the Title column**.

**Filtering:** The filter bar above the table lets you narrow by tag text and status. Filters apply immediately.

**Unclear dates:** an entry from an older version, an import or a connected brain can hold a date with no clear meaning: `03/04/2026` is two
days, and `2026-12-24T10:00` is another moment in each country. Such a text is shown as it was written, with a note, and never counts as overdue.
Choose **Unclear date** under the **Starts** column to list these entries, whichever of their dates it is. To repair one, open its detail drawer,
where the text stands beside the empty field, and choose a date. Every other field can be saved without that. The end of a repeat has no field
there: it is corrected through the API or by an agent (`recurrence`).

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
from (`deliveredBy`) and an edge's write guards (`_functionalGuard`, `_inverseFunctionalGuard`, `_symmetricGuard` and `_bothEndsGuard`). They belong to this instance, not to the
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
under the heading it sits beneath with its text. When the file itself matches, by its name or its description, a line
under its name says so; that match is not counted as a passage. With **Include passage text** off, a passage without a
heading is named by its number.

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
(**Review → Contradictions → Keep A / Keep B**), the losing record is marked superseded and the supersedes link is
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

There is no SPARQL mode on the Query tab: a space with RDF switched on can also be asked in SPARQL 1.1 from any SPARQL client (`GET` or `POST /api/brain/spaces/<space>/sparql`) or by an assistant (MCP `sparql_query`): the query sees the statements the RDF export writes (the Overview's RDF export panel, or `GET /api/brain/spaces/<space>/export/rdf` with `format` and `edgeDetails`, see [Exports](../integration-guide/06f-exports.md)), read as the schema reads them: an edge label under its inverse name, a symmetric label from both ends and a label with its sub-labels and equivalents, and a type with its sub-types ([what the schema adds](../integration-guide/04j-sparql-api.md#what-the-schema-adds-to-a-query)), and a personal view queries several spaces at once, each member its own named graph. A stored index makes queries faster and changes no answer: Ythril builds it in the background (after an upgrade or a restore too), and until it is built the space is read from its records, only more slowly. What it sees follows your token's rights (without `files: read` the file statements are left out, and the answer says so). An answer is whole or refused: over `sparql.maxResults` rows (default 10 000) it is refused, so page with `LIMIT` and `OFFSET`; a query also stops at `sparql.timeoutMs` (default 30 000 ms) and `sparql.maxRecordsRead` (default 200 000) or, when read from the index, `sparql.maxIndexRowsRead` (default 4 000 000), and an answer holding more than `sparql.maxResultBytes` of values (64 MiB by default) is refused too; an operator sets these in `config.json`. `SERVICE` and `LOAD` are not offered. A SPARQL Update changes records (`POST /api/brain/spaces/<space>/sparql/update`, or MCP `sparql_update`, with write access to the space's knowledge): its statements become ordinary record writes, judged by the space's schema like any other write, and it lands whole or not at all; one refused statement, or a deleted entity that something still names, means nothing is written, and an Update that changes more than `sparql.maxRecordsChanged` records (default 1 000) is refused. Every query is audited as `brain.sparql_query`, never with its text; a `GET` carries the query in its URL, which a web server in front of the instance may log, so prefer `POST`. The protocol, formats and refusal codes are in [SPARQL API](../integration-guide/04j-sparql-api.md).

---

### File metadata (merged into Files)

File metadata has no tab of its own. The metadata Ythril keeps for each uploaded file — the searchable side of a file (its caption/extracted text, tags, and links to entities, facts, and chrono entries) as distinct from the raw bytes — lives in the **[Files](03-files-and-schemas.md#files)** tab, so files and their metadata are one explorer-style view. Each file row shows its **embedding status** (or a live stage bar while it is being processed) and its **tags** inline, and opening a file docks a detail pane beside the preview with the full metadata record — description, tags, entity/fact/chrono links. See [Files](03-files-and-schemas.md#files).
