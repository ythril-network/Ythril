# Graph

> Part of the [Ythril User Guide](../userguide.md).

## Graph

> Graph is a **tab inside Brain**, not a separate page. Open Brain and click the **Graph** tab.

The Graph tab draws the **whole space at once** as a cloud in three dimensions. Every record of the space is a
dot, coloured by its type and sized by how many edges it has; the edges between two records are the lines
between their dots. You turn the cloud, zoom into it, and click a dot to see that record and what it is
connected to. Nothing has to be searched for first: the whole space is already on the stage.

**Getting started:**

1. Open the **Graph** tab in Brain.
2. Select a space from the **space chips above the tab strip** — not from the tab's own bar, which has no space control.
3. The cloud draws itself. The bar above it counts the records and the edges it shows.
4. Click a dot. The record opens in a panel beside the cloud, and every record outside that dot's neighbourhood fades.

A personal view works the same way: choose the view and the cloud holds the records of all the spaces it reads.

**Or jump straight there from a table.** The **Entities** and **Edges** tables, and the matching rows of the
Query tab, carry a **View in graph** button beside each row. It opens this tab with that record already
picked, at **depth 2** — the record, its neighbours and theirs — and its record panel open, so you land on
the neighbourhood rather than on a lone dot. From the Edges table the record is the edge's **from** end; the
`to` end is one step away, so the edge itself is always in view. If the record is not in the cloud (it was
deleted since, or it is a record the cloud does not draw), the bar says so and the cloud is shown as it is.

**When the graph takes a while, it says why.** After three seconds of waiting the stage says the server has
not answered yet and names what it knows the space is doing: its search indexes being built (for example right
after an upgrade), or records still waiting to be embedded. After thirty seconds without an answer the wait
ends in an error with the same reasons and a **Retry** button, so a busy instance never shows an empty spinner.
Pressing **Retry** keeps the keyboard where it was: the focus waits on the stage while the cloud loads and lands
on the cloud, or on the new error's **Retry**, when it ends.

**When there is nothing to draw, it says that too.** A space with no records says so instead of showing an
empty stage. A browser without WebGL2 says it cannot draw the graph and what to try (turn on hardware
acceleration, or use another browser). If the browser takes the graphics context away while the cloud is on
screen, the stage says so with a **Retry** button that draws it again.

**The bar's controls:**

| Control | What it does |
|---------|-------------|
| **Depth** 1, 2, 3 | Shown while a record is picked. How many steps out from the picked record stay lit: 1 is the record and its direct neighbours, 2 adds theirs, 3 one more step. Every record beyond is faded, not removed, so you never lose where you are in the cloud |
| **Pull forward** | Lays the picked record's neighbourhood out in front of the cloud, on its own, instead of flying the camera to it; press it again to put it back. A neighbourhood of more than 1,200 records is too large to lay out on the page, so there the bar says so and shows it the usual way: the rest faded, the camera flown to it |
| **Whole cloud** | Clears the pick and flies the camera back to frame the whole space |
| **About the graph** | The help box: what the dots mean and how to move. It stays closed until you open it (or the host page starts help open) |

**Moving the cloud:**

- **Drag** to orbit, **scroll** to zoom, **right-drag** or **Shift-drag** to pan.
- On a touch screen, **one finger** orbits and **two fingers** pinch to zoom.
- From the keyboard, focus the cloud and use the **arrow keys** to orbit, **+** and **-** to zoom and **0** to fit
  what is framed. **Enter** picks the dot the pointer is over.
- Names appear as you zoom in, hover a dot or pick it; the picked dot is drawn in the accent colour.

**Picking a record, and putting it down again.** A pick fades everything outside the record's neighbourhood
and flies the camera to frame it (a user who prefers reduced motion gets the framing at once, with no flight).
A click on another dot moves the pick to it. There are five ways to clear it, and any one of them is enough:

1. Click on **empty space** in the cloud. (A drag is never a click: a press that moves more than a few pixels
   only turns the cloud.)
2. Click the **picked dot** again.
3. Press **Escape**, from anywhere in the tab — the cloud, the record panel, or the page after you clicked plain text — except in a text field, where Escape is the field's.
4. Close the record panel with its close button.
5. Press **Whole cloud**.

After the panel's close and after Escape the focus is put on the cloud, so the arrow keys and Enter work again
without a trip through the page.

**The record panel.** A pick opens the record beside the cloud, 380 px wide. Its header shows the record's type,
how many relations it has in the graph and its name, with **Open in Brain**, **Copy name** and a close button.
**Open in Brain** opens the record in the same editor the Brain tables use; a record you save there is renamed
and retyped in the cloud as well. The record's own content is in two tabs, never one long page — use the Left and
Right arrow keys on the tab strip to switch:

- **Data** shows the record: its description (long text is cut to four lines, with **Show all**), when it was
  created and last updated, its properties as a table or as JSON, and its tags.
- **Relations** lists the record's relations by label, **outgoing** first, then **incoming**, six per label with
  **Show all** for the rest. Each entry is a button that picks the record at the other end, exactly as a click
  on its dot does, and the panel and the neighbourhood become that record's. Relations to records that are not
  in the cloud (a fact, a chrono entry or a file the record is joined to) are listed in their own groups, and so are
  the facts and chrono entries that **mention** the record, each with its count.

**On a phone** (a window narrower than 700 px) the bar's controls fold behind one **View controls** button, so
the stage keeps the screen. Press it to open them; choosing a control closes the fold again and the focus
goes back to the **View controls** button. Escape closes an open fold without clearing the pick. The record panel
is a **bottom sheet**: the cloud keeps the upper part of the screen and the sheet fills the rest, and the cloud
is framed for the part you can see, so the record you picked is never hidden under the sheet. The sheet's grip
raises it over the cloud to nearly full height and lowers it again; closing it clears the pick.

**For an assistant or a script, one call brings the whole neighbourhood with its content.** The graph API
normally returns just the names and connections it walked; ask it for a `projection` (for example
`{"description": 1, "properties": 1}`) and every node and every connection comes back with those fields too,
so reading a whole subgraph needs no second lookup per record. The Graph tab itself reads the whole space's
cloud once and loads a record's details when you pick it. See the integration guide's graph page, *Bodies in one call*.
