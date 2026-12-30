# Settings — Spaces

> Part of the [Ythril User Guide](../userguide.md).

## Settings — Spaces

> **Editing one space you are already in?** The Brain has a **cog at the far right of its tab strip** that
> opens this same editor for the selected space, without leaving the page. Use the list below to create,
> reorder or compare spaces.

Open **Settings → Spaces** to manage all spaces on this instance. A summary above the list shows the total number of spaces, the storage in use across all of them, and how many are still building (or have failed to build) their search index. A space that is waiting for the search service has its own count, *Waiting for search*, which is not added to *Indexing*: nothing is being built for it. If a space's index is still preparing, its row is flagged so you know recall may be incomplete for it.

### Finding a space, and ordering the list

**A search box sits above the table** (*Search spaces…*) and filters the list as you type. On an instance with more than a screenful of spaces it is the fastest way to the one you want.

Beside it are **seven sort buttons**, and the last two are the reason to know they exist — they answer questions the table cannot otherwise be read for:

| Button | Orders by |
|---|---|
| **⠿** | Your own custom order — drag rows to arrange them |
| **A→Z** / **Z→A** | Name |
| **↓ GiB** / **↑ GiB** | Storage used, most or least first |
| **↓ calls** | Busiest first — most calls in the last 7 days |
| **↑ answered** | **Worst answer rate first** — the spaces being asked questions they cannot answer |

That last one is a diagnosis rather than a sort: a space near the top is one people are querying and not getting answers from, which usually means it is missing content rather than misconfigured.

### What the columns mean

Two of the table's columns are not self-explanatory.

| Column | What it shows |
|---|---|
| **Label** / **ID** | The name you gave the space, and the identifier the API uses |
| **Storage** | **One column, not two.** `1.20 GiB / 5 GiB` when the space has a quota, just the amount used when it does not, and `—` when it is empty and unlimited. A bar behind it turns amber past 70% of the quota and red past 90%. Beneath it stands what the amount is made of: files, records, unfinished uploads, and vectors still to be computed. From 90% of the quota on the row says that the space is nearly full, and at the quota that new data is refused. An amount with **≥** before it is only the least the space holds: *partly not measured* stands beneath it, with the reason in its tooltip |
| **Usage (7d)** | Calls in the last seven days, and the share of recalls that **found something**. A low percentage is the one number on this page worth acting on — it means people are asking that space questions it cannot answer |
| **Networks** | Which networks share this space |

Storage shows **megabytes** below 1 GiB, so a small space reads `40 MB` rather than `0.04 GiB`.

### Creating a space

You need a token that **may create new spaces** (or an instance administrator). The space you create is then
yours to administer.

If the database is not answering when you click **Create New Space**, the answer is `503`, *database unavailable, try again*, over the API and the `save_space` tool alike. It does not say that a space with that ID already exists unless one does; press the button again once the database is back.

Click **Create New Space**. Fill in:

- **Display Name** — the human-readable label shown everywhere in the UI.
- **ID** — optional. Short lowercase identifier (auto-generated from the name if left blank).
- **Max GiB** — optional storage quota for everything the space holds, files and records together. A save there is no room for is refused, and nothing of it is stored; deleting always works. Leave blank for unlimited.
- **Purpose** — optional description of what this space is for. Visible to AI assistants.
- **Validation mode** — the schema-validation posture for the new space: `off`, `warn`, or `strict`.
- **Strict linkage** — a tickbox, on by default. While it is on, the space refuses to delete a record that another record still points at, and refuses a link or an edge to something that is not there, whatever kind of item it points at and including an edge saved together with its record (nothing is saved then, the record included). A file is the exception: it can always be deleted, and its edges go with it. Untick it to allow both. This is the seventh field and the note below is about it as much as about validation.

**This dialog makes a space and nothing else.** To read several spaces together, make a **personal view** on the Brain page instead (see *Personal views* in the Brain chapter); a view is not listed here and has no settings of its own. Before 6.0 a space could be marked as reading others on behalf of everyone; that choice is gone, and each such space became personal views at the upgrade (see *After the 6.0 upgrade* below).

> **New spaces start strict.** A freshly created space defaults to **`strict` validation** *and*
> **strict linkage** — it enforces its schema and referential integrity from day one. You can relax
> either from the space's **Schema tab** at any time. (Until you define per-type schemas there's nothing
> to violate, so a brand-new empty space still accepts anything.) Spaces created by joining a federation
> network are the exception — they stay lenient so incoming federated records are never rejected.

### Space settings

Click the gear icon on any space row to open its settings panel. Changes save and close automatically. An accidental click **outside** the panel won't close it (so you can't lose half-typed edits that way) — close it deliberately with **✕**, **Cancel**, or **Escape**; if you have unsaved changes you'll be asked to confirm.

> **A `Governed` badge in the panel header means Save opens a vote.** The space belongs to one or more
> networks (hover the badge to see which), so a change to its purpose, usage notes or schema is **submitted
> for a vote** in each network rather than applied immediately — you'll see *"saved as a proposal"* and the
> change takes effect when the vote passes. **If your vote alone decides it** — you organise the club, you
> publish the pub/sub network, or you are the only member — it passes on Save and applies at once. Local, operational settings (storage quota, auto-delete window,
> extraction and media-analysis overrides, duplicate rules) are never voted and apply at once. No badge
> means the space is in no network and everything applies immediately.

