# Graph

> Part of the [Ythril User Guide](../userguide.md).

## Graph

> Graph is a **tab inside Brain**, not a separate page. Open Brain and click the **Graph** tab.

The Graph tab draws the **whole space at once** as a cloud in three dimensions. Every record of the space is a
dot sized by how many lines it has: an entity a round dot coloured by its type, a memory (fact), a chrono entry
and a file each in its own colour and shape. The edges between two records, and the links a memory, a chrono
entry or a file holds to another record, are the lines between their dots. You turn the cloud, zoom into it, and click a dot to see that record and what it is
connected to. Nothing has to be searched for first: the whole space is already on the stage.

**Getting started:**

1. Open the **Graph** tab in Brain.
2. Select a space from the **space chips above the tab strip** — not from the tab's own bar, which has no space control.
3. The cloud draws itself. The counts at the foot of the stage say how many records and edges are shown, of how
   many the space holds ("4 of 6 records · 1 of 4 edges" while a filter hides some).
4. Click a dot. The record opens in a panel beside the cloud, and every record outside that dot's neighbourhood fades.
   With nothing picked, that place holds the **whole-space panel** (see below).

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
acceleration, or use another browser) and offers a **Retry** button. If the browser takes the graphics context away while the cloud is on
screen, the stage says so with a **Retry** button that draws it again. Without WebGL2 only the picture is
missing: search, the filters, the side panel's lists, the counts and the record panel all still work, and a
**View in graph** link still opens its record.

**The bar's controls.** The bar of the Data model tab puts its controls in the same places: its kinds of record
sit left of the search, and **Reset view** and **Zoom to fit** at the right. There the kinds are switches and the
first is called **Types** (here they are pills, and the first is **Entities**), and only its search has a
regular-expression mode.

| Control | What it does |
|---------|-------------|
| **Entities**, **Memories**, **Chrono**, **Files** | One pill per kind of record the cloud holds, each with its kind's colour. Press one off to hide that kind's dots and every line at them; press it again to bring them back |
| **Search** | Lights the shown records whose names hold what you type, dims the rest, frames the matches and lists them in the side panel (see *Searching*). The field takes up to 200 characters, and shows how many records match |
| **Types** | A checkbox per entity type, each with how many records carry it, and **All** and **None**. A type you switch off is hidden (see *Showing only some types or labels*). The button is marked while any type is off |
| **Edges** | The same for the labels of the edges: a label you switch off hides its lines, and a pick's neighbourhood no longer walks along them |
| **Depth** 1, 2, 3 | Shown while a record is picked. How many steps out from the picked record stay lit: 1 is the record and its direct neighbours, 2 adds theirs, 3 one more step. Every record beyond is faded, not removed, so you never lose where you are in the cloud |
| **Pull** | Lays the picked record's neighbourhood out in front of the cloud, on its own, instead of flying the camera to it; press it again to put it back. A neighbourhood of more than 1,200 records is too large to lay out on the page, so there the bar says so and shows it the usual way: the rest faded, the camera flown to it |
| **Direction** | Draws each line from its start, faint, to its end, bright. While a record is picked it also offers **Outbound only** and **Inbound only**: Outbound walks the neighbourhood only along lines that leave a record, Inbound only along lines that come in, both pressed walk both ways. One of the two always stays pressed; switch Direction off to walk both ways again |
| **Labels** | Names every drawn record, the most connected first, up to 45 names, whatever their size on screen, and the lines of a picked neighbourhood. A pick or a search keeps its own names |
| **Reset view** (an icon: a circular arrow) | Shows every kind, type and label again, clears the search and the pick, and frames the whole cloud. Offered while the cloud is drawn, and whenever a filter is set |
| **Zoom to fit** (an icon: four corner marks) | Frames the picked neighbourhood, else the matches, else the whole cloud, as the **0** key does |

The two icons carry no word on the bar: hover one for its name and what it does, and a screen reader reads the name. They are the same icons on the Data model tab.

