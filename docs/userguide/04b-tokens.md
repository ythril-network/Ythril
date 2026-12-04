# Settings — Tokens

> Part of the [Ythril User Guide](../userguide.md).

## Settings — Tokens

All access to Ythril — from the web UI, REST API, or AI assistants — requires an access token.

**Token types:**

| Type | Access |
|------|--------|
| Admin | Everything, including token and space management |
| Standard | Brain, files, and MCP tools; cannot manage tokens, spaces, or networks |
| Read-only | Search and read only; all writes blocked |
| Library Access | Public schema library endpoints only (`/api/schema-library/public*`); no space data, no brain, no files |

Tokens can also be **space-scoped** — restricted to a specific list of spaces. Spaces outside that list are invisible to the token. Library Access tokens are always space-less.

**Tokens named `peer:…` belong to other instances in your networks**, and each has exactly one. Joining another network with the same instance hands it a new token, and the one it replaces is revoked at once — an instance keeps only the newest token you gave it, so the older one could never be used again. Instances that had collected several from earlier joins drop the unused ones the next time they start.

**Last used shows where the token was last used from.** Under the date, in small grey text, is the address the
last request with the token came from. It is the last address only, not a history, and a token never used shows
none. Behind a reverse proxy it is the client's address only when the instance trusts that proxy (`TRUST_PROXY`);
otherwise it is the proxy's own. An address you do not recognise on a recent use is the first sign of a leaked token.

### Finding a token in the list

**Every column sorts except the buttons.** Click a column heading to order the list by it; click the same one
again to reverse it. The caret beside the heading fills in to show which column is active and which way it is
pointing. Sorting happens in the browser — the list is not paged, so what you see is the whole of it.

**Two columns have a search box docked under the heading**: **Label** and **Spaces**. Both match on any part of
what you type, ignoring capitals, and the two narrow the list together rather than as alternatives. Clearing a
box widens it again. Searching **Spaces** also matches the words the badge shows, so typing `all` finds the
tokens that are not restricted to any space — the ones with the widest reach, which have no space names to
match on.

If a search leaves nothing, the table says so and offers to clear it. That is deliberately a different message
from the empty state you see with no tokens at all: filtering to nothing does not mean your tokens are gone.

**Two of the orderings are worth knowing, because a sensible-looking alternative would be wrong.**

- **Spaces sorts by reach, not alphabetically.** Library-Access tokens first, then the tokens restricted to
  fewest spaces, and the unrestricted ones last. So one click puts your broadest tokens at one end, which is
  the question this column is usually being asked.
- **Blanks stay at the bottom, whichever way you sort.** *Never used* and *No expiry* are absences rather than
  values. Sorted as though they were dates, every never-used token would head the list as if it were the
  least recently used, and a block of permanent tokens would bury the ones expiring soonest.

Sorting is a view, not a setting: it is not remembered, and reloading the page returns to the server's order.

### Creating a token

Click **Create Token**. The dialog asks for:

- **Label**
- **Expires (optional)**
- **Requests per minute** — this token's own rate limit; leave it empty to inherit the instance default. The token's edit dialog changes it later, and emptying it there goes back to the instance default
- **Permission level** — the per-space rights matrix
- **Instance-level rights**, a separate block at the bottom of the dialog with two checkboxes

Then **Create token** — the value is shown **once**. Copy it immediately.

> **The two instance-level checkboxes are the widest thing this dialog can grant.** **Instance
> administrator** and **May create new spaces** are not rungs on a space: the dialog says so itself —
> *"these apply to the whole instance. A space-restricted administrator cannot grant them."* Nor can a
> space administrator rename, regenerate or revoke a token that holds either of them, even one that reaches only
> its own spaces.
>
> **May create new spaces is enough to create one**, from this page, over the API, with the `save_space` tool, or by
> joining a network — no instance administrator needed. The token that creates a space becomes its administrator,
> and that grant is written to the audit log (`token.creator_grant`).

The matrix is the whole permission model. A spaces list and a three-way Read-only / Standard / Admin level
describe the same access in an older vocabulary, and the server refuses a request that uses both those and
the matrix at once. The matrix says everything they say and things they cannot — such as **admin on Files in
one space and nothing anywhere else**.

The tokens list shows each token's scope at any time. The **Permission** column draws a small **bar chart**,
one bar per rights area, each bar's height being the highest rung that area reaches, with a red line marking
the floor that applies to every space. So a glance separates a token that is admin everywhere from one that
is admin on Files in a single space — which a single colour could not.

This dialog has no "Library Access" toggle. Library Access tokens (for sharing your schema library with other instances) are created separately, from the **Schema Library** page's own **Create token** dialog — see [Schema Library](03-files-and-schemas.md#schema-library).

