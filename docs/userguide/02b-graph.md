# Graph

> Part of the [Ythril User Guide](../userguide.md).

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