**Settings tab:** Update the display name, purpose, usage notes for AI assistants, storage quota, auto-delete window, document-extraction mode, and per-space **media-analysis** levels — grouped into **Identity**, **Purpose**, **Limits**, **RDF names**, **Document extraction**, and **Media analysis** cards. The **RDF names** card holds the web addresses the space's records are published under, for RDF exports, SPARQL and Linked Data: its switch, the base address and every change of it are described in [Where RDF lives in the screens](03-files-and-schemas.md#where-rdf-lives-in-the-screens). The Media analysis card lets you override, per space, how **images**, **audio**, **video**, and **text** are analysed on upload (each defaulting to **Inherit instance default**). As with extraction, each picker only offers the levels **the instance ceiling allows** (set per class under **Settings → Media Processing**) — a space can never analyse more than the instance permits, so higher levels are hidden and a note names the ceiling. When a storage quota, auto-delete window, or extraction override is left blank, the field's own placeholder (**Unlimited** / **No expiry**) or the **Use instance default** / **Inherit** option shows what the default will be.

- **Delete records after (days)** — an optional space-wide expiry, **on the Danger Zone tab** rather than here: it deletes data, so it sits with the other destructive settings. It is **one window per kind of record** — entities, facts, edges, chrono, files — because a space rarely holds one kind of thing. Leave a field blank or `0` to keep that kind forever. Deletion propagates over sync, so an expired record won't come back from a connected peer.

  It is the **least** specific of three tiers — most specific first, a single record's own TTL (set by the API on the write), then that record *type's* window on the **Schema** tab, then this space-wide number. A type with its own window ignores this one.
- **Extraction mode** — how thoroughly documents (PDF / DOCX / EPUB) uploaded to *this* space are read. Leave it on **Instance default** to follow the instance-wide setting (**Settings → Media Processing**), or choose one for this space: **Off**, **OCR** (fastest, text + layout), **VLM** (transcribe pages with a vision model, always falling back to OCR), **Repair** (adds a pass that reconciles the transcription against the OCR text), or **Auto** (as much as the instance can do). Useful when one space holds scanned archives that need the heavier path while the rest of the instance stays light. The dropdown only offers the modes **the instance ceiling allows** (set under **Settings → Media Processing**) — a space can never extract more than the instance permits, so higher modes are hidden with a note naming the ceiling.

  The instance setting is a **ceiling, not a default**: a space can ask for less than the instance allows, never more. If the instance is on **OCR**, a space set to **Repair** runs OCR — it keeps its choice and returns to it if the ceiling is raised again. Raising the instance level lifts only spaces on **Auto**.

  **Off means documents are stored but never read.** No text is extracted, so nothing inside them can be found by search — those uploads are marked *skipped* rather than sitting in the processing queue. This override is local to your instance — it is never synced to connected peers.

**Network schema layers.** When the space is in networks that send schema, the Schema tab opens with a **Network
schema layers** panel: each network in the order it applies, the arrows to change that order, and every **clash**
— a type or property two networks define differently — with the network that currently applies marked. The one
higher in the list wins; both keep syncing their records either way. **Save order** rebuilds the space's schema.
Reordering needs the Schema right at admin. The panel is not shown for a space that no network sends schema to.
To settle a clash for good, **Propose** beside a network that holds the other definition offers it the one that
applies here: that network's members vote, and once it passes it becomes that network's definition on every
member. Your own definitions are not changed. It needs the Networks right at write.

**The editor below the panel shows this space's own definitions, not what the networks supply** — what a network sends applies beneath them. A property a network supplies is marked with that network's name (*The definition from … applies*), with a **Propose** beside it. **An edit a network outranks is stored but does not take effect**, and the panel says so: *"… is saved here but not in effect: … overrides your value."* A change you proposed that is still waiting for a vote is listed too (*A change to … is waiting for a vote in …*), even after the dialog that proposed it was closed. If the panel cannot load it says so and offers **Try again**. Saving a change to a space in more than one network says what happened in each by name (*Saved in …; waiting for a vote in …*) and keeps the dialog open. If someone else changed the schema after you opened it, the save is refused with *Someone else changed this schema after you opened it* and a **Reload the schema** button; reloading drops your unsaved edits, so you are asked first.

**Schema tab:** Define what data this space accepts. A **Schema validation** bar at the very top holds the space-wide **Validation mode** and **Strict linkage** controls — these govern *every* type in the space, not the collection you happen to be viewing. Below it, the entity / edge / fact / chrono collections each list their types on the left; click one to edit its rules in a stable panel on the right (you don't lose your place editing a type or property, and several property editors can be open at once). A type row shows only the type's name; its retention and a library link show in the type's pane. A small clock after a name marks a type with records saved under an older definition of it (it carries no number, and without the right to read the space's records it is not shown). Below a collection's own types, **Not defined in this space** lists the type names only a network layer defines (*Defined by network layer …*) and those records still carry that no schema of the space defines now; they have no editor, only a history. **A type's history.** The clock-arrow icon button among the pane's actions (its tooltip and name: *History*) opens the definitions the type's records were saved under, newest first: each with when it was kept (*21 Oct 2026 to 3 Nov 2026*, *Current, since …*) and where it came from (*Edited here*, *Network layer: …*, *Fetched from a member*). Choose one to see *What changed* between it and the current definition, and **Open records** for the records saved under it; **Open records not on the current definition** opens every record of the type that is not, including those whose definition this instance cannot tell. A type with one definition says *One definition so far*; past 64 definitions the earlier ones are not listed (*Earlier definitions are not listed.*). The **?** beside the title explains it.