**Editing a token.** Click a token's row to open its editor. It changes the label, the requests per minute, the
expiry and the rights in one save. **Expires** shows the token's current expiry date; pick another date to extend
or shorten the token's life, or tick **Never expires**. The date cannot be in the past; to end a token now,
revoke it. A token bound to a network peer keeps the expiry its network sets, and the save
says so. The secret is untouched by any of this; use **Rotate** for that.

#### The areas

Every space row has one cell per area, and they are not interchangeable — `write` on Files and `write` on
Knowledge are different permissions:

| Area | What it covers |
|---|---|
| **Knowledge** | Facts, entities, relationships and timeline entries — the records the space is made of, and searching them |
| **Files** | Documents stored in the space: reading them, writing them, and the folder structure they live in |
| **Schema** | The shape the space expects its records to take — which types exist and which properties they carry |
| **Data quality** | Finding and resolving duplicates, contradictions and gaps, and the review decisions that follow. **Merging** a duplicate pair also needs **Knowledge** write in that space, because a merge deletes one of the two records; so does **resolving** a contradiction, which marks and links records, and resolving a file conflict needs **Files** write |
| **Networks** | Sharing the space with other instances: **read** sees the networks it is in, **write** creates a network with it and leaves a membership this token made, **admin** changes a network's settings and leaves anyone's |

**Networks is different from the other four in two ways.** A network carries several spaces, so a token needs the
rung on **every** space in it — one space short and the action is refused, naming that space. And it is **not
part of administering a space**: the Space admin column leaves the Networks cell as it is. A space admin can
still share **its own** spaces without it: create a network with them, join one onto them, and invite others. Tokens
created before this column existed hold `none` there.

#### Hover a rung to see what it grants

Each of the four segments in a cell carries a tooltip, and it leads with what that level actually allows —
*"Your agent can add, edit and delete single records"* — in the same words as the column header's `?`. The
description differs per column, because `write` on Files and `write` on Knowledge are not the same permission.
What clicking will do follows after it, including the fact that clicking the level you are already on steps
down one.

#### Administering one space, without administering the instance

**A space administrator holds `admin` in all four areas of one space — and you grant it in one
press**, with the **Space admin** column at the right-hand end of the matrix.

The grant is stored as itself, so it survives an edit to a neighbouring cell. Four admin cells set by hand are
not the same thing: they give full access to the space's data, but not to its tokens or its settings.

What it means in practice: that token can manage **that space's own tokens** — list, mint and edit them — and
**that space's own settings**, schema and index rebuilds. Nothing wider.

**What it cannot do, which is the part worth trusting:** it is never instance-wide. It cannot grant
**instance admin** or **create spaces**, it cannot set the all-spaces floor, and it cannot see or edit tokens
that reach any space it does not administer — those tokens do not appear in its list at all, even when it can also
read other spaces or all of them: data access is not administration. So handing somebody administration of one
space does not quietly hand them a way to widen it.

**An instance administrator administers every space.** Ticking **Instance administrator** also turns on the
**Space admin** switch in the **All spaces** row, which covers every space including ones created later, and
that switch stays locked on while the box is ticked. Unticking the box leaves the switch on; turn it off
yourself if the token should lose it. Instance-admin tokens created by 5.0 to 5.3 without the switch get it back
when the instance starts, and the log names each token it changed.

**To check whether a token has it:** read the **Space admin** column. **A** means the token administers that
space, by name or through the **All spaces** row; four admin cells alone do not. An agent can ask `help` and its space list marks the spaces the calling token
administers.

#### Some cells hold each other up

A cell will not always go as low as you click, and the greyed-out segments say why when you hover them. There
are two reasons a cell is held:

- **The all-spaces floor.** The top row is a *minimum*, not a bulk setting, so no space below it can sit lower.
- **Another area needs it.** Setting **Knowledge** to **write** holds **Schema** at **read** in the same
  space, because writing a record against a schema means reading that schema first. A token with write on
  Knowledge and none on Schema is not a narrower token — it is one that cannot do the thing it was granted.

The second is applied when access is checked, not written into the token. The matrix keeps saying what you
set, so lowering Knowledge back to **read** returns Schema to whatever you had chosen rather than leaving
behind a permission nobody picked. This is why the Schema cell can show **read** while the token you exported
shows `none` — both are correct, and the grid is showing you what the token can actually do.

> **A matrix stored in an obsolete shape is repaired when the instance starts.** If a token's stored rights
> name an area the server no longer knows, or leave one of the four out, startup normalizes the matrix and
> writes it down: an unknown area is dropped, a missing one comes back at **none**, and every rung the server
> can still read is kept exactly as it was. The repair only ever narrows, so re-check the token's matrix after
> upgrading if you see one change; it never restores access from the pre-3.0 `admin` / `read-only` / spaces
> fields.

#### The Space admin column

