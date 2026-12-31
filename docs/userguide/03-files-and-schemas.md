# Files, Conflicts and the Schema Library

> Part of the [Ythril User Guide](../userguide.md).

## Files, Conflicts and the Schema Library

## Files

> Files is a **tab inside Brain**, not a separate page. Open Brain and click the **Files** tab.

The file manager lets you upload, download, organise, and preview files within each space.

**Uploading:** Click **↑ Upload** in the toolbar, or drag and drop files directly onto the file list. Large files are uploaded in chunks automatically. A file shows as **Done** once the server has stored all of it. One that it did not store shows in red with what went wrong; press **Retry** to send it again.

**Stored encrypted when the server has a master secret.** Nothing about uploading or downloading changes; a file
that cannot be decrypted fails its download with a message naming it instead of opening as garbage. See
[Uploaded files are encrypted at rest](05-storage-data-and-audit.md#uploaded-files-are-encrypted-at-rest).

**Uploading over a file that already exists asks first.** *New in 2.2.* A file with the same name in the
same folder is **replaced**, and everything derived from the old one is removed and rebuilt: conversion
chunks, extracted images, and any description generated from them. The dialog names all of that, because
what you need to weigh is that the derived records disappear — not that some bytes change.

You are asked **once for a whole batch**, not once per file: a drop of twenty files where three collide is
one question. **Cancel is the default**, and Replace is styled as destructive. There is no undo.

**Uploading the very same image, audio or video again is free.** If the file you upload is byte-for-byte the
one already there and Ythril finished analysing it, the analysis is kept instead of being redone. Looking at a
picture or transcribing a recording is the slowest, most power-hungry thing the server does, and repeating it on
unchanged content could only produce the same description it already has.

Anything less than certain is analysed again, so nothing gets skipped by accident: a file whose contents changed
at all, one whose analysis failed, was still running, or was never done, and every file uploaded before this
release. **Re-uploading is still how you retry a failed analysis.** To have a file looked at again after it
succeeded, delete it and upload it again.

**A file replaced with other bytes starts over.** A few seconds after the last write to that path, it is analysed
again from the beginning, and an analysis still running for the old bytes stops and writes nothing more. The file's
own entry stops matching the old file at once, with the upload: a description Ythril made from it, its excerpt and its search
text go (a description you wrote stays), and the new analysis writes new ones. The old faces and passages stop turning
up in search as soon as the new analysis starts, or at once when the new file is not analysed (it is too large, or that
kind of analysis is switched off). If Ythril cannot queue the new analysis, the file shows
*Failed* with the reason instead of *Pending*; upload it again. A **Retry** is a whole new run too, and is refused while Ythril is working on the file.

**Actions per row:**

| Action | How |
|--------|-----|
| Preview | Click the file name or the 👁 icon |
| Download | Click the ↓ icon |
| Rename | Click the pencil icon (tooltip **Rename**), type the new name and press **Save** |
| Move | Rename with a path: `archive/b.txt` moves the file into the folder `archive` of the open folder, `../b.txt` into the folder above |
| Delete | Click ✕ and confirm |

**A file has one name, however it was spelled.** An accented name typed or sent in its decomposed form (as some
macOS apps do), a doubled slash (`docs//a.txt`) or a `./` is stored, listed and synced under one canonical name, so
two spellings never become two files. A name in any script — `日本.txt`, an emoji — downloads and previews under its
real name. Moving or renaming a document carries everything made from it, including work still queued for it, and queues the file to be
embedded again under its new name, since its place in search depends on its path. The graph's edges to a file follow it when it moves,
and go with it when it is deleted; an edge that another instance in a network wrote stays after a delete. Moving or deleting
a folder has no size limit: it covers every file under it, however many, and takes time in proportion to what the folder holds,
and one that is interrupted is finished later (*An interrupted rename finishes on its own*, below).

**A rename, delete or new folder that fails says so, and says why when the server says why — it never reports success.**
A name a file blocks (one inside a file) says *'the path' can't be used here: a file is in the way, or the destination is
the item itself or inside it*. **A rename never replaces anything:** onto a name that already holds a file, a folder or a
file's record it says *Something already exists at 'the path', so nothing was moved. A move never replaces anything: delete
what is there first (that deletes it on every instance it is replicated to), or choose another name*. Deleting what is
there is the way to replace it, and it is deleted everywhere the file is replicated, so look at it first. A rename the
server could not finish because another file's records hold a name the moved file's records need says *The file was
moved, but 'the path' is held by the records of another file, 'the other file', so its details have not followed. The server
keeps retrying the move. Delete that file and repeat the move to finish it*; the row leaves the rename box and the list
reloads once, so the file shows under its new name, without its status and tags, until the move is finished. A rename or
delete the server could not record says *Nothing was changed: the server could not record this action*, and a failure of
the server's own file storage says so and points the administrator to the server log; a failure that is the server's own
ends with a request id to quote when reporting it. **A message that tells you what to do stays on screen until you
dismiss it** (a name taken, a file in the way, a move held by another file, an action the server could not record, a
storage failure); the others disappear on their own. **A folder delete always asks you to confirm in the page's own
dialog**, and the page sends that confirmation itself: *Deleting a folder needs confirmation* is the answer an API or MCP
call gets without `confirm: true`. This page meets it only when a row that was a file when the list loaded has become a
folder since (a stale row): nothing is deleted, the list reloads, and the message says the entry is now a folder. The root folder of a space cannot be deleted at all. Except
for the half-done rename, all of these change nothing: the file is still there under its old name and trying again is safe. An answer the
page has no words for shows the server's own sentence, and one with none shows *Failed to rename file.*, *Failed to
delete file.* or *Failed to create folder.*, or the same about a folder. Each of these messages begins with the name of the file or folder it is
about.

**Renaming only the capitals** (`a.txt` to `A.txt`, or `Docs/a.txt` to `docs/a.txt`) is never *Something already exists*: on a
file system that ignores case it is the same file under a new spelling and succeeds, record included, and on one that does
not it is an ordinary rename.

**A move the server is finishing is not a failure.** When the file has moved and the server is completing the rest of the
rename itself, the page says *The file was moved and the server is finishing the move. This list reloads once, after a
short wait.* in an information message, leaves the rename box, and reloads the list once, after the few seconds the
server asks for (a few when it names none), so the row usually appears under its new name without you refreshing. If it
does not, the move is still being finished: refresh later. Nothing needs doing; the details are in *An interrupted rename
finishes on its own*, below.

**An interrupted rename finishes on its own.** When a database outage or a restart stops a rename after the file itself
moved, the list may briefly show the file under its new name without its status and tags while its metadata is not
finished. Nothing needs doing: Ythril finishes the rename in the background, with the retention sweep, and the status
and tags appear under the new name; repeating the rename finishes it too, and a repeat that says the file is not found
can mean it was already finished. A move the sweep keeps failing to finish is counted in `ythril_file_moves_stranded`
and named in the server log (see [Storage, data and audit](05-storage-data-and-audit.md#settings--audit-log)), and is
for the administrator, who can repeat it through the API (`PATCH /api/files/:spaceId?path=…`) or the MCP `move_file`
tool. This page cannot repeat it for you, because it no longer has a row for the old path. A delete that stopped after
the file itself was removed is completed the same way: repeat it through the API (`DELETE /api/files/:spaceId?path=…`)
or the MCP `delete_file` tool; a delete of a folder is repeated with `confirm: true` (`{ "confirm": true }` in the request
body of the API call, the `confirm` parameter of the tool), which finds what the first one left. Without it a folder is
refused and nothing is deleted. An MCP token with write access to files can delete a folder this way, as the API can.

**A file whose bytes were removed outside Ythril while its metadata stayed has no row here** — the list is read
from disk — and the **Files** count leaves it out too: it is counted apart, as *awaiting bytes* (`filesAwaitingBytes` in the space's stats), which the Brain page's **Files** tab and a view's Overview show beside the count (*+2 awaiting bytes*, with what it means on hover) and the space's Danger Zone lists as **Files awaiting bytes**, each only while there are some. You can still delete it through the API
(`DELETE /api/files/:spaceId?path=…`) or the MCP `delete_file` tool: the delete is completed, and synced peers are
told to remove their copy too (which ones apply it is explained next).

**You do not have to delete it: Ythril removes the record itself, on this instance only, after waiting.** A background sweep ([what it checks and what it never touches](05-storage-data-and-audit.md#settings--audit-log)) notes the day a file's bytes were first found missing and removes the record once the wait is over and the network has had its say. The wait is **1 day**, **30 days** for a record that never had a content hash (its bytes were still arriving) and **30 days** for every file of a space that was just restored or imported. It also needs every peer this instance receives the space from to have finished a file sync since the bytes were noticed, without naming the file and without a path it could not look at; **30 days** after the bytes were noticed, that wait for peers is dropped, the others are not. Nothing is removed while a move of the file is owed, a deletion of it is in flight, the space is not taking writes, a chunked upload of it is open, or when most of the space's files (or all the files under one top-level folder) are missing at once, which looks like a disk that is not mounted. The removal is this instance's alone: it leaves no deletion notice for peers, fires no webhook, and the change feed reports the path as `{ deleted: true, reason: 'bytes_lost' }`. A peer that still holds the file sends its bytes back and the record returns; links to the file stay. A **delete you make yourself** is unchanged and keeps its deletion notice.

**Deleting a file twice is not a second success.** Where the instance keeps a deleted file's record for audit
([Keeping a record of deleted files](04-settings.md#keeping-a-record-of-deleted-files)), that
record stays, flagged as deleted: it is this instance's own, so it is not listed, is never sent to peers, and
is not counted when instances compare their data. A second delete of the same path, or a delete naming one of a file's pieces (a
chunk of a document or a face found in a picture) rather than the file, answers **404 not found** on the API and as
an error from the MCP `delete_file` tool: nothing is deleted again, no second removal notice goes to synced peers
and no second `file.deleted` webhook fires. So after a delete that timed out, a **404** on the retry can mean the
first one did complete; check the file list before deleting again. **Deleting a folder sends one `file.deleted` webhook for each
file that was in it** (never one for the pieces made from a file, or for a record an earlier delete had flagged), each at most once,
and the Files page of another browser hears each one; a webhook endpoint that cannot keep up with a large folder is described in
[Webhooks](../integration-guide/14-duplicates-and-webhooks.md#delivery-guarantees).

**Which peers delete their copy when you delete a file.** Deleting a file, or moving it, tells synced peers, and a peer applies the notice only where the rule allows it: every peer that holds **a copy your instance wrote** deletes it, and on a **pub/sub network or a tree** everything *below* you does as well, including a file you only relayed from above. A file **another instance wrote**, deleted here on a club, closed or democratic network, is removed on your instance alone: the other peers keep it, and it stays gone here until the instance that wrote it changes the file again. A peer applies the notice to the version you deleted, so a file someone uploaded again to that path since is kept, and it removes the file's text, thumbnails and search entries with it. A file moved back to a path it left, or onto a path a deleted file had, reaches every peer. A peer that has no one below it applies the deletion and does not keep the file's name afterwards.

**What a file's derived data does when the file is deleted.** Everything Ythril made from a file goes with it: the text it extracted, the images it pulled out of a document, and the captions, faces and search entries of those images — however many steps removed from the file they are — and the embedding work still queued for any of them, so none of it stays listed as waiting or failed. Each instance makes its own text and images from a file, by its own settings, and they never travel to a peer (see below), so a peer removes its own pieces when it applies the deletion; pieces an older peer delivered before this release are retired by the next retention pass. So no peer restores a deleted file or anything made from it. **The links the file had** to people, facts and chrono entries that this instance made go with it too, so a file written again at the same path does not inherit them; a link made by another instance stays with that instance until it removes it. A file written again at the same path with other bytes is a new file: it is converted afresh, and the pieces made from the old bytes are removed when the new conversion starts, or at once when the new file is not converted. **Work running for the file at that moment writes nothing afterwards**, whether the file is deleted, moved, replaced by other bytes or its space wiped, with one exception: the person a face run recognises is linked to the file in a separate write made just after the run checks it still belongs there, so a file deleted and uploaded again at the same path in that instant can receive the link. Pieces an earlier version left behind in that situation are removed by a repair that runs in the background, a few at a time, after the upgrade ([what it removes and what it never touches](05-storage-data-and-audit.md#settings--audit-log)): until it reaches them they do not show in the file list, a leftover face can still turn up in a picture search, and one can attach to a file uploaded again at the same path.

**A file a peer delivers is processed by your own settings, and the pieces are yours.** When a synced peer sends you a file — pushed to you, or fetched by your own sync — Ythril converts, chunks and analyses it the way it would an upload to this instance: the document mode, the models and, where you have confirmed an external one, the external assist model are your own, and a new version of the file replaces the passages of the old one. The converted text and extracted images are **not** sent to or from peers: a space with document conversion switched off holds no converted text of a file it was given, however the sender's instance is set up. After an upgrade, files a peer delivered earlier and your instance never converted are picked up by later sync cycles, a few at a time, so expect some conversion work (and external-model use, if you have confirmed one) for a while. A file that arrives from a peer is listed after the page is refreshed; the Files page does not move on its own for a change you did not make here.

**New folder:** Click **New folder** in the toolbar. A name that is already a file, or a path that runs through a file,
creates nothing and shows the server's own sentence naming what is in the way (*Failed to create folder.* only when the server gave none); a folder that already exists is not an error.

**Navigation:** A breadcrumb bar (`root / docs / guides`) at the top lets you jump to any parent directory. The **tree sidebar** (toggle with **Show tree** / **Hide tree**) provides a full directory view; with the keyboard, Up and Down move through the folders, Right opens a closed folder (and then steps into it), Left closes an open one (and then steps to its parent), and Enter or Space opens the folder in the list.

**Folder sizes:** the Size column shows a folder's **total content size** — the sum of every file inside it (recursively), not just files. An empty folder shows `0 B`.

**Status & tags:** each file row also shows its **embedding status** (a pill: *Embedded*, *Embedding*, *Partial*, *Failed*, *Skipped*…) and its **tags**, pulled from the file's metadata — so a space's file-processing state is visible right in the list. (This is the file manager and the *File Meta* tab coming together into one view.)

**What the pills mean, and the two that are easy to misread:**

| pill | what happened |
|---|---|
| *Embedded* | fully indexed; the file is findable by meaning |
| *Embedding* | work in progress — a stage bar replaces the pill while it runs (below) |
| *Partial* | **some of it is findable and some is not.** A long recording whose transcription failed for a few of its pieces, a document where some pages did not convert, or a document whose passages the embedder refused (those passages are still found by their words). The file stays retry-eligible, so **Retry** is worth pressing: it converts the file again, and a document's passages are then split to the size the embedder accepts |
| *Failed* | nothing was indexed and the reason was not a refusal — most often a file whose stored bytes could not be read. Retrying reads the same bytes, so a *Failed* file usually needs the cause fixed first |
| *Skipped* | **nothing was indexed because Ythril declined, not because anything broke.** Either the file is larger than the instance's size limit, or this kind of media is switched **Off** for the space (Settings → Media Processing). The file itself is stored and downloadable either way — only the indexing was skipped. A file that replaced an earlier one and is skipped loses the earlier one's description, faces and text at once |

**While a file is being processed**, the Status column shows a **stage bar** instead of the pill: a segment
per stage of *that file's own route* — a PDF might run render → VLM → repair, an audio file transcribe →
embed, a video transcribe → caption → embed — with
the current stage filling as its pages land and a `12 / 40` count where the work is countable. It replaces a
generic "Embedding" that looked the same for every file and every stage. If the worker stops reporting for
longer than the stall timeout the bar turns amber and says **stalled**, so a wedged job no longer looks like
a working one. The moment the file finishes, the row goes back to its status pill.

If **nothing** will run, it says so and why: the file's type is switched off for this space, or the file is
larger than the processing size limit. If a stage isn't available (for example a vision level with no page
renderer configured), it says that it falls back to plain text extraction. That is the answer to *"why did
nothing happen to my scan?"* — previously only findable by cross-checking Settings → Media Processing
against the space's own overrides.

**Sorting:** click the **Name**, **Status**, **Size** or **Modified** header to sort the current folder. Clicking cycles ascending → descending → back to the folder's own order. **Folders always stay at the top** — a file explorer where directories interleave with files by size or date is hard to navigate. Sorting applies to the folder you are looking at, which is the whole set the view holds.

> **Editing a file's custom properties got safer in 3.1.** Saving used to replace the whole set, so an API
> caller that changed one property silently lost the others — the four Brain record types had been fixed
> years earlier and files had been missed. Properties are now **merged**: the ones you do not touch are kept,
> and uploading a file again over an existing one merges the properties it carries the same way.
> Removing one still removes it. Tags and the entity / fact / chrono links are unchanged — those are
> replaced by whatever you save, so save the full list you want.

### Detail pane (preview + description ⇄ file meta)

Clicking a file opens a **docked detail pane** to the right of the list (the list runs full width until then, and reclaims it when you close the pane). The pane has two faces, switched with the segmented toggle in its header:

- **Preview & description** — the file preview, with the file's metadata **description** shown beneath it:

  | Type | How it renders |
  |------|---------------|
  | Markdown (.md, .markdown) | **Formatted** — headings, lists, links, code blocks, tables, and `mermaid` diagrams |
  | Text, code, JSON, YAML… | Syntax-highlighted source |
  | Images (.png, .jpg, .gif, .webp, .svg…) | Inline image |
  | PDF | Embedded viewer |
  | Spreadsheets (.xlsx, .xlsm) | First sheet as a table (capped at 200 rows × 40 columns, with a note when truncated) |
  | Everything else | File info + download button |

  A **full-screen** button (top-right of the preview) expands the preview to fill the window; **Escape** or its close button collapses it back to the docked pane.

  **Where the description came from.** For an uploaded document Ythril writes one itself, and labels it so
  you know whose words you are reading:

  - **generated** — the model configured for documents answered *what is this file?* from the file's own
    text. Nobody has checked it, which is what the label is for.
  - **from the document** — the opening of the document's own text, taken verbatim. This is what an
    instance with no document model configured produces.
  - **no label** — a person wrote it. Editing the description on the **File meta** side removes any label,
    because the words become yours.

  The document's own opening text is kept either way and is searchable, so a phrase you remember from
  inside a file still finds it — even when the description is a generated summary that does not contain
  that phrase.

- **File meta** *(in the Brain)* — the editable metadata record: **description**, **tags**, and links to **entities**, **facts** and **chrono** entries, plus a **Retry** action to re-queue embedding for a failed or partial file. This is where the former *File Meta* tab's editing now lives. The chrono search box under the links picks the chrono entries the file is linked to, and **Save** sends the chips left in the box as the file's `linkChronos`, so a chip you remove is unlinked.

  The Files page has no change feed. A tool that mirrors a space's files reads one through the API and sends back the `nextCursor` its last answer gave, as `cursor`, to be told only what changed since; with no `cursor` the feed pages from the start, and the listing is whole once it has been paged to the end.

- **Extract** *(in the Brain, and only for files that have been processed)* — **what retrieval actually
  sees.** This is the tab to open when a document is in the system and still answers questions badly:

  | Section | What it tells you |
  |---|---|
  | **Chunks** | The pieces search actually matches on, in order. Each shows where it came from — the **heading** it opened for a document, or its **position in the recording** (`1:05-1:35`) for audio and video. If a chunk is missing text you expected, the conversion is where to look, not the search. |
  | **Extracted images** | The images pulled out of the document, each with its caption and whether that caption was **generated** or written by a person. |
  | **Converted markdown** | Exactly what the converter produced from the file — the input everything else is derived from. Long documents are shown up to 256 KB. |

  Nothing here is new: these are the records the pipeline already wrote. They were only visible before by
  browsing the internal `_converted/` and `_extracted/` folders, which are now hidden — hidden from
  browsing, not from inspection.

  A file with no chunks is worth noticing on its own: it means **nothing from that file is searchable yet**.

Press **Escape** or the close button to dismiss the pane. Use arrow keys to move to the previous or next file in the directory. While you edit
the **File meta** side these keys belong to the form, and the close button, another file or another tab of the pane asks first when something is
not saved.

---

**When a folder in the tree will not open, the tree says so.** Clicking a folder in the sidebar can fail —
the store is briefly unreachable, or the folder was removed by somebody else — and until 3.7 the only sign was
the little arrow springing back: no message, anywhere. Now the reason appears in red under the folder that
refused, and clicking it again retries. If the whole tree cannot load, the message sits at the top of the
sidebar instead, so a space whose folders could not be fetched no longer looks like a space with no folders. Until the first answer
is there, the sidebar says *Loading…*.

**And the file list beside it is emptied rather than left behind.** Opening a folder whose listing fails used
to leave the previous folder's files on screen under the new folder's name, with nothing to say the listing
had failed — you were reading one directory's contents labelled as another's. The list now shows the failure
and a **Retry**, which loads the folder named in the path above it.

This is only true of OPENING a folder. A background refresh that fails keeps the files it is already showing
and marks them as not current, because a momentary hiccup while a file is being processed must not blank a
list that is perfectly good.

## Conflict resolution

When two connected brains **both** modify the same file before syncing, a conflict is created. When only one of them changed it since they last agreed, the other simply takes the new version, with no conflict. Conflict copies stay on the instance that made them and are never synced. (Versions before 6.6 also wrote one file per type under `schemas/` after each schema save; those stay on their instance too, and the instance removes the ones it wrote. Schema versions are now kept privately, outside the space's files, named by their fingerprint, while a record here carries one or it is current or a network's layer: the space's current fingerprint is `schemaFingerprint` in `GET /api/spaces/:id/meta` and `space_meta`.) A dedicated **Conflicts** item then appears in the sidebar's Workspace section, carrying a red count badge of how many are waiting.

Open **Conflicts** from the sidebar to see them. For each conflict choose what to do:

| Option | Result |
|--------|--------|
| **Keep local** | Your version wins, every incoming copy is discarded |
| **Keep incoming** | The newest incoming version replaces yours and the older copies are discarded. This is the only option that replaces a file, and the file it replaces is the one in the conflict |
| **Keep both** | Your file and every copy are kept, and search finds the copies from then on; the page leaves each copy under its conflict-copy name, and only the API can place the newest under another (`rename`) |
| **Move to space** | Every incoming copy is moved to a different space (they leave this one), then the conflict is removed |

**One row for every copy one brain sent of one file.** If a connected brain sends new versions of a file you changed again and again
before you decide, the page still shows one row for that file and that brain, saying how many copies it stands for. Your choice applies to
all of them: the newest is the incoming version, and the older ones go the same way (discarded, kept, or moved with it). A row keeps up to
50 older copies; past that the oldest leaves the row, and its file is removed only when a copy the row keeps has the same content.
Otherwise it stays as an ordinary file in the space, listed on the Files page, where you can remove it. A copy
that arrives while you resolve a row is not closed with it: the row stays, showing that copy. If an older copy cannot be removed or moved,
the row stays with just that copy, the page names it and why, and the next choice on that row only removes it.

**The Conflicts page is a queue beside a pane.** The queue lists one row per file and brain, with a copies badge when a row stands for more
than one copy, and its network. Choosing a row opens its pane, which says when the copy was detected. For two text files the pane shows a line diff of
yours and the incoming copy, as long as both are small enough to compare. For any other pair it shows each file's size, content hash and
last change, with a preview for a type that has one. If your original no longer exists the pane says so and recommends **Keep local**,
which then only discards the copies. The older copies of a row are listed in the pane. **Keep local** on a row that stands for several
copies asks first and says how many files it will remove. On a phone the queue is the whole page, and choosing a row scrolls to its pane.

**Where a copy came from, and what the two files are.** A row names the network the copy came through when you may see that network
(otherwise it says the network is unknown), and, if you may read the space's files, the size, content hash and last change of your file and of the incoming copy.

**A conflict about a file's description, tags or properties.** When two connected brains hold the same file with different descriptions, tags or properties at the same version, they settle it by one rule that both apply (the lower hash of the metadata becomes the file's metadata on both), so they agree without anyone choosing. The metadata that **your** brain had and gave up is not thrown away: it appears in Conflicts as a row for that file's metadata, where a table shows each field that differs, yours and the one now on the file. There are only two options, because there is no second copy of the file to keep or move:

| Option | Result |
|--------|--------|
| **Keep mine (apply again)** | Your displaced metadata is written to the file again **on this brain**, as an edit you make now: a new version of the file's metadata here, with every field the table shows put back (the description and where it came from, the tags, the properties and whether embeddings are suppressed). The other connected brains then receive it the way they receive any edit. If a field cannot be put back, the page says which and the row stays |
| **Keep theirs (dismiss)** | The metadata now on the file stays and your displaced metadata is dismissed. Nothing is written |

The brain whose metadata was kept has no such row, and a pair that differs only in a stamp (when the file was created, or who wrote it) is settled the same way and leaves no row, because there is nothing to choose between. Neither option decides anything on another brain: Keep mine is an ordinary edit here that syncs like any other, and nothing reaches into another brain's copy. When you select several rows to resolve together, the list offers only the options every selected row accepts.

Every conflict about a file's copy ends in one of the four options in the first table. A copy conflict has no dismiss: it closes only by one of those four, so an incoming copy is never left behind under its conflict name.

**Keep both with a new name, and Move to space, never replace anything.** If a file, a folder or a file waiting for its content already
has the name you chose (in the other space, for Move to space), the answer is that something already stands there: nothing is moved,
the conflict stays open, and you can choose another name or space and try again. A new name that goes through a file
(`notes.txt/old.txt`) or leaves the space is refused too. Every option changes files, so resolving a conflict needs permission to write files in
its space as well as to resolve conflicts; without it the conflict is reported as not found and nothing changes. Moving into another space needs
permission to write files in that space too, and the target must be a real space, not a personal view (a view never writes). When the incoming copy is already gone (an earlier attempt placed it
and could not close the conflict), or the new name is the copy's own, there is nothing to place: the conflict closes and the page says that nothing
was moved.

**You do not have to do them one at a time.** Tick the conflicts you want — or use **Select all** — pick
an action, and **Resolve N selected** applies it to every one. You are asked to confirm, with the count
and the action named, before anything happens. For **Keep incoming** the confirmation is a warning one and says that each local
file is replaced and that this cannot be undone. After a resolution the focus moves to the next conflict's first control (or to the
"No conflicts" heading when none is left), and a status line spoken to screen readers says what happened.

This matters after a sync that went wrong: a hundred conflicts is otherwise a hundred clicks, which is
the point at which people start leaving them unresolved. If some of the batch cannot be resolved, the
result says how many succeeded and how many failed rather than reporting the whole run as one outcome, and
lists each conflict that failed with the path it is about and the reason, in words that name nothing of the server.
One batch holds at most 2 000 conflicts — the most the list shows at once — so **Select all** always fits.

---

### An edge label can say what it connects (3.7)

A space can already list which **edge labels** it accepts. From 3.7 a label can also say what kind of thing sits
at each end of it, and whether one thing may have more than one.

Two settings, and both are for **edges only** — the other record types have no ends:

- **Endpoints.** *"A `reports_to` edge goes from a person to a person."* Either end can be left open: saying only
  that `mentions` starts at a document leaves what it points at unrestricted, which is usually what you want. An
  entity with no type counts as `UNTYPED`, and you have to say so to allow it.
- **One or many.** *"A person reports to at most one manager."* Set it on `reports_to` and leave it off
  `works_with`. That means one edge from a thing under that label, whatever it points at.

**If you list two things on each side, any combination of them is allowed.** Saying a `belongs_to` goes from a
document or a person, to a project or a team, also permits a document belonging to a team. If you need exactly
one pairing, make a second label — that is what the two labels are for.

**A new link that breaks the rule is refused.** Whichever way it arrives — the app, the API, an AI assistant,
or a bulk import — the write is turned away and the message says which end is wrong and what the label does
accept. If the space is set to *warn* rather than *strict*, it is written and reported instead. That includes an
edge sent together with its record in one call: the record is not saved either, and the message says which edge was
refused.

**Two writes at the same moment cannot both get through.** In a *strict* space, if two writes both try to give someone
a second manager at once, one is stored and the other is refused exactly as if it had come second, with the same
message. In a *warn* space both are stored and reported. A link that comes in by a sync, an import or a merge is stored
and shown by **Validate** rather than refused, so Validate is where the ones that got past are found. A sync or an import
also counts it in its schema report, so the count an operator reads there includes the second manager and the wrong kind
of end that arrived.

**A missing end is refused too, when the space's *Strict linkage* is on.** An edge whose far end is not there — an
entity, a fact, a chrono entry or a file — is turned away the same way, however it arrives, and nothing is saved.
With *Strict linkage* off the edge is stored anyway (see **Strict linkage** under Space settings).

**Nothing is deleted or refused retroactively.** Declaring a rule on a label you have already used does not touch
the links you already have, and it does not lock them: you can still edit a link that breaks the rule, as long as
your edit does not change the ends. So a rule can never make an existing record impossible to maintain. To find
out which links break a new rule, use **Validate** on the space's Schema tab: it lists each one and which end is
wrong. The same check lists, apart from the violations, a link that holds a leftover one-per-subject lock for a subject
it is not under (`staleGuards`, a leftover of an older version): that is not a broken rule, it is not counted among the
violations, and the next write that meets it clears it. A link pointing at something that no longer exists is reported separately, as a dangling link, and not as
a wrong type; whether it is refused when written is the space's *Strict linkage* setting, not this rule.

**Both are set on the Schema tab**, under **Permitted ends** when an edge type is selected. (An edge type there is
named for the edge's *label*; the free-text `type` property an edge may also carry is not validated by any schema.) Two lists — the
types allowed at the **From** end and at the **To** end — and under each list its own check: **At most one edge from each
source record** under From, **At most one edge into each target record** under To. Each control's explanation opens from the
**?** beside it. A list you leave
untouched means *any entity type*, which is not the same as an empty one: unticking the last box returns that
end to *any* rather than forbidding every edge of the label.

**A type you deleted still shows in the ends lists if an edge names it, marked *(deleted type)*.** That is
so you can untick it: the edge still enforces the name, and until 5.0 there was no checkbox for it at all,
so the declaration was stuck and invisible. Untick it and it is gone for good — it is not a type this
space declares, so there is nothing to tick it back on to.

**Every type and every property can carry a note saying what it is for.** The Schema tab has a box at the
top of a selected type, and one on each property when you open its row. It is plain text: nobody parses
it, nothing validates against it, and leaving it empty changes nothing.

It is there because an assistant reading the space has to work out what a type is FOR from its name
alone. The type already says a property is a number; the note is where you say it is the retry BUDGET
rather than the retry count, or that one record means one deployed instance rather than one repository.
That is the difference between an assistant guessing and an assistant knowing, and it costs you a
sentence.

**A type can be renamed without losing what is on it.** Use the pencil beside the name in the detail pane
and press Enter, or click away; Escape abandons it. Every property, pattern and enum value comes with it,
and so does every edge that names the type as a permitted end. This is the fix for a spelling mistake
noticed after the properties are in — the name used to be the one thing about a type you could not change.

> **Records already written keep the OLD type name.** A rename changes what the space DECLARES, not what
> is stored, so records created before it will not match the renamed type until they are updated. If you
> are renaming a type you have just built and not yet used, there is nothing to update.

**The two lists are not paired.** Every combination of a From type with a To type is allowed, so two on the
left and three on the right permits six kinds of link, not two. The tab states the number and shows the
combinations under the lists, because a pair of lists side by side reads like pairing to most people.

**no type at all** is a choice in both lists, not the absence of one: an entity may genuinely carry no type,
and permitting that is a decision you can make.

### An edge label can be read from both ends

One relationship is one link, whichever end you stand on. An edge label can say how it reads backwards:

- **An inverse name.** *"`owns` read backwards is `ownedBy`."* Then *Fluffy ownedBy Mia* and *Mia owns Fluffy* are the
  same link. Writing either stores the one link *Mia owns Fluffy*, and the answer tells you it was turned round
  (`normalisedFrom`, or `normalised` for links sent with a record). Asking for `ownedBy` from Fluffy finds Mia.
- **Symmetric.** *"`marriedTo` reads the same both ways."* Writing *Bob marriedTo Mia* when *Mia marriedTo Bob* is
  already stored lands on that one link, and either person finds the other.
- **Transitive.** *"`partOf` holds along a chain."* A walk over transitive labels alone goes as deep as a walk can
  (ten steps) instead of three, unless you set the depth, and says that it did.

Nothing is refused for using the inverse name: the label's rules about its ends and about one-or-many judge the link
as it is stored. A declaration that contradicts itself — an inverse name that is already a label, two labels
claiming the same inverse, an inverse name on a symmetric label, a transitive label that is also one-per-subject —
is refused when you save the schema. On the Schema tab, under **Reading from the other end**, one list **Read from the
other end as** holds the two readings that exclude each other (**The same label from both ends**, or **Another name** with
its name field), and **Carries along a chain** is a checkbox. A combination the save would refuse is said under the control
it is about while you edit, in your language; Save stays available, and a refused save opens the label and marks the field.

**Links stored before the declaration stay as they are.** A link saved as *Fluffy ownedBy Mia* before `owns`
declared its inverse is not rewritten. It is found under both names, and **Validate** judges it as *Mia owns
Fluffy*: by `owns`'s rules, its ends read from the other side. Editing it without changing its label is never
refused for a break it already had.

### An edge label can sit under another label

A label can say it is a case of a broader one, or that it means the same as another:

- **A sub-label.** *"`owns` is a case of `relatedTo`."* Asking for `relatedTo` — in a walk, in the links a search brings
  along, or in a SPARQL query — finds the `owns` links too, each shown under its own label. A chain reads through:
  `holds` under `owns` under `relatedTo` is found when you ask for `relatedTo`.
- **An equivalent.** *"`linkedTo` means the same as `relatedTo`."* Asking for either finds both.

A sub-label is still a link of its own: saving *Mia relatedTo Fluffy* beside *Mia owns Fluffy* stores a second link,
and a one-per-subject label counts only its own links. On the Schema tab, under **Label hierarchy**, **Is a sub-label of**
and **Is equivalent to** each pick from the other edge labels of the space, and from the labels a network's shared
schema gives it (**Add a label**), and **Also read as** shows every label a walk asking this one also follows. The
**?** beside the heading explains the two lists in a sentence each. A label you remove in the editor is taken out of every list that names it,
and the Schema tab says so; a label removed from the space elsewhere (by someone else, or from a peer) stays in the list,
marked, until you remove it there. The save refuses a hierarchy that contradicts itself — a label under itself, a ring of sub-labels (make
them equivalent instead), a name that is no label of the space, a one-per-subject or one-per-object label with a sub-label
or an equivalent, `sameAs` or `differentFrom` in a hierarchy, equivalents that differ in reading both ways or along a
chain, a sub-label whose ends are not among its parent's — and says why under the control it is about.

### A type can sit under another type

With **RDF names** on for the space, an entity, fact or chrono type can say where it sits among the others, with three lists
of the space's own types of the same kind:

- **Subtype of.** *"A cat is a kind of animal."* A cat record must then also have what an animal has: the properties an animal
  requires, the rules it carries, its naming pattern. An animal is never changed by its subtypes.
- **Equivalent to.** *"A person means the same as a human."* Each is read as the other.
- **Disjoint with.** *"Nothing is both a cat and a dog."*

Asking the Brain for **Animal** then lists the cats and dogs too, and the filter chip reads *Type: Animal (and its subtypes)*.
A relation that contradicts itself, a cycle of *subtype of* or a type related to itself, is refused when you save the schema,
naming the types. On the Schema tab, while RDF names are on, a type's **Type hierarchy** has a picker for each list (**Is a
kind of**, **Means the same as**, **Can never also be**) offering the other types of its kind; a target deleted elsewhere (not by
removing it in this editor, which takes it out of every list) stays in its list, marked, until you remove it. Under it, **Inherited** lists, read-only, each property and rule the type takes from
another, grouped by the type it comes from. A contradiction shows at its picker while you edit, and a refused save opens the
type its cause names. With RDF names off the pane starts at the property schemas. **Renaming a type in the editor** renames it in every list that names it, and **removing a
type** takes it out of those lists, and the Schema tab says which types it was taken from. Both stay a draft until you save.

**Switching RDF names off deletes nothing.** Unticking the switch shows a warning in the RDF names card before you save: each type
that declares a relation (*Cat is a kind of Animal*) and how many `sameAs` or `differentFrom` edges the space stores. While RDF is off
they are kept as plain data: nothing is inherited from the relations and the edges are ordinary edges. Save stays available. Each
relation in the warning is a link that opens the Schema tab on its type, with the keyboard on that type's name, and each count has a **Show
them in Brain** link to those edges in the Brain's edges list. While the edges are still being counted the card says **Counting the stored
edges…**; a count the read cut short reads **N, or more**; and when the read failed the card says the count is unavailable and that the
edges are kept either way.
**Switching them on again** reads what was kept; the dialog then says that records and edges written while RDF was off were not checked
against its rules, with a link, **Check the stored records**, that opens the Schema tab at the check that lists any that break them.

### What a value carries

A property's details open with **What a value carries**, one of three:

- **Just the value** — an ordinary property.
- **Text in several languages** — the record keeps a text per language beside the plain one (`label@de`, `label@fr`); the record
  editor shows one line per language. It needs the type *string* (or no type).
- **A quantity with a unit** — the record keeps a number and, when it is not in the usual unit, its unit (`weight@unit`); values in
  other units are converted for comparing, so a minimum of 0.5 kg refuses 300 g. It needs the type *number*.

A choice the type cannot hold is greyed out, and the line under the group says why. With a quantity chosen, **Usual unit (UCUM
code)** takes a UCUM code (`kg`, `m`, `Cel`) and says what it is while you type (*kilogram. Values in g or [lb_av] are compared in
this unit.*); a code that is no unit is named, with the units it may have meant, once you leave the field. The row of the property
shows the mark in its constraints: *several languages*, or the unit code.

**A saved mark cannot be removed yet.** The records already hold values that mean what the mark says (a weight
stored as `300` with `weight@unit: g`), so dropping the mark would change what they say: the other two choices are greyed out with
that reason, and the type list offers only the types the mark can be held by.

**Changing the usual unit keeps what the records say.** Give a stored quantity another unit of the same kind (kg to g) and the save writes
the old unit onto every value stored without one, so a `300` stored in kg stays 300 kg, and the records compare in the new unit from then
on. Before you save, the line under the field says how many records this concerns, counted on this instance (*412 Product records keep
what they say; they compare in g from now on.*). When a network layer fixes the unit, the line says that nothing changes, because the
space keeps running on the layer's unit. A unit of another kind (kg to m) cannot stand in for the old one: the line says that the new
usual unit does not compare with the one the values are stored in, and a save of it is refused with the same words. When the property has
a minimum or maximum, the save is accepted and keeps the records as they are; the line under the field after the save says how many now
lie outside the bounds once read in the new unit. When the count could not be made (a very large space, or a store that did not answer in
time), the line says that it could not count, and never a number or "none". A property renamed in the same sitting is counted under the
name its records still carry.

A declared property whose name reads as a language or unit of a marked one (`label@de` beside a marked `label`) is named in its row
(*label@de would be read as a companion of label*), because the save refuses it.

## Schema Library

The Schema Library is an instance-wide store of reusable data definitions. Instead of copying the same schema into every space, define it once here and reference it from any space.

Open **Schema Library** from the sidebar (under Workspace).

### My Library tab

This tab lists all schema definitions on this instance. An entry that spaces use shows how many space types
reference it (for example **3 links**); the counts arrive with the list, so a large library opens with one request.

**Browsing:** Use the search bar to filter by name or description. Use the type filter pills (entity / fact / edge / chrono) to narrow by knowledge type.

**Creating an entry:** Click **+ New entry**. Fill in:

- **Name** — the display name (e.g. `Service`). A unique identifier is derived from it automatically.
- **Knowledge Type** — which kind of data this schema applies to.
- **Description** — optional, surfaced to AI assistants.
- **Naming pattern** — an optional regular expression that entity names must match. A pattern that could
  take exponential time to run is **refused when you save it**, naming the part to rewrite: a repeated
  group such as `(,abc)*` is the usual cause, and a character class normally does the same job. Ythril
  will not store a rule it cannot apply, because a rule that is never applied silently rejects every
  record instead of checking them.
- **Property schemas** — click **+ Add property** to define properties with optional type, constraints, and whether they are required. A property row opens as a disclosure, operable from the keyboard.
- **Rules** — expressions a record of this type must satisfy, each with the message a breaking write is told: the same
  section, boxes and limits as on a space's Schema tab (see [Settings → Spaces → Schema](04-settings.md)). A rule here reads
  **only the properties the entry declares**, and every space that links the entry applies it, so a rule that cannot be applied is refused when you save
  the entry, naming the rule. A linked type shows the entry's rules read-only; unlink the type to edit them.

Click anywhere on a card to open and edit it. Changes save and close automatically. **An entry is checked against the kind
it is filed under**: permitted ends on an entity entry are refused, and an entry cannot be filed under another kind while a
space still uses it as its own (the message names the spaces; move their links first).

**Importing from a file:** Use **Import from file** to load a `.json` file. It accepts either a single library entry (or an array of them) *or* a whole space's exported schema (a `{ typeSchemas: … }` file from a space's Schema tab **Export JSON**) — in the latter case every type is auto-grouped into the library under a group named after the file's space, mirroring **Export to library**. Types linked to the library are skipped.

**Moving a whole GROUP at once, in either direction.** Two buttons above the list work on many entries
rather than one, and they are the pair most people want after setting a space up:

- **Export space schema** — takes every type defined inline in a space and adds it to the library,
  tagged with a group name you choose. The result says how many were created and how many updated. **It never copies
  something the library would refuse**: a type holding a pattern, rule or permitted end the library's checks reject is left out
  and named with the reason, and a retention window is taken off the entries it was exported with, and said so.
- **Apply group to space** — the other direction: every library entry in a group is applied to a target
  space as a link, so the space follows the library rather than holding its own copy.

**A linked type shows both its link and its fields.** Wherever the space's schema is read — the API, an AI
assistant — a linked type carries the library link and the library entry's fields together. Saving it back keeps
the link. To change a linked type's fields, edit its library entry here, or unlink the type in the space's Schema
tab to give it its own copy; a changed field sent back beside the link is refused with the field named, because
the change would otherwise be lost.

Together they are how a space stops carrying its own definitions: export once to seed the group, then
apply it back to that space and to every space that should match it. Doing this entry by entry is the
same work with more clicks and more chances to miss one.

**The group Ythril ships: `conversation`.** Every instance's library holds the types the conversation
extractor writes — people, places, animals and the other things a conversation is about, the relationships
between them, the dated events, and the `utterance` fact a claim is stored as. **Ingesting a conversation into a
space needs every one of them**, and the way a space gets them is **Apply group to space** with the group
`conversation`. Ingest never adds them itself; a space without them is refused before any model is asked, and
the refusal names the types that are missing.

You can edit a shipped entry and the edit is kept. A shipped entry you delete comes back the next time the
instance starts, because ingest cannot run without it. They arrive published (globe on); unpublish them if your
library endpoint should not offer them.

**RDF namespaces of schema groups.** Once at least one entry belongs to a group, the top of this tab shows the card
**RDF namespaces of schema groups**. It lists each group with the number of schemas in it and the namespace it holds, or
"No namespace: each space names these terms itself". **Set namespace** (**Change namespace** on a group that has one) asks for a
**Prefix** and a **Namespace address**. The address is an absolute address that ends in `/` and holds no `#`, for example
`https://example.org/ns/`; the prefix is a letter followed by letters, digits, `_` or `-` (at most 50 characters) and is not one
Ythril keeps for the standard vocabularies (`rdf`, `owl`, `xsd`, `schema` and the like). Every space that links an entry of the
group then names the entry's type under the namespace (`<namespace><type>`, and each property as a fragment of that address), unless
the entry sets an address of its own; a space with RDF switched off is not touched. Three things are refused, each in words that name
what is in the way:

- **A prefix another group already uses.** Choose another prefix.
- **Two terms of one space that would get the same address.** The refusal names the space, the terms and the address; choose another
  namespace, or give one of the terms an address of its own.
- **A change that renames the terms of a space whose RDF names are switched on.** The refusal names the spaces, and the form shows the
  choice **Rename these terms on purpose**: tick it to go ahead, and those spaces export the terms under the new names from then on.
  Removing a namespace asks first, and asks again, as a deliberate rename, when such a space links the group.

A namespace belongs to its group's entries: when the last entry of a group is deleted, moved to another group or loses its group, the
namespace goes with it and its prefix is free again.

**Publishing:** Click the globe icon on a card to make the entry visible to other Ythril instances. The icon turns accented when published. Click again to unpublish. No space data is ever exposed — only the schema definition.

**Sharing your library:** The **Share This Library** panel shows your instance's **Public endpoint** URL. Click **Copy URL** to copy it. Other instances can paste this URL when adding a catalog link.

To protect your library endpoint with a token (e.g. when your instance sits behind Cloudflare Access), click **Create access token**. Give the token a name and click **Create** — the value is shown once. Paste it into the **Library Access Token** field when the consuming instance adds a catalog link pointing to you.

**Deleting:** Click the trash icon. If spaces currently reference the entry, a dialog shows which ones and offers to unlink them automatically before deleting.

### Foreign Catalogs tab

This tab lets you link to other Ythril instances' public schema libraries and import their definitions.

**Adding a catalog:** Click **Add Catalog**. Enter a short ID (e.g. `acme`), the base URL of the remote instance (e.g. `https://brain.acme.example`), and an optional description. If the remote instance requires authentication on its public library endpoint (indicated by a lock icon or communicated by the owner), also enter the **Library Access Token** they issued you.

**Browsing:** Click **Browse** on a catalog card to see all published entries on that remote instance.

**Importing:** Click **Import** next to any entry. It is copied into your local library tagged with the source catalog for traceability.

**Removing a catalog link:** Click the trash icon on the catalog card. Previously imported entries stay in your library.

### A schema from an ontology file

A space's types can also come from an ontology you already have: a file of OWL classes and properties, RDFS or SHACL shapes, in
Turtle, TriG, N-Quads or JSON-LD. There is no screen for it yet; an agent calls the MCP tool `import_schema_rdf`, or a script posts
the file to `POST /api/spaces/:id/schema-rdf` ([Schema from RDF](../integration-guide/06f-exports.md#rdf-schema-import)). Choose
**generate** for a space with no types yet, **expand** to add only what is missing, or **update** to also change what the file
states; nothing is ever deleted, and a type the file does not mention stays as it is. The space's own settings (purpose,
validation mode, rules) are never taken from the file. Run it with a dry run first: the answer lists every change and every
statement of the file it could not read, and why. RDF must be switched on for the space, and a space shared in a network is
refused, because there a schema change is the network's vote: the refusal hands back the types to propose instead.

Two OWL statements are read with care. An `owl:inverseOf` pair of two properties becomes one edge label with the other as its
inverse name: a label the space already declares keeps its direction; otherwise the side whose label already has edges stored
keeps it, and in a space with none the subject of the file's one statement is the stored side (as the export writes it). The other
side is no label of its own, and its statements are listed as not read (`inverse-name`, or `kept-as-stored` when `expand` keeps a stored label as it is). An `rdfs:subPropertyOf` or
`owl:equivalentProperty` between two edge labels the file or the space declares becomes a sub-label or an equivalent; one to
anything else is listed as not read. An `owl:AllDisjointClasses` list makes
every pair of its classes disjoint with each other. A list too long, a list that would give one class more disjoint types than a type
lists (32), a file whose inverse pairs name too many labels to look up, or an address a property of a sub-type states that lies past the
256 classes the reader walks up the hierarchy (it cannot tell whether the address is an ancestor's, so the `iri` is left out),
is not read and is listed as `too-large`; nothing is guessed. An OWL or RDFS term no type schema holds is listed as not read too.
A whole space's schema and records round-trip through OWL with `scripts/owl-round-trip.mjs`
([OWL Round Trip](../integration-guide/06k-owl.md)).

## Where RDF lives in the screens

- **RDF names** is a card on the space's **Settings** tab, after Limits. Its switch gives the space RDF names; on first use you choose the base address every record address starts with (a w3id.org or purl.org address, or a domain you own, outlives the instance; left empty, the instance's public address is used, and an instance with none set refuses an empty base) and, optionally, the vocabulary address. Once given out, the base is shown as an address, not a field: switching off keeps it. On a space in no network, **Change base…** moves it at once; on a shared space, **Propose base change…** opens a vote, one at a time. The card lists every base in one list: the one in use, any base a network offers in its place (with the network and member that hold it, and **Accept this base…**, which takes it here at once with no vote), and any base a vote proposes (with each network's tally and a link to the Networks page). Accepting and changing need the schema administrator right on the space.
- **Export RDF** sits beside **Export JSON** on the **Schema** tab, with its format (Turtle or JSON-LD): it saves the stored schema as an OWL ontology with SHACL shapes. With RDF names off it is disabled and links to the card.
- **RDF export** is a panel on a space's **Overview**, beside Indexing and Networks, and on a personal view's Overview under its card. Choose the format and how edge details are written, then **Export RDF**. In Chrome and Edge you choose where the file goes and it is written as the export runs; other browsers keep the whole export in memory (the panel says so) and save it to your downloads at the end, so a very large export may not fit there. While it runs the panel shows the size so far and **Stop export**, and the Overview tab shows it while you use another tab; closing the browser tab stops it. When it ends the panel names the file, the records, and every value it left out with why. A view whose spaces have no RDF names lists each with **Open RDF names**.
- When a network offers another base, the Overview's **Networks** panel says so in one line, with **Open RDF names**.
- The RDF export panel always writes the whole space into one file. Reading it a page at a time, with a `limit` for the most records in a page, is an option of the API only, which the panel never sends.
- **SPARQL Update** has no screen: the app has no box to type an Update in. A script or an assistant sends the Update text as `update`, with write access to the space's knowledge.
- **RDF import** has no screen either. When an API import also builds the space's schema from the file, `from` says what that schema is read from: the file's own declarations (`declared`), its SHACL shapes (`shacl`), or the records themselves (`data`); without it the declarations and the shapes are read.

---
