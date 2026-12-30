# Settings — Networks

> Part of the [Ythril User Guide](../userguide.md).

## Settings — Networks

Networks sync selected spaces between multiple Ythril instances over the internet.

**Changes still owed.** A network's `owedSpaceActs` lists the deletions, wipes and renames this instance has decided on a vote and not yet finished. Only an instance administrator sees it, on `GET /api/networks/:id`; a space's `actPending` on `GET /api/spaces` shows the same per space. Writes into a space with a change owed answer `409` until it completes.

In the app, an administrator sees this as an **Owed: N** badge on the network's card and, inside the card, a list headed **Changes still owed here**: one row per change with the space, what it is (deletion, wipe or rename), its state, the attempts so far and the next try. On the **Spaces** page a space with a change owed carries a **Change pending** badge. A reader who is not an administrator sees neither (the list is not served to them, which does not mean nothing is owed). Every reader sees one line in the card saying whether this instance's own yes alone carries a deletion or wipe of a space in this network, or whether it opens a vote.

**Who can manage them.** An instance administrator can do everything here. A token with the **Networks** right
on a space (Settings → Tokens) can create a network with that space, see it, and leave a membership it created;
at **admin** it can also change a network's settings and leave any membership. **Joining** a network from an
invite needs the Networks right at write on each of your spaces it will share — and, if it brings spaces you do not
have yet, the right to create spaces too. **A space admin needs none of that for its own spaces**: it can create a
network with any of the spaces it administers, join a network onto them (or onto new spaces, if it may create
spaces), and generate the invite. Peers, votes and sync stay with the instance administrator.

**Each network card says what this instance is in it.** Beside the type is its role — Publisher or Subscriber on
a pub/sub network, Organiser or Member on a club, Member on a closed or democratic one, Root, Node or Leaf in a tree
— and the members shown follow the role: a publisher sees its subscribers, a subscriber sees only its publisher, a
club or voted network shows your peers, and a tree shows the path up to the root and everything below you. The
card also lists the spaces the network carries, and for a space you mapped under another name when joining, the
network's name for it. A subscriber sees no invite and cannot remove its publisher: on pub/sub only the publisher
invites and removes; a subscriber that wants out leaves the network.

**On a club every member connects to every other member, not only to whoever invited it.** When the organiser
admits a new member, the others learn of it on their next sync and connect to it directly, so the club keeps
syncing when the organiser is offline. Until a connection is made the card lists that member under **Connecting**,
with the reason if an attempt failed. Removing a member from a club removes it on every member.

**A closed or democratic network connects its members too, on its own votes.** When a join vote passes, every
member connects to the newcomer by itself, and a newcomer connects to the members its inviter knows. A member that
only another member's list names — typically on a network whose members joined before this version — appears under
**Connecting** as **waiting for your OK**, with an **Accept** button: a member of a voted network votes, so one
member's word must not let it in. Accept it and the two connect on the next sync.

**Adding a space to a network.** The card's Spaces list has an **Add space** picker offering your spaces the
network does not carry yet (by name, or by space ID for a space with none), where your position allows it: the publisher of a pub/sub network, the root of a tree or
a club's organiser, which all add it at once, or any member of a closed or democratic network, where it opens a vote
that appears under **Open votes** for every member. It needs the Networks right at admin on every space already in
the network and at write on the one you add (or administering all of them); a network that no longer carries any
space is added to by the instance administrator alone. Every other member gets the space on its
next sync, created if it has none. It only adds: nothing there is overwritten or deleted. One exception protects your
own data: on a club, closed or democratic network, a space of yours with the same name that is not in the network
stays out of it unless you voted yes, because those networks sync both ways and joining it would send your records to
every member.