- **Validation mode** — *Off — writes are not checked*; *Warn — writes are stored and their violations are returned to the caller*; *Strict — writes with an undeclared property or an unsatisfied rule are refused*. In `strict` an edge saved together with its record counts: a refused edge stops the record too. **A type that declares at least one property is a closed list**: a write that *adds* a property the type does not declare is refused in `strict` and named in the warnings in `warn`; a property the record already carries is never refused, so tightening a schema does not lock the records written before it. A type that declares no property accepts any.
  > **Editing is checked too.** The record **as it will be** — yours plus the existing fields — is checked
  > before it saves, so an edit cannot save a value the same space would reject on create.
  >
  > **`strict` refuses what your edit breaks, not what was already broken.** A record can be invalid before
  > you touch it — written before you tightened the schema, imported, or synced from another brain. That is
  > reported, not refused: the problem is already saved, so blocking your edit would not fix it, it would
  > only stop you maintaining the record. An edge you add in the same edit is judged afresh, and a refused one
  > stops the whole edit rather than saving the rest.
  >
  > The message says which is which — *"the change violates…"* versus *"this record was already
  > non-compliant before your change…"* — so you are not sent looking at the wrong field. Validation is of
  > the result, so fixing the named field in any later save repairs the record.
- **Unknown top-level fields (This instance)** — a control of its own, below the Schema validation bar, because it is not
  part of the space's shared schema. It answers a top-level field a write does not take, such as a misspelt `descripton`,
  not an undeclared property of a type (the Validation control's job). *Warn — store the write, name each field*: the
  record is stored without them and the answer names them. *Refuse — refuse the write, store nothing*. **Refuse** means integrations that send extra fields
  start getting `400`. The setting applies to this instance only and is **not shared with networks**: each member of a
  network decides its own. A token without schema admin sees it disabled, with the reason beside it.
- **Strict linkage** — when on, references between items must be valid IDs of items that exist, and deletion of referenced items is blocked. That covers every link and every edge, including the far end of an edge saved together with its record, whether it points at an entity, a fact, a chrono entry or a file. Deleting a file is never blocked: the edges to it go with it. With the setting off, the same holds for a fact and a chrono entry.
- **Space rules** — under the validation bar, rules that apply to **every** type (*Apply to every type, or to the kinds a rule names*). Each has the same two boxes as a type's rule and **Applies to** checkboxes for the kinds it governs (entity, fact, edge, chrono); *with no kind ticked, the rule applies to every kind* whose record has what the rule reads (`self.title` reaches entities, facts and chrono entries, not edges). A space rule is a rule a record breaks in any type, so saving one needs the Schema right at **admin** — the right that **Validation mode** needs — and a token with only **write** sees them read-only. In a space in a network a space's rules travel with its schema, and **a member on an earlier release refuses a schema that carries rules** until it is upgraded: the save warns which members are behind.
- **Type schemas** — define per-type rules under each knowledge type (entity, fact, edge, chrono). For each named type you can set:
  - **Naming pattern** — a regex the name must match. Refused on save if it could run exponentially
    (typically a repeated group like `(,abc)*`); the message names what to change.
  - **Retention** — how long records of *this type* are kept, overriding the space-wide window on the Danger Zone tab. Leave **Delete records after** empty to inherit it; the hint names the number you would inherit. A type with a window carries a yellow **ttl** badge in the list, so what expires is visible without opening each type.
    - **Drop detail after (days)** appears for **chrono types only**. It removes the description, matched text and embedding at that point — the record stops competing in search — while its properties, title, type and dates stay queryable. Useful for telemetry that crowds out real answers but whose fields are still worth having. It must be **shorter** than the delete window, or it could never happen; the editor says so if it isn't.
    - A type **linked to the Schema Library** has no retention of its own: a library entry cannot carry a window (it would apply to every space using it). **Unlink** first, or set the window on the space-wide default instead. Saving a type *to* the library also leaves its window behind, and says so when it does.
  - **Permitted ends** — **edge types only** (an edge type here is named for the edge's *label*; the `type`
    property an edge may also carry is free text that no schema validates): which entity types may sit at each end of a link with this
    label, and whether an entity may have more than one. Two lists (**From** and **To**) plus **At most one
    edge with this label per source entity** (whatever it points at; in a strict space two writes at the same moment
    cannot both store one). A list left untouched means any entity type — unticking the last
    box returns that end to *any*, never to *none*. **The lists are not paired**: every From type combines with
    every To type, so the tab states how many combinations that is and lists them. **no type at all** is a
    pickable choice in both lists, for entities carrying no type. Breaking a rule is reported or refused
    according to the space's **Validation mode**, like every other rule here — see the Files & Schemas guide
    for what happens to links that already exist.
  - **Property schemas** — rules for each property field (type, allowed values, min/max, pattern, required, default). A property row opens as a disclosure (*Details of property …*), reachable and operable from the keyboard. Its details begin with [what a value carries](03-files-and-schemas.md#what-a-value-carries): just the value, text in several languages, or a quantity with its usual unit.
  - **Rules** — expressions a record of this type must satisfy, each with the message a record that breaks it is told
    (*Rules: N* on the type in the list, *N of M rules* in the section). **Add rule** takes a name (a lowercase letter, then
    letters, digits, `-` and `_`, at most 64 characters, not a reserved word) and gives it two boxes: **Rule (an expression
    over the record)** in a monospace box and **Message shown when the rule is broken**. A rule is an expression in CEL
    that must answer true or false. It reads the record as `self` — `self.title`, `self.type`, `self.description`,
    `self.tags` and `self.properties.NAME`, and on an edge `self.label` instead of a title — for example
    `self.properties.age >= 0` or `size(self.title) > 3`. **A rule that reads a property the record does not have does not
    apply to that record**, and dates are compared as ISO text (the box's *Field reference and examples* says the same). A
    write that breaks a rule is refused in `strict` and warned about in `warn`, with your message; a type may carry up to 50
    rules and all types together up to 10,000, a rule is at most 1000 characters and a message 300, and the patterns a rule gives `matches()` have at most 10,000 parts, every count written out (`[a-z]{3}` is three parts), and those of all types together at most 2,000,000. A change to one type is saved with all of them here, so a schema that an earlier version stored over a limit has to come under it with that save. **A rule the instance could not apply is refused when you
    save**, the footer names it, and the tab opens that type and row and puts the cursor in it. A type linked to the library
    shows the library entry's rules read-only (*From the library entry; unlink the type to edit them*), and a token without
    the Schema right at **admin** sees every rule read-only with the reason (*Changing rules needs schema admin rights on
    this space, which this token does not hold*). The space's own rules that apply to the type are listed under *Space rules
    that apply here*, read-only.
- **From Lib** — import a schema from the Schema Library. The type's pane shows it as linked, and it stays in sync with the library automatically. While linked, the type's properties are shown **read-only** so you can see what it enforces; click **Unlink** to copy the library schema inline (breaking the link) and then customise it for this space.
- **From File** — import a schema from a previously exported JSON file.
- **Save to library** (the bookmark icon) — save the current type schema to the Schema Library for reuse in other spaces.

The toolbar at the top of the tab has **five** whole-space actions. **Export JSON** / **Import JSON** download or load the entire space's type schemas as one file. **Export RDF**, beside Export JSON, saves the stored schema as an OWL ontology with SHACL shapes, in the format you choose (Turtle or JSON-LD); it needs the space's RDF names switched on (the card on the Settings tab), and says so, with a link to it, while they are off. **Import library** pulls type definitions in from the instance's Schema Library — the reverse of the button beside it. **Export to library** copies the *whole* space schema into the Schema Library in one step — one reusable entry per type, grouped under a name you choose (defaulting to the space's), so you can later apply the whole set to another space. Types already linked to the library (`From Lib`) are skipped. Save any pending edits first — it exports the last saved version.

**Check the schema** (the **Validate** section of the Schema tab) asks the server how the schema *as it stands, including edits you have not saved*, judges a record or the data already stored — so a rule can be tried before it is saved. **One pasted record** takes a sample as JSON (*Sample record as JSON*: `kind` — `entity`, `edge`, `fact` or `chrono` — and `record`, the record as it is stored, for example `{"kind":"entity","record":{"name":"Ada","type":"person","properties":{"age":12}}}`) and answers on the spot; **Stored data** checks the records the space holds, a page at a time: *Checked N of M records*, then **Check the next page** until it is finished. A page stops as soon as it holds its violating records (or the answer is as large as one page may be), so N grows page by page and reaches M when the check ends; M is the number of records the space held when the check started, so a space that is written to while you page can run past 100%. Each row carries an outcome word — **Violated**, **Could not be evaluated**, **Too large to check**, **Not declared** (a property key the type does not declare) — or **Matches**, and *All good: every record checked satisfies the schema* appears only when the check is complete: while it is not, *nothing found so far does not mean nothing is wrong*. The stored value of a property that broke the schema is shown only if your token may read the space's records (the Knowledge right at read); without it the rows say what broke and not the value. **Trying a rule needs the right to save it.** Either check — a pasted record or the stored data — is judged against the schema as it stands in the panel; if the rules in it differ from the stored ones — a new rule, a changed one, or one removed, in the space's rules or any type's — the check is refused unless your token holds Schema at admin (the right to save a rule), and the message names each rule and what it needs. With the stored rules, or edits that leave the rules as they are (the properties, the enforcement mode, the descriptions), a token with Schema at read can still run either check. The same check is on the API (`POST /api/spaces/:id/validate-schema`) and to an assistant as `schema_validate`. Two things are there and not yet in this tab: checking each stored record against the schema it was written under rather than the current one (`against: stamp`), and the list of every schema version a space has used and what changed between any two of them (`GET /api/spaces/:id/schema-versions`, or `space_schema_versions` to an assistant); a type's own history is in the tab (above).

#### Converting records

**Renaming a property.** The pencil beside a property's name (*Rename this property*) renames it. The row then says *was company* (the old name) until you save, and a type you rename says it in the same way. A rename changes the schema only: the records you already have still hold the property under its old name until they are converted, which is what the rest of this section is about. A rule that still reads the old name is not rewritten for you: the dialog below warns about it, and you edit the rule.

**What Save asks.** When you press **Save changes** and a type you renamed or changed holds records, the dialog **Save and convert records** opens instead of saving at once. It counts the records of each changed type and says what would happen to them: *640 records of person: 41 will only be stamped, 599 will be rewritten.* **Stamped** means the record is marked as already matching the new schema and nothing in it changes. **Rewritten** means the app edits the record to match, and that is a real edit: the record moves to the top of lists sorted by change date, it travels to every peer on the next sync, and changing the schema back does not undo it. The counts say what the steps change, not whether a record fits the new schema: a record that no step changes but that breaks the new schema is counted as only stamped, stays unconverted and is listed in Review instead, which the dialog says under the counts. A type with no records is not asked about: the popup's footer says *No records of … yet, so there is nothing to convert* before you press Save, and Save only changes the schema.

**The two choices, and the steps.** **Convert the records now** saves the schema and then edits the records that need it (press **Save and convert**); **Save only, convert later** saves the schema and leaves the records in their old shape, marked as on an older version until you press **Convert records** on the type (press **Save**). Without the admin right of the space the first choice is locked, with its reason, and only the second is offered. The bar *N steps will be applied, in this order: type first, then properties* lists what the conversion does; a step is one change applied to every record of the type. **Edit steps** opens the editor: **Rename the type** and **Rename a property** (both proposed from your renames), **Map a value** (a value you removed from a property's list of allowed values stays in that list, struck, until you save, with a button to put it back, and needs a new value before you can convert) and **Split by a condition** (records of one type go to other types by conditions written like a rule; the first true one decides, and *Add a new type...* makes a target that does not exist yet, as a copy of the type being split). **Add a step** adds one. A split says *counted as it runs*: how many records go to each type is known only while the conversion runs.

**What a run shows.** After **Save and convert** the popup stays open on the Schema tab with the first converted type selected, and the dialog *Schema saved. Converting records* shows each type's progress: a bar with *X of Y records checked* and a line such as *599 rewritten, 41 only stamped, 4 could not be converted, 12 left* (only the parts that are not zero). You can close it: the conversion keeps running, and the type's pane says *Schema saved. Converting the records of this type: 400 of 640 checked*, then *Schema saved. Conversion finished.* and how many records could not be converted. **Open Review (4)** takes you to the Unconverted list in Review. A record that could not be written yet is tried again by itself. If this instance refused some of the steps, the dialog says how many, that the records that needed them were left unchanged and are listed in Review as *The steps were refused here*; correct the steps, then press **Convert records** on the type. A type with no records says *The schema is saved. There were no records of this type* in the dialog, and *Schema saved. There were no records of this type to convert.* in the pane.

**Convert records, on the type.** The labelled **Convert records** button in the type's header, after History, converts a type's records whenever you like and does not change the schema: it opens *Convert records of person*, says how many records are checked (records that already fit are only stamped, and a record is rewritten only if a step you add changes it) and starts on **Convert records**; the dialog then shows the run as after **Save and convert**, titled *Converting records*, and the pane says *Converting the records of this type: 400 of 640 checked*, then *Conversion finished.* (no schema was saved). It is greyed, with its reason under the header, without the admin right of the space (*Converting rewrites records on every peer, so it needs the admin right of this space.*) and while the type is new or renamed and not saved yet (*Save the schema first*). When records wait on an older version of the type, the header says *12 records of person are on an older version of this schema. They were not converted when it changed. Use Convert records above.*, the button is outlined in green, and the clock in the type list marks the type; a conversion already running for the space refuses a second one until it ends.

**In a network.** A space that is in a network does not change on Save: the change goes to a vote, so the dialog is *Submit the change with record conversion*, the choices are **Convert after the vote** and **Save only, convert later**, and the buttons say **Submit with conversion** or **Submit for vote**. The steps travel with the vote. *Submitted for a vote* then says nothing has been changed or converted yet and offers **Open Networks**, and the type's pane says *Waiting for the vote in Acme team. Nothing has been changed or converted yet.* with what this instance would convert if it passes. If the vote passes, every member converts the records it holds after one sync with its peers, and its type pane says *Schema changed by the vote.* with the run's progress, then whether steps were refused on that instance; **Show the conversion** beside any run's note opens the run with its counts and each refused step's reason; if it is vetoed or expires, nothing changes anywhere. In **Settings → Networks** the open vote shows the steps and this instance's own record counts (see [Voting](04d-networks.md#voting)).

**Duplicates tab:** The fourth tab. It decides what this space does when the background scanner finds two records that look like the same thing.

With no rules, a likely duplicate is simply **flagged for review** and waits for you on the Duplicates
page. A rule raises that: give it a **minimum score** and an **action**, and any pair scoring at or above
it gets that action instead.

| Action | What happens |
|---|---|
| **Flag for review** | The default. The pair waits for a person |
| **Notify (webhook)** | Posts to your webhook subscriptions, or to a URL you override here |
| **Auto-merge (entities)** | **Merges the pair unattended and permanently.** Entities only |

Auto-merge asks you to confirm when you switch it on, and it is worth reading: one record of every
matching pair is absorbed with no review. **Merge survivor** decides which one is kept — older by default,
or newer.

**Evaluate rules in real time (on insert)** is off by default and is the setting most worth understanding.
Left off, rules run only during the scheduled scan. Switched on, they also run the moment a record is
written — **including bulk inserts**, so an import of ten thousand records evaluates ten thousand times.
Turn it on when duplicates must not exist even briefly; leave it off when writes come in batches.

Rules are evaluated highest-threshold first, and these settings are local: they apply at once and are
never put to a network vote.

**Danger Zone tab:** Set the space-wide retention window, rebuild search indexes, rename the space ID, wipe all data, or delete the space entirely. It also holds **Backfill missing embeddings**, which is what you press after turning **Do not embed records in this space** off: suppression leaves records unembedded and nothing revisits them, so search stays blind to whatever was written while it was on. It queues a job per record with no vector or with text that changed since its vector was made, counts each record once, and reports how many it found — bounded, so a large space may say there are more left and you run it again. Not the same as **Rebuild search indexes**, which rebuilds the index over vectors you already have. Integrators: `POST /api/spaces/:id/reembed` (MCP `space_reembed`, also served by the generic tool door as `POST /api/space_reembed`). The **Backfill missing embeddings** button stays enabled while **Do not embed records in this space** is on, because a record whose text is older than its content is still brought up to date: the job writes its searchable text and calls no model, and a line beside the button says so. When it finishes, the result lists how many records were queued, how many of those had searchable text older than their content, how many are still owed past the limit, and how many were left alone because their embedding is off (by the record, its type, the space, or the file it came from) and their text is current. The same lines are read out by a screen reader.

**Retention** is the space-wide default: **Delete records after (days)**, as **five fields** — Entities, Facts, Edges, Chrono, Files — each applying to records of that kind with no TTL of their own and no window on their type. Five, not one, because a `tickets` space keeps ticket entities for a year and their status-change chrono entries for a month; **Files** gets its own because uploads share this setting and have no type for the Schema tab to reach.

**Expired records are removed by a sweep that runs every 5 minutes, and a large backlog clears over several runs.** Each run deletes up to **500** expired records per collection, so shortening a window over a space with thousands of due records, or importing an old backup, does not empty it at once; the rest go on the following runs. A record the sweep **cannot delete** (the database refused it, or timed out) is skipped for that run and reported in the Server Log with a count and its first few ids — see *A retention sweep that cannot delete a record skips it and reports how many* in [Storage, data and audit](05-storage-data-and-audit.md) — and it does not hold back the expired records behind it. A collection that keeps failing is logged and counted (`ythril_housekeeping_records_failed_total`) rather than retried until the run ends, and is tried again on the next run. One space failing or hanging does not stop the sweep of the other spaces.

> **In a space that syncs, every instance applies its own windows — and a deletion travels.** Each instance works out an expiry from the fields above for every record it holds, including records that arrived from a peer or an import: a record that has no expiry here yet is given **this** instance's window, **counted from when the record was created**, not from when it arrived. So a record older than your window arrives already due, and the retention sweep removes it (a backlog over the sweep's per-run limit, above, takes several runs). **That removal is a normal delete, and its tombstone is passed on to peers** — and a peer applies a tombstone to the records its issuer AUTHORED and, on a pub/sub network or a tree, to the records that issuer *delivered* to it from above, whoever wrote them. So on a synced space, the shortest window any member has decides how long an old record lives on that member; when the record's author is the one with the short window, its sweep deletes the record on every peer; and **on a pub/sub network or a tree, a publisher's (or parent's) sweep deletes, on every instance below it, the records it relayed from others too**. Records you wrote yourself are never removed by your publisher's sweep. An instance keeping tickets for a year loses the year-old tickets written by a peer that keeps them for a week, as soon as that peer's sweep reaches them. Give every member of a network the same windows if they must keep the same records. A record's expiry is set once, when the record is created (from its own TTL, else its type's window, else the space window above) or when a record that arrived from a peer is stamped here, **counted from its own creation time** with this space's window. After that **a plain edit never re-slides an expiry**: neither a peer's later edit nor a local one restarts the clock. The only things that move an existing expiry are an explicit TTL on the write (`ttlDays`; `0` clears it), and, for a record that has none yet, a window that now applies to it. So **shortening a window does not reach records that already carry an expiry**: set `ttlDays` on them, or give their type its own window, which the sweep applies to records that have no expiry yet. An **import** is a restore: it keeps the expiry the backup recorded and gives this instance's window to a record the backup recorded none for, and never the expiry of the record it overwrites. A backup expiry that is not a real instant with an explicit time zone (a number, a zone-less or impossible date) is not kept; the record gets this instance's window as an unstamped one does.
>
> **The sweep repairs expiries an earlier import stored in a form it could not read.** Before the import checked them, a backup's expiry could be stored as text, a number or an object, and such a record is invisible to the sweep and never expires. Each run reads a bounded page of them per space and collection and rewrites each as the instant it names, or, where it names none, from the record's own creation time with this instance's window; where no window applies, or the record has no creation time to count from, the unreadable expiry is removed and the record has none, as an unstamped one; a record whose expiry then falls in the past is deleted by the next run, like any expired record, and on a synced space that deletion travels. A collection with nothing to repair is not asked again until the next import into the space. Upgrading from before 4.0: records a peer's window already deleted are not restored.

Below the fields, any type that *does* have its own window is listed read-only — that list is where you see what actually overrides these numbers, and it is edited on the type, in the **Schema** tab.

**Rebuild search indexes** is the repair for *search misses records older than a few minutes* — a space whose vector indexes are missing, were destroyed or refuse to answer. Until the indexes are rebuilt, a search in the web app can leave out older records, and it does not tell you so; apps and agents that use the API are told, through `index_not_ready` (missing or still building) or `index_unavailable` (refusing) in the answer's `degraded` list, and the server log names a refusing index once every ten minutes. Rebuilding re-creates the indexes from your existing content; results can miss older records until it finishes, and nothing is deleted. Reindexing is not a substitute: it re-embeds content against the current model and cannot recreate a missing index. Requires an admin token (and TOTP when MFA is on). The same rebuild is also available per space directly from the **vector-index table** under Settings → Media Processing → Tools — the one place the drift (recorded *ready* vs. a database with no index) is actually visible — behind the same confirmation.

> **A space can be *Waiting for search service*, and that clears by itself.** The search service (`mongot`, next to the database) can start after Ythril does. Until it answers, a space shows *Waiting for search service* with a still dot instead of the spinning *Preparing indexes*, because nothing is being built: semantic search is simply not there yet. The page keeps checking (about every 30 seconds while every such space is only waiting, every few seconds while a real build runs, and not while the tab is hidden), the badge changes when the service is back, and Ythril builds every missing index on its own. Use **Rebuild search indexes** only if the state never goes away. *Index build failed* now means a build that really failed or ran out of time, and **Rebuild search indexes** is the repair for it.
>
> **An empty collection has no search index, and that is healthy.** A search index exists only while its collection holds something: it is built when the first record of that kind arrives and removed a minute after the last one is deleted, because every index costs the database work on every write whether or not it can return anything. A new space therefore starts with none and still reads *Ready*, and its first entity is findable straight away while the index for it builds. **Rebuild search indexes** rebuilds only the collections that hold records.
>
> **Optional indexes do not count towards those states.** The face gallery is built when face recognition is enabled and is not part of what search needs, so a space with every search index in place reads as *Ready* even when the gallery is absent — including when face recognition is on with no model configured. A missing gallery is still reported, but not as the space failing.

The other three are guarded: because renaming changes the space ID (which breaks existing token and MCP references to it), **Rename** — like Wipe and Delete — asks you to type the current space ID to confirm.

Each space row carries only a gear/configure (⚙) button — there is no pencil icon. Rebuilding indexes, renaming, wiping, and deleting all live inside the space's settings panel, on the **Danger Zone** tab.

### After the 6.0 upgrade: what became of the read-across spaces

Before 6.0 an administrator could make a space that read several others on behalf of everyone who could see it. 6.0 replaces that with a **personal view**, which belongs to one token (see *Personal views* in the Brain chapter). At the upgrade each such space became a personal view of **every instance-admin token that was live then**, under the same name. Where no admin token was live, the definition waits to be claimed.

Only an instance administrator sees what follows. The notice on the Brain page appears while old ids are still reserved; the panel on this page is always there for an administrator, and says *Nothing to report* when there is nothing to do.

- **A notice on the Brain page** says how many old ids are still reserved and names them. **Spaces** takes you here; **Dismiss** hides it until the set of ids changes.
- **A panel above the space list, *Personal views after the upgrade*,** reports what the upgrade did: how many views it made, the networks that lost a space id (their peers see this instance as having left that network space), views waiting for an owner, and views whose owner is gone (counted by kind of owner, never named).
- **Claim** beside a waiting view gives it to you as your own personal view.
- **Purge** beside a reserved id deletes any records still stored under that id and releases the id so a new space can take it. It cannot be undone. The dialog asks you to type the id, and warns that users whose sign-in claim from your identity provider still names it will reach a space created under it.

Until it is purged, the old id is not an ordinary space and cannot be created again. Anyone who asks for it, on any page or through the API, is told that the id belonged to a space that is now personal views, and to ask the instance administrator.

A pre-6.0 read-across space that sat in a network **left that network space** at the upgrade. Your database backups do not hold personal views, because views live in `config.json`: restore `config.json` to get them back. The upgrade keeps `config.json.pre-6.0` beside it.

### Renaming a space

Open the space's settings panel and go to the **Danger Zone** tab to rename its ID. All data, files, token scopes, and network sync mappings are updated automatically. An agent
administering the space can do the same over MCP with the `space_rename` tool.

A space in a network keeps syncing under the name the network knows it by, so members that joined before the rename see no change. A name another space already syncs under, in any network this instance belongs to, is refused before anything moves — the message names that space and the network; pick another name.

While the instance is being restored from a backup or copied to another database, a rename is refused at once and nothing moves (`409`, `space_being_restored` or `space_being_migrated`; the Danger Zone tab already holds the form while an act stands). Rename again once the restore or migration has completed. The same holds for the MCP `space_rename` tool.

**A name that belongs to a space you deleted a moment ago can be refused for a few seconds** (`503`, `space_still_being_removed`): the old space's search indexes are still being removed, and the new space would lose its own to that. Nothing moved; rename again in a few seconds. Creating a space under such an id answers the same, in the same words.

**A rename that meets a database outage says so and can be repeated.** The answer is `503`, *database unavailable, try again*, and it never claims that the name is taken or that the space does not exist. A rename the database refused part-way moves back what it had moved, so the space stands whole under its old name; repeat the same rename once the database answers again. A rename that was refused and moved back everything is over; nothing is queued and the space takes writes again. If the move back is refused too, the server log names what stays under the new name, the space stays closed to writes, and repeating the same rename finishes it. Until then the space cannot be wiped, and no backup can be restored. The same holds for the MCP `space_rename` tool.

### Deleting a space

In the space's settings panel, open the **Danger Zone** tab and click **Delete space permanently**. You will be asked to type the space ID to confirm, and the dialog first says what will happen: it takes effect at once here and on the network when your own yes carries it, it opens a vote in the network when it does not, or it applies here only when no network holds the space.

What the delete came to is shown in a status box on the tab, not in a pop-up that disappears:

- **A vote is open.** Nothing has changed yet; the networks that vote decide, and **Settings → Networks** shows the state.
- **Accepted but not finished here.** The box shows the change as still owed, its state, how many attempts it has had and when the next try is (as a time ahead, never as a time in the past). The server retries it by itself; the tab checks every few seconds and closes by itself when the delete ends.
- **Deleted from the network, but kept here.** Another network the space belongs to still holds it, so it stays in your list.
- **Failed.** The error line says whether the change is retried automatically.

The buttons stay available while a change is owed: pressing **Delete** or **Wipe** again joins the change and runs it again now. A space cannot be renamed until its owed deletion or wipe has ended. Only an instance administrator sees what is owed; for anyone else the box stays empty, which means unknown, not "nothing owed".

A deleted space is also taken out of every personal view that listed it, so a space created later under the same id does not silently rejoin one.

A deleted space is also taken out of every token: its row in the token's rights and its place in the token's space administration go, in the same step that removes the space. A token that reached only that space keeps an empty list and reaches no space; it is never widened to all of them. A space created later under the same id is reached only by tokens given rights to it afterwards. Renaming a space moves its rows and its space administration to the new id instead.

### Wiping a space

In the **Danger Zone** tab, click **Wipe all data**. A confirmation dialog shows how many items are in each collection and asks you to type the space ID before you proceed. The space itself (its settings, label, schema) is kept — only the data inside it is removed. A wipe is reported in the same status box as a delete (vote open, owed and retried, finished). When the space is a subscriber's copy of a publisher's, the box adds that it **refills from the publisher at the next sync**: the wipe did not empty it for good.

### Keeping a record of deleted files

Deleting a file removes its bytes and, by default, its record too. The **`softDeleteFileMeta`** setting keeps the record instead, flagged as deleted, as an audit trail. It is a top-level key of `config.json` (default `false`); there is no control for it in the app, and the file's own bytes and everything made from them (its text, thumbnails, search entries) are removed either way. **With the setting off, a deleted file still leaves a small marker for a while**: its path and when it was deleted, nothing else (no description, tags or hash), so an app that mirrors your files through the file change feed learns the file is gone. A moved file leaves one at its old path too. Markers are kept for **`fileChangeFeedWindowDays`** days (a top-level key of `config.json`, default `30`, `0` to remove them at the next retention sweep) and then removed; an app that has not looked since then lists the space again from the start.

**The kept record belongs to this instance alone.** It is not shown in the file list or counted in a space's file totals, and it is never sent to a peer or counted when instances compare their data, so keeping records never makes two synced instances look different. A restore from an export brings the flag back with the record. Writing the same path again, here or through a file a peer delivers, makes it a live file again and clears the flag. Moving or renaming another file onto that path ends the kept record too: it is removed, and the moved file's own record stands in its place.

**A deleted file does not come back as an answer.** The kept record is not a search result — not by meaning and not by
word — nor named as a near-duplicate of something you save or as one side of a contradiction; nothing you draw a connection from or to can point at it, and it cannot be edited: asking for it by path gets
the same "not found" a path that never existed gets. **Where you CAN read it is Brain → Query**, the panel where you
write a condition instead of a search: ask the Files collection for records with a `deletedAt`, and you get what was
deleted and when. That is deliberate — it is the one place the record is readable, and keeping it readable nowhere
would make an audit trail you cannot audit.

**The kept record is removed once your Files window has passed since the DELETION.** It is kept on the file's own
clock while it is a file, and on the deletion's clock afterwards: the retention sweep removes a kept record when
**Files** days have passed since you deleted it, not since the file expired. That distinction is what keeps the record
worth having — a file deleted *because* its window ran out would otherwise have its record removed by the very next
sweep, minutes later. **With no Files window set, a kept record is never removed**: there is nothing to count from, and
you asked for a record of deleted files.

**What the kept record holds, and what it does not.** It keeps the path, who wrote it, when it was created, when it was
deleted, your tags and properties, and a description a person wrote. Everything the file's own bytes produced is
removed with them: the search entry, the text a search matched, the document's opening prose, the content fingerprint
and the processing state, and a description the instance generated rather than a person. Records kept by an older
version are brought in line once, in the background, the first few times the sweep runs after the upgrade.

**Each instance follows its own setting.** A peer learns of a deletion from the removal notice, and applies it by *its* `softDeleteFileMeta`, whatever yours is: an instance with the setting on keeps a flagged record of a file a peer deleted, one with it off removes the record. The audit trail therefore exists exactly on the instances that switched it on.