While explanations start open (**Help explanations** in **Settings → Preferences**, or the embedding page asking for them),
the whole-space panel says under its title what the dots mean, how to move the camera and clear a pick, how to search,
what **Pull** does, what the kind pills hide and how **Direction** and **Labels** work, one short line of keys is
written at the foot of the stage, and the edge panel and the cut notice say what they show; while they start closed the tab
shows none of it.

**A space larger than the cloud reads at once.** The cloud reads up to its ceiling of records, entities first, then memories,
chrono entries and files. A space that holds more says so under the counts, "Loaded 250,000 of 1,200,345 records", with
**Load all**: it reads the whole space, which can take up to a minute; the button waits, disabled, until the answer comes,
and a read that fails or takes longer than a minute and a half says so and keeps the cloud you have. Load all shows at most
1,000,000 records; above that the notice says Load all cannot show more.

**Clicking a line.** A click on a line where no dot is opens the **edge panel** in the record panel's place: the edge's
label (a link shows what kind of link it is, for example *Chrono entry names an entity*), both ends as buttons that open
their record, and once the edge is read its properties and dates, with **Open in Brain** (a link is a record's reference, not an edge, so a link line has no such button). A click on the same line again,
on empty space, or Escape closes it.

**Whole cloud**, in the top-left corner of the stage, clears the pick and the search and flies the camera back to
frame the whole space; the type and label filters stay as they are.

**Moving the cloud:**

- **Drag** to orbit, **scroll** to zoom, **right-drag** or **Shift-drag** to pan.
- On a touch screen, **one finger** orbits and **two fingers** pinch to zoom.
- From the keyboard, focus the cloud and use the **arrow keys** to orbit, **+** and **-** to zoom and **0** to fit
  what is framed. **Enter** picks the dot the pointer is over. **/** puts the focus in **Search**; in Search,
  **Escape** clears the text, and Escape in an empty field takes you back to the cloud.
- **Tab** past the cloud reaches the side panel, where the records the picture shows are buttons, up to 200 of
  them: the whole-space panel's list with nothing picked, the record panel's **Neighbourhood** list with a pick.
- Names appear as you zoom in, hover a dot or pick it; the picked dot is drawn in the accent colour.

**Searching.** Type in **Search** and the shown records whose names hold the text light up where they are; the
rest dim, and the camera frames the matches. Case does not count, and a gap between words matches a dash, so `my note` finds
*My-note*. The side panel lists the matches, the most connected first, with how many there are; **Enter** opens the
first of them. Typing a search clears a pick, so the matches are what you see. A record a filter hides is never
a match.

**Showing only some types or labels.** Switch a type off in **Types** and its records are not drawn, not
searched and not walked by **Depth**, and neither is any line that ends at one of them; switch a label off in
**Edges** and its lines go the same way. The counts at the foot of the stage then read shown of total.
A filter that hides the record you have open closes it. **Only** beside a type in the whole-space panel switches
every other type off at once; **Reset view**, or **All** in the menu, brings them back.

**The whole-space panel.** With nothing picked, the place beside the cloud lists the 200 most connected records
of what is shown, each with its type's colour and its number of relations; while a search is set it lists the
matches instead, or says that no shown record's name holds the text. A longer list says how many more are not
listed. Below them are the entity types with their counts, each with **Only**. Click a record, or Tab to it and
press Enter, to open it; the focus goes to the record's name in its panel.

**With a screen reader.** The cloud is named with its counts and its keys. A list only a screen reader reads names
the records the picture shows: the picked neighbourhood, else the matches, else the most connected; each of them
is a button in a side list. When the counts change, or the number of matches while a search is set, a polite
announcement says so once you stop typing.

**Picking a record, and putting it down again.** A pick fades everything outside the record's neighbourhood
and flies the camera to frame it (a user who prefers reduced motion gets the framing at once, with no flight).
A click on another dot moves the pick to it. Any one of these clears it:

1. Click on **empty space** in the cloud. (A drag is never a click: a press that moves more than a few pixels
   only turns the cloud.)
2. Click the **picked dot** again.
3. Press **Escape**, from anywhere in the tab — the cloud, the record panel, or the page after you clicked plain text — except in a text field, where Escape is the field's.
4. Close the record panel with its close button.
5. Press **Whole cloud** or **Reset view**.
6. Type in **Search**, or switch off a filter that hides the record.

After the panel's close and after Escape the focus is put on the cloud, so the arrow keys and Enter work again
without a trip through the page; so it is after a filter closed the record while the focus was in its panel.
Where no cloud is drawn (a browser without WebGL2), the focus goes to the whole-space panel's title instead.

**The record panel.** A pick opens the record beside the cloud, 380 px wide. Its header shows the record's type,
how many relations it has in the graph and its name, with **Open in Brain**, **Copy name** and a close button.
**Open in Brain** opens the record in an editor that shows its fields, or the whole record as JSON with **Raw JSON**; a record you save there is
renamed and retyped in the cloud as well. In the JSON, a field, a property or a tag that you take out is removed by the save. When it cannot be
removed there (a name, an entity's type, a date the server keeps, one tag of an entity or a relation), a message names it and nothing is saved;
text that is not valid JSON is not saved either. Only the fields and properties that you changed are stored; the others keep what somebody else stored in them meanwhile. The record's own content is in two tabs, never one long page — use the Left and
Right arrow keys on the tab strip to switch:

- **Data** shows the record: its description (long text is cut to four lines, with **Show all**), when it was
  created and last updated, its properties as a table or as JSON, and its tags. A memory shows its whole statement,
  a chrono entry its type, status, start and end, and a file its path; a file is not opened in Brain's editor, so its panel has no **Open in Brain**.
- **Relations** lists the record's relations by label, **outgoing** first, then **incoming**, six per label with
  **Show all** for the rest. Each entry is a button that picks the record at the other end, exactly as a click
  on its dot does, and the panel and the neighbourhood become that record's; the arrow button beside it opens the
  line itself in the edge panel, so every line is reachable from the keyboard. Relations to records that are not
  in the cloud (one a cut cloud left out) are listed in their own groups, and so are the facts and chrono entries
  that **mention** the record, each with its count. Relations ignore the filters: a related record whose kind,
  type or label is switched off is still in the cloud, so it is listed with the others, marked *hidden by a
  filter*, and it still opens; it is drawn while it is open.

Below the tabs, **Neighbourhood** lists up to 200 of the records the pick lights at the chosen depth, the picked
record first, each a button that opens it; its heading counts them all, and a longer neighbourhood says how many
more are not listed. It is the same list a screen reader is given, so a record two or three steps away is
reachable from the keyboard too.

**On a phone** (a window narrower than 700 px) **Search** stays in the bar, and the other controls fold behind
one **View controls** button, so the stage keeps the screen. Press it to open them; choosing a control closes
the fold again and the focus goes back to the **View controls** button, but ticking entries in **Types**
or **Edges** keeps it open until you are done. Escape closes an open fold without clearing the pick. With
nothing picked, the whole-space panel sits below the stage. The record panel
is a **bottom sheet**: the cloud keeps the upper part of the screen and the sheet fills the rest, and the cloud
is framed for the part you can see, so the record you picked is never hidden under the sheet. The sheet's grip
raises it over the cloud to nearly full height and lowers it again; closing it clears the pick.

**For an assistant or a script, one call brings the whole neighbourhood with its content.** The graph API
normally returns just the names and connections it walked; ask it for a `projection` (for example
`{"description": 1, "properties": 1}`) and every node and every connection comes back with those fields too,
so reading a whole subgraph needs no second lookup per record. The Graph tab itself reads the whole space's
cloud once and loads a record's details when you pick it. See the integration guide's graph page, *Bodies in one call*.