**The schema comes with the space.** On a pub/sub network or a tree, each instance takes a shared space's type
schemas, purpose and usage notes from the instance above it on every sync, so a space created by a join is not bare. On a club, closed or democratic network a joiner takes them once from the member it joined through, at the join or on its next sync, and the network's votes change them from then on.
It only adds: types you do not have are added, a type you both have keeps your properties and gains the network's, and
where you both define the same property the network's definition is used. Nothing of yours is removed, and your own
settings — duplicate rules, retention, document extraction — stay yours. Nothing flows back up. A schema that cannot be
merged (for instance, one using a schema-library entry you do not have) is skipped and noted in the log; the records
still sync. A space shared through two networks keeps each network's schema apart: where they define the same
property differently, the network you joined first wins, both keep syncing their records, and each network is only
ever sent your own definitions plus its own, never the other network's. Your own edits stay yours across updates.
A change the network voted on reaches every member, also one that joined later or never saw the vote open, and it
applies as the network's definition, next to yours rather than in place of it.

**What your publisher or parent can delete.** On a pub/sub network or a tree, a deletion your publisher (or, in a tree, your parent) makes also deletes here the records it delivered to you, **whoever wrote them** — a record it relayed from a third instance goes too, and so does a record its retention sweep removes. It never deletes a record **you** wrote, and a record that reached you through another network or another peer is not its to delete. That is the trust a subscriber places in its publisher: a publisher that is compromised or misconfigured could delete everything it sent you. On a club, closed or democratic network a peer can delete only what that peer itself wrote. The first sync after an upgrade also picks up the deletions your publisher made while an older version declined them (Settings → Logs → Server Log says when each space has finished).

### Network types

| Type | Who approves joins and removals |
|------|-------------------------------|
| **Closed** | All members must agree unanimously |
| **Democratic** | Majority vote, any member can veto |
| **Club** | The person who invited decides alone |
| **Braintree** | All parent nodes up to the root must agree |
| **Pub/Sub** | No approval — any compatible brain can subscribe |

### Enabling networks

The first time you open **Settings → Networks**, networking is off. Click **Enable Networks** to run a short 3-step wizard (Step *N* of 3) that walks you through exposing your brain's connector and confirming the risk model before the Create / Join controls appear.

### Creating a network