**Press A on a space's row to make that token the space's administrator; press – to take it back.** The
column reads the state too: a row shows **A** when the token administers the space, granted on that row or
through **All spaces**. Four admin cells set by hand do not show **A**, because they do not make the token the
space's administrator. Two positions and not four, because administering a space is not a
level — anything in between is still said with the four area cells.

Pressing **A** records *"this token administers this space"* as a grant of its own, so the next edit to a
cell does not remove the role. Pressing **–** withdraws the grant and leaves the area cells as they are. The token can then do two things:

- **Manage that space's tokens** — create them, edit their rights, rotate and revoke them. It only ever sees
  and edits tokens whose own reach sits inside the spaces it administers.
    Rotating and revoking are bounded the same way, and refuse with a message naming which spaces put the
    token out of reach.
- **Change that space's settings** — its name, its schema and types, and a re-index of its own search
  indexes.

**Almost none of that needs all four areas.** Each setting answers to its own area — media levels
to `Files`, duplicate rules to `Data quality`, the record lifetime and embedding switch to `Knowledge` admin,
types to `Schema`. A space administrator holds all of them; a token needing only one can be given only that
one. A save touching something the token may not change is refused
WHOLE, naming each field, so nothing is half-applied.

All four areas, deliberately. Admin on **Files** alone would be enough to mint tokens if any single area
counted, which is a bigger grant than the cell appears to make.

**Administering one space grants nothing in another.** The check is against the space being edited, so an
administrator of *Research* who opens *Finance* is refused.

**Two things stay with the instance owner**, and both refuse with a message saying so:

| Stays instance-only | Why |
| --- | --- |
| **Max size (GiB)** of the space | It is that space's share of the machine's disk, not a setting of the space |
| Creating, reordering and **deleting** spaces | There is no space to scope those to, and deleting one is not one of its settings |

If MFA is on, a space administrator is prompted for a code like everybody else.

**The second factor is not a token setting.** MFA is instance-wide and lives in **Settings → Preferences**;
there is nothing about it in the token dialogs, and there is no per-token exemption to grant here.

#### A few actions belong to no area, and the panel now says which

Open the **?** beside `Space admin` and, under what it grants, there is a short list of routes the four-area
grid does **not** decide — renaming a space, reading which tokens reach it, and its usage counters — each with
the reason. They are read from the server, so the list cannot fall out of step with what is enforced.

**Why it is worth a line.** A grid of four areas looks complete, but these space-scoped actions sit outside
all four: if you are checking whether a token can rename a space, no cell in the matrix answers it.

It does **not** mean those actions are unguarded. A token that cannot reach the space cannot call them at all,
and each one still needs admin or space-admin. What the list says is only which mechanism decides.

### How many requests a token may make

**Each token has its own request budget, per minute.** Left alone, every token gets the instance's number — so
you do not have to think about this at all unless one client is drowning out the others.

Set a lower one on a token when it is doing bulk work you do not want competing with people using the product:
a nightly importer, an agent that crawls, anything that would happily send a thousand requests a second if you
let it.

#### What you will see on the token list

Two numbers, and the second is the one that answers questions:

| column | means |
|---|---|
| the value you set | blank on most tokens, and blank means *use the instance's number* — not *unlimited* |
| the effective limit | what is actually enforced right now |

When a client goes over, its requests get **429 Too Many Requests** and a `Retry-After` telling it how long to
wait. Other tokens are unaffected — the budget is per token, which is the entire point.

#### If the box refuses your number

Whoever runs this instance can set a ceiling that admins cannot exceed. If they have, and you ask for more, the
save is refused and the message tells you the ceiling and who owns it. Nothing is saved in that case — you will
not find a smaller number quietly stored in place of what you typed.

That ceiling is set outside the product, in the instance's environment. If you need it raised, that is a
conversation with whoever operates the server rather than something this page can change.

### Rotating a token

Click the ↺ icon on any token row. A new secret is generated; the old one stops working immediately. The new value is shown once.

### Revoking a token

Click the ✕ icon and confirm. The token is deleted and can never be used again. **Its personal views are deleted with it, at once.** A connector sign-in that merely expires keeps its views for 30 days.

### Copying your personal views to another token

A personal view belongs to the one token that made it, so a second token you manage — an agent's, say — starts with none. To give it yours, open the token's editor (click its row) and use **Copy personal views to this token**. It lists your views, each with a **Copy** button.

- **It is a copy.** The token gets its own view under the same name, and a later change to either one does not touch the other.
- **Only what the token can read.** Spaces the receiving token cannot read are left out of the copy. If it can read none of them, nothing is copied and you are told so.
- **A name that is taken.** If the token already has a view of that name, the copy gets a new name, and the line under the button says which.
- **A copy counts against the receiving token's limit** of 50 views.
- It needs the same right as managing that token, and the second factor (see *Multi-factor authentication*) when MFA is on. A token you may not manage does not show the control.

Your current session token is marked **(current session)** in the list.