Click **Create Network**. The dialog asks for a **label**, a **type**, the **spaces** to include, and a
**Voting deadline (hours)** — how long a vote round stays open, 1 to 72. A vote closes at its deadline and never takes a vote after it; see [Voting](#voting).

> **There is no schedule field in this dialog.** The cron box is on the network card afterwards — see
> [Sync schedule](#sync-schedule) below.

### Inviting another brain

1. Expand the network card and click **Generate invite**.
2. Click **Copy invite** — one long line starting `ythril1_`, with nothing to trim or unwrap.
3. Send it to the other admin **the way you would send a password**. Anyone holding that line can complete
   the join, and it looks like gibberish, which is exactly why people assume posting it in a group channel
   is safe. It is encoded, not encrypted. It expires after 1 hour and works only once. (An instance that has
   not been upgraded still produces the older JSON blob, which keeps working.)

**Both ends are recorded in the audit log.** Generating an invite appears as `network.invite.generate`, and the moment the other brain actually becomes a member — or is held for a join vote — appears as `network.member.join`.

### Joining a network

**A pub/sub network's published key joins on its own.** Paste the key (it starts `ythril_invite_`) into
**Join Network**, enter the publisher's URL and your brain's URL, and join. Nobody on the publisher has to accept
you. The spaces you join with are the ones your token may hold. For any other network, or an invite the other side
generated for you, follow these steps:

1. Click **Join Network**.
2. Paste the invite code — the line starting `ythril1_`. (An older brain may have sent you the earlier JSON
   form; paste that instead and it works the same.)
3. Enter your brain's publicly reachable URL (e.g. `https://brain.example.com`).
4. For **each space the network carries**, choose where it goes: under the same name here (into your space of that
   name if you have one, otherwise it is created), **into another space you already have**, or under a new name.
   Joining only adds — the network's records are added next to what a space holds, nothing is overwritten or
   deleted, and no peer, your publisher or parent included, can ever delete a record your instance wrote.
5. Click **Confirm and join**.

The joined network syncs on its own from then on: on the inviter's schedule, or every 15 minutes when the inviter
syncs only by hand. Change it on the network card (see [Sync schedule](#sync-schedule)).

**Two of the network's spaces cannot go into one of yours.** The dialog marks both rows and says which space they collide on; change one of them. Joining with a key (rather than an invite code) has no mapping rows, so a collision there is refused with a pointer to the invite code instead.

**Spaces the network adds later wait for you unless your token could have joined them.** When a publisher, a
parent or a passed vote adds a space you do not have, your instance creates it here only if the token you joined
with could have: the right to create spaces, and that token still valid (not deleted, not expired). A space whose
name you already have **always** waits, whoever joined — the network never starts syncing a space that only shares
its name. Waiting spaces appear on the network card under **Announced, waiting for you**, with the reason. Press
**Accept** to add it, optionally typing a local id to carry it under, or **Dismiss** to say no: a dismissed space is
not proposed again (to change your mind, accept it by its id through the API or the `network_pending_space` tool). Networks joined or created before 5.4 have no record
of the joining token, so everything they announce waits here.

### A space that shows up twice

Before 5.6.0 a space the publisher had renamed reached a new member under the publisher's local name AND under the network's name, so the member held it twice (for example `y-twin` next to `y-project-template`). Upgrading stops it happening again. For a member that already has the duplicate:

- **On a pub/sub network or a tree, it heals by itself** once both sides run 5.6.0: the publisher tells the member which name it means, and the member's copy syncs under the network's name again. Each repair is in the audit log as `network.space_alias.heal`. The now-idle duplicate stays until you remove it: take it out of the network (**not** Dismiss, which would stop the real one being repaired), then delete the space.
- **On a club, closed or democratic network**, press **Accept** on the waiting space and type the name of the space you already carry: that records the network's name for it instead of creating a second one.

Open votes name a space as this instance calls it, so a round about a renamed space shows your name, not the proposer's.

### Sync schedule

Enter a cron expression on the network card (e.g. `*/5 * * * *` for every 5 minutes). Click **Sync now** to trigger an immediate sync without waiting. Leave the field empty for manual-sync only — that is a real setting, not an omission.

**A network you joined before 5.6 had no schedule** and synced only when the other instance started a sync. It gets the every-15-minutes default the next time your instance starts, and the server log names each network it scheduled. A network you set to manual yourself keeps manual — but one cleared before this change cannot be told apart from one never set, so check the card after upgrading and clear it again if you meant manual.

**A value the scheduler cannot run is refused, and the message tells you what to send instead.** A short form such as `every 5m` or `*/2 hours` is refused with the cron expression it means, so the fix is a copy and paste. Short forms already saved are converted on upgrade, so an existing network keeps its schedule.

Upgrading: a saved short form outside cron's range, such as `every 90m`, cannot be converted, so that network syncs only when you press **Sync now**. Each one is listed by name in the server log at startup and left as it is rather than rounded to something you did not choose.

### Change notes

A network that sends downward — a pub/sub you publish, a braintree node with children — can tell its members
what changed. Expand the network card, open **Change notes**, write the note, tick the spaces it concerns if the
network carries more than one, and press **Sync with this note**. The sync runs now, and each member gets the
note in its next exchange, so a member that is offline gets it when it is back. The network also writes a note
by itself when it carries a schema update or a space is added to it.

On every network the same section lists the notes **received from above**, with who wrote them and when; where you
send, it also lists what you **sent** and how many members have not received it yet. A subscriber has nobody below
it, so it sees the received list only. To react to a note automatically, subscribe a webhook to
**change_note.received** (Settings → Webhooks, group **Networks**).

**A schema update in a network adds and changes, it never removes.** Saving a space's schema without a type the
network carries keeps that type, here and on every member, and the answer says which types were kept; the
members' note says so too, and each can retire the type locally.

### Sync history

Expand a network card and click **Sync History** to see a log of every sync cycle — timestamp, status, items pulled and pushed, and any errors. A row shows the records a cycle moved in each direction (every kind of record: facts, entities, edges, chrono entries, links and file descriptions) and, apart, how many files it moved.

A cycle shows **success** only when every member's transfers completed and nothing sent was refused; a member that refused records shows the cycle as **partial**, with the kind and count, without being treated as unreachable. If a peer refused a transfer or a transfer
was cut short, the cycle shows **partial** (some members completed) or **failed** (none did), and its errors name
the space, the direction and what stopped. A cycle that met only peers too old to sync with shows **refused**: nothing was exchanged and nothing failed. **When this brain's own database fails while it stores what a peer sent, the peer is not blamed:** the cycle does not show success, its errors say this brain's database failed, and the member row shows a **Local store failing (N)** badge, not *Failing (N)* (below). A network that shows **failed** on every cycle is not syncing at all,
even though it looks connected.

**A push answered `503` is the peer's database, and it is retried.** When the receiving brain's database cannot
take a page in time — a write it had to stop, a database restarting — it answers that it could not, rather than
leaving the request hanging; this brain keeps its place and sends the page again next cycle, so the cycle counts that transfer as
stopped until the peer's database recovers. The peer's own Server Log names the stalled write
(`record position held …`).

**Files wait while file deletions cannot be exchanged.** A cycle exchanges the deletions of files first. When a member cannot answer
that for a moment, the cycle leaves all files of the space out for that member, says so in its errors (*files left out until the file
deletions are exchanged*), and the next cycle tries again. If it says so on every cycle, look at the server of that member.

Each member row in the expanded card also shows its **last successful sync** (or *Never synced*) and, when a peer's recent sync attempts have been failing, a red **Failing (N)** badge counting the consecutive cycles in which the peer did not answer, or answered with an error — so you can spot a stuck peer without opening the full history. A **Local store failing (N)** badge counts the consecutive cycles in which this brain's own database failed while it stored what the peer sent; the network's status chip turns *degraded* at 3. It is about this brain, not the peer: look at this brain's database and Server Log, not at the peer.

**A *Version too old* badge is a different thing from *Failing (N)*, and telling them apart saves an
afternoon.** *Failing* means the peer was called and did not answer, or answered with an error. *Version too old* means it was never
called: nothing was attempted, so there is no failure to count and no timestamp to show — which is also
what a brand-new member looks like. See *The version a peer has to be running* below.

**Records that arrived carrying what your schema does not accept are stored, never refused.** Another brain validated them
against its own schema. In a space whose validation is **warn** or **strict**, the cycle notes — per space, by field
name and count, never a value — how many it stored that carried something the copy they replaced did not (an undeclared
property, a wrong value). This history panel does not list it; it is `schemaViolations` on the sync-history API and the
`network_sync_history` tool, and a count in the server log. To see them, run **Validate → Stored data** on the Schema tab.

### Spaces a member does not have

A network can carry a space that one of its members does not have. Only that space is left out: the member's other
spaces sync, and the member is not shown as *Failing*. The cycle shows **partial**, and you can read which space and why
in two places: the *spaces declined* button on the cycle's row in the sync history, and an amber mark on the member's
row. **Sync now** itself only says that the sync started; open the sync history to see what it came to. On the Brain page
the space's network sign turns amber and says *Not reaching every member*.

| What it says | What happened | What to do |
|---|---|---|
| *not carried by* the member | That brain does not have the space in this network | Its operator adds the space, or you leave it as it is |
| *announced, waiting for* the member | That brain was told about the space and nobody accepted it there yet | Its operator accepts or dismisses it under **Announced, waiting for you** on the network card |
| the member *left the space* | A subscriber chose not to have it | Nothing; the cycle still shows **success** |

This brain asks again once a day, and at once when the other brain announces the space. When the member has it, the space
is sent from the start. A space shown as **held** is a different thing. Either it is being wiped or deleted on one side, and it
goes on by itself; or a storage limit is reached, on this brain or on the other one, as its reason says. Then what does not fit
waits, and arrives by itself after you delete something there or an administrator raises the limit.

### Re-reading everything from peers

A record that 5.6 shadowed (it sat below a position this brain had already marked as read, and was never offered again) stays missing after the upgrade to 6.0, which carries every mark over as it was. **Re-read everything from peers** on the network card is the one way to fetch it: it forgets how far this brain has read each member, and how far it has sent to it, for the spaces you choose (every space of the network, or some), and reads and sends them again from the start. Records you already hold are skipped by version.

**Read the cost before you confirm.** Records that peers deleted and have since forgotten can come back, because the peer no longer holds the deletion that would stop them. It is an instance administrator's action and asks the second factor where your instance requires one (the dialog says so only when you will be asked: with no second factor set up, or with a token that is exempt, it does not); the AI tool for it (`network_reread`) cannot present a code, so it tells you to use this screen. The control is not part of any automatic repair: nothing starts it but you.

**It takes time, one space at a time.** A member reads one space per cycle and at most 10,000 records of each kind (entities, facts, and so on) per cycle, so a space with 25,000 facts takes three cycles and a network of four small spaces takes four. The member row shows **Re-read owed** while a space waits and **Catching up (re-read)** while it is being read, and a cycle that stopped at its cap is shown as partial, never as a failing member. A second click while a re-read is owed changes nothing.

### The version a peer has to be running

Every brain on a network has to be recent enough for the others to trust what it sends. Each one
tells the others what version it runs, and a brain that is too old is not sent data and is not
accepted from — its member row shows a red **Version too old** badge, and hovering it gives the two
numbers: what that peer runs, and what is required.

**What is required is the first number of your own version, with zeros after it.** A 4.something brain
requires 4.0.0 from every peer; a 5.something brain requires 5.0.0. There is nothing to configure, and
it moves on its own when you upgrade.

That first number is the one that changes when something is removed rather than added, which is why it
is the line. It also stops a chain forming: if the requirement were a few versions back, a 4.1 brain
would accept a 3.2 brain, which would accept a 2.5 brain, and your records would travel all the way
down a chain whose two ends were never compatible with each other.

**What this means for upgrading:** when the first number changes, upgrade every brain in the same
session. Until they are all up, the ones left behind do not sync. Upgrades that only change the second
or third number are unaffected — do those in any order, at any time.

**A brain that ANSWERED and said nothing counts as too old**, and that is deliberate rather than a gap.
Only versions from 4.0.0 onward report themselves, so for a brain you have actually exchanged with,
"said nothing" and "older than 4.0.0" are the same statement. Read the other way round — unknown, so
probably fine — the check would let through every brain it exists to stop.

**A brain you have never exchanged with is a different case, and it is not refused.** Until the two
have talked once, there is nothing to judge — so the badge stays off and an unreachable peer shows up
as **Failing (N)**. This matters for real setups rather than being a technical
nicety: a network where only one side holds the configuration, or where you added a peer by hand, may
never complete the exchange that reports a version, and refusing those would stop them syncing for good
with nothing to show why.

**Nothing needs doing to recover.** Upgrade the old brain and it reports its new version on the next
sync round; the badge clears and data starts flowing again by itself. There is no button, and no restart
on your side.

**Why this matters even though it looks like housekeeping.** A record can be marked *never send this to
an embedding model*. An old brain does not know about that mark, so it drops it, and its copy of the
record comes back with nothing saying to leave it alone. Nobody is told. Requiring a minimum version is
how that stops being possible.

**What it is not.** A brain reports its own version, and nothing checks that claim, so this stops an
OLD brain from mishandling your data — it is not a defence against a brain that lies about itself.
Trust between brains is what the voting and signing settings are for.

**One thing to plan for:** if you run several brains, upgrade them within the same maintenance window
when the required version rises. A network can be upgraded one brain at a time while the requirement
stays where it is, but a brain still below it does not sync in the meantime.

### Voting

A vote opens when a brain asks to join a closed, democratic or tree network, when a member is to be removed, and when a networked space is to be deleted, emptied, added or changed. **Leaving a network is never a vote** — you leave on your own (see [Leaving a network](#leaving-a-network)). When a vote is open, expand the network card and scroll to **Open votes**. Each open vote takes two lines:

- **What it is.** The kind of vote (*Join*, *Remove member*, *Delete space*, *Wipe space*, *Change space settings* or *Add space*) and what it is about, when it was **Opened**, its **Deadline**, and a running tally (`Yes: N · Veto: M`).
- **What the change is.** A sentence saying what approving it would do — for a change to a space's definition, which settings and types it adds or changes, worded as a proposal and named by the space's name on this instance. It is shown in full and wraps rather than being cut off, so you can read all of what you are asked to approve. It is text written by the member who proposed it and is never shown as formatting. For a change that comes with a conversion that sentence names the types it changes (*Changes to the type person.*), and the row also shows *Conversion that comes with this change*: its steps in words and how many records of each type this instance holds and would convert (how many only stamped, how many rewritten), so you see what a yes does to your own records before you cast it; a token that cannot read the space's records sees the steps and a note instead of numbers. **✓ Yes** is a yes to the schema and to rewriting the records, which is a real edit that travels to every peer; a veto changes nothing.

Click **✓ Yes** to approve, or **✗ Veto** to block the round — a veto names the round and asks you to confirm ("A veto blocks this pending round for the whole network. This cannot be undone.") before it is cast.

**A vote closes at its deadline, and this instance ends it by itself.** At the deadline instant a vote is still open; after it, the vote leaves **Open votes** within about a minute even if nobody touches the network, no vote on it is taken, and it ends as *Expired* unless a veto was cast, which ends it as *Vetoed*. If you vote just after the deadline, the page says so ("Voting on … closed at …. Your vote was not counted.") with the deadline in your own date format, and refreshes the list. After a vote that is taken, the page says either that your vote is recorded or, when yours ended the vote, how it ended.

**Recent decisions** sits on every network card, under the open votes, and is there when none is open. It lists how this instance's recent votes ended, newest first: the kind of vote, what it was about, the change it proposed, when it concluded, the tally and how many members could vote, and the outcome as a label — **Passed**, **Vetoed**, **Expired** (the deadline came without a veto and without enough yes) or **Ended (reason not recorded)** for a vote that ended before this list existed. It shows the latest few (the API's `limit` says how many) and says how many exist; the newest 50 per network are kept. It is this instance's own record: it is kept only here, it goes when the network is deleted or you are removed from it, and it is never sent to another member, so two members can differ in what they remember.

**A vote to delete or empty a space acts only if it passes.** A round that reaches its deadline without enough yes expires and the space is kept on every member. A member acts on such a vote only for a space its network actually carries, and only once — a vote cannot reach a space the network does not share.

**Deleting a networked space takes it out of the network; it does not delete anyone else's copy.** When that vote passes, the space leaves the network on every member, and each member keeps its copy and everything in it as an ordinary local space, which it can add to a network again. Only your own copy is deleted, as you asked, once no other network still carries it. Emptying a space is different: a passed wipe vote empties the network's data on every member.

**Proposing counts as your yes.** When you delete, empty, add or change a networked space, your instance opens the vote and its yes is already in the tally. Where your yes alone carries the round (a club, a pub/sub network you publish on, or the only member of a closed network), it passes at once; otherwise the other members' votes decide it. On a pub/sub network you subscribe to, nothing is put to a vote by you: deleting or emptying a space is your own act, and a change to its schema lands in your own definitions only, under the publisher's layer, which outranks it. A network-wide schema change is the publisher's to make.

**Signed votes:** a network can set `requireSignedVotes` so every vote cast must carry a valid Ed25519 signature from the voting member (verified against its pinned signing key). Enable it once all members have published a signing key; if a member rotates its signing key, the new key is accepted with a rotation proof that references the previous one.

### Leaving a network

Click **Leave network** at the bottom of the network card. Your local data in the network's spaces is kept. A network that no longer carries any space (its last space was taken out) is not shown to anyone but the instance administrator, who alone can open it, change it and leave it.
