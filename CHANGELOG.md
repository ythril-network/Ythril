# Changelog

All notable changes to Ythril are documented here. This file covers the **current major series**;
earlier majors are archived under [`changelog/`](changelog/) and linked at the bottom.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [6.5.17] — 2026-12-31

**A maintenance and security patch: a file kept from a conflict is recorded like an upload, a sync that fetches from a member neither removes a file without a record nor sends one over a version it has not fetched, and a renewed token secret changes only its own token.**

| Changes on upgrade | Action |
|---|---|
| A file kept from a conflict under a new name, or saved to another space, sends the event `file.created`, as an upload does | A webhook that listens to `file.created` gets it too. Nothing to do for the files |
| A choice on a conflict that stores a file answers `409` when its space is wiped, deleted or renamed at that moment; the copy and the conflict stay | Make the same choice again later |
| Such a file counts as new from the moment of the choice, also for the time limit a space can set for files | Look at the time limit of the space if kept files have to stay longer |
| A file that was kept this way before the update has no record of its own: search does not find it | Upload it again to its place on this instance |

### Fixed

- **Security:** a renewed secret is stored on the token it was made for and on no other, and the old secret of a renewed or removed token opens nothing from then on.
- **Files:** a conflict copy that is kept under a new name over the REST API, or saved to another space, gets its record in the same step: search finds it, its content is analysed, and it is a file like an uploaded one.
- **Sync:** a sync leaves a file in place that has no record here. Where a member offers the same content, the member's record is taken over; where the member has none, the file stays as it is.
- **Sync:** where two members hold different files under one name and never agreed on a version, a sync that also fetches sends a file only once the other version lies here as a conflict copy. If the fetch fails, both files stay, and the next sync tries again.

### Added

- **Metrics:** `ythril_sync_file_arrivals_total` has the new outcome `not_fetched`: a file that is not sent in this sync while the member's version of it cannot be fetched.

## [6.5.16] — 2026-12-27

**A maintenance patch: the overview of a space stays small and quick, a deleted file stays deleted at every member, and request bodies are checked by a library without its known hole.**

| Changes on upgrade | Action |
|---|---|
| A schema with a text that fits its length limit only in the new count (most emoji are one character, no longer two) is refused whole by members on an older version; they keep the schema they have | Update every member. Until then keep such a text shorter |
| A stored schema over a new limit for its rules goes on working, but a save that carries all its types, as the settings page sends it, is refused. A member that gets such a schema keeps the one it has | Shorten the counts in the patterns that the refusal names, or hold fewer rules |

### Fixed

- **Security:** request bodies are checked by zod 4.6.7, without its known hole (GHSA-mrhx-c7xc-m3w5). `@ythril-network/schema` needs zod 4.6.6 or later.
- **Spaces:** what a space holds (`actualSchema` of its meta, the data model in the app) is listed up to 5,000 types and 5,000 relationships, those with the most records, beside every declared type. `notListed` numbers the rest. A name over 200 characters reads `(name over 200 characters)`.
- **Sync:** a file deletion made while the server's clock is behind a time it had shown before stays until every member was sent it.
- **Files:** an upload over 10 MB in the web client shows as done only when the server has stored the file. Where it could not, the file is sent once more, and then the row says that it was not stored and offers Retry.
- **Backups:** a backup that cannot be written to its end is reported as failed with the disk's error, and leaves nothing behind.
- **Import:** with encryption at rest, an import gives the disk space it used back when it ends.
- **Schemas:** rules have three more limits: at most 10,000 in the types of one schema, at most 10,000 parts in the patterns of one rule when their counts are written out, and at most 2,000,000 parts in those of all types saved together.
- **API:** on REST, the length limits for spaces, schemas, the schema library, tokens and networks count characters (code points), as MCP does: most emoji are one, not two. A change note keeps the old count. A webhook secret needs 8 characters in the new one; stored secrets stay valid.

## [6.5.15] — 2026-12-26

**A security patch for every instance that shares a network with others: a token made for another instance ends with an unfinished handshake and reaches only the spaces the two share, files that were created again stay, and known holes in the picture library are closed.**

| Changes on upgrade | Action |
|---|---|
| When an instance joins two networks here for the first time at the same time, one join can be refused with `409`, or it is not added when its vote passes | Generate a new invite for that one and join again. Joins one after the other are not affected |
| You added an instance by hand while its join by invite waited for a vote | The log of the start names its token `peer:… (handshake)`. Delete that one under Settings → Tokens. If the instance stops syncing, remove it from the networks you share and invite it again |
| During the update, more than one join of the same instance waited for a vote, or the token of a waiting join had been renamed | When a vote passes and the instance is not added, generate a new invite for it |
| An instance left its last network here while a join of it, entered by hand or begun before the update, waits for a vote | When the vote passes, the token it had ends. Remove it from the networks you share and invite it again |
| You went back to an older version and update again, and an instance was voted in meanwhile | It goes on with its token. The log of the start names that token once. If the instance does not sync with it, delete the token, remove the instance from the networks you share and invite it again |
| A token bound to another instance (`peerInstanceId`) was made or changed by hand | While the instance is a member, it reaches only shared spaces; admin rights and creating spaces stay. The start logs one with such rights, for all spaces, or hand-made for one not shared. Delete unneeded ones |
| A script signs in with a token bound to another instance | Give it a token without that binding. Making and renewing tokens, making invites and joining a network answer `403` with a bound one |
| `POST /api/notify` with the `instanceId` of the receiving instance answers `403` to any token but an instance administrator's; `ping` stays free | Give a tool of your own that sends such a notice an instance-admin token. Notices between members need nothing |
| On a tree, never remove your own parent to let it join again, as 6.5.14 advised: the two then name each other as parent. This holds for the rows above too | Follow "Joining a tree again" in `08a-invite-api.md`: the child leaves and joins again, and those right below it join again |
| Until every member runs 6.5.15, a member can still lose a file that was deleted before 6.0.0 and created again: the instance where it was created again has to leave the old deletion out, or the member has to refuse it | Update the instances that came from 5.x first, then the others |
| A file that a member lost this way comes back in a later sync where that member shares the space with one instance only, or has `merkle` on for the network. Both sides need 6.5.15 | If it stays missing, save it with a change on the instance that has it. Saving the same content does not help |
| A space with `softDeleteFileMeta` on, and an older file that was moved to the path, are not covered (since 6.0.0) | Save a missing file with a change on the instance that has it |
| With an external face service, a picture with more than five channels (rare, mostly TIFF from print or measuring) is stored but not searched for faces any more | Save it with three or four channels and upload it again |
| A restore or an import that would lose facts or links from before 5.0 is refused; a restore finds old links only after its start: abandon it then | Load the data on the version that wrote it, upgrade that instance to 6.5, start it, make a new backup or export. Tested with changed 6.5 backups |

### Fixed

- **Security:** the token of an unfinished handshake lives no longer than that handshake. When an instance that was in no network here becomes a member, its other unfinished invites, pairings and joins held for a vote end, except a pairing at its address on record.
- **Security:** at every door, REST and MCP as in sync, the token of a member reaches only the spaces the two share now, and writes only where the network lets that member send. An open event stream of a space follows. Administrator rights that somebody gave it stay.
- **Security:** a token bound to another instance makes no invite, joins no network and renews no token, as it makes no token.
- **Security:** a notice in the name of the receiving instance itself is taken from an instance administrator's token only. Any other token gets a `403`; a `ping` stays free. What members send each other does not change.
- **Security:** face recognition: pictures, uploaded or from a peer, are read by sharp 0.35.6, without known holes (GHSA-f88m-g3jw-g9cj, GHSA-rgj7-g3m4-5g8c, GHSA-wq5f-xc86-pv6w). It concerns servers with an image level of `recognition` or `auto`.
- **Networks:** an instance whose join waited for a vote while it joined a second network can sync both networks after the vote. Before, its token did not reach the spaces of the voted one.
- **Networks:** when this instance refuses its own join at the last step, the answer says that the inviting instance may list it as a member already. Its operator removes it there first. A new invite then works, if it comes from the address on record here for that instance.
- **Sync:** a file that was deleted on a release before 6.0.0 and created again no longer disappears at members that receive the old deletion late, and its bytes are no longer refused there.
- **Sync:** while a conflict on a file is open, the other member's version is kept beside yours once. Before, every sync could add the same copy and one more conflict. After any choice but "Keep incoming" it comes back once if that member still has it. Older copies stay until you resolve them.
- **Sync:** a file transfer from another instance that breaks off always ends as a failed transfer and is tried again in the next sync.
- **Media:** a stored file that cannot be read back always ends as a failed job for that file.
- **Backup and import:** a restore or an import that would lose facts or links from before 5.0 is refused, and the refusal names the way out. Before, it reported success while they were missing. Repeat one that was still running during the upgrade.
- **Upgrade from before 5.0:** when a space has facts in both `<space>_memories` and `<space>_facts`, the start's warning names the guide's steps that bring them over ("Facts in two collections", links page). Do them before a backup: a restore leaves the old ones out without a word.

## [6.5.14] — 2026-12-25

**A security patch for every instance that shares a network with others: a member's address changes only by its own word or an administrator's, and a vote round passes only with the votes it needs.**

| Changes on upgrade | Action |
|---|---|
| An address that another member changed here before the upgrade stays as it is (since 0.1.0) | Compare the address of each member under Settings → Networks with the one that member uses. The log line `Gossip: updated member` names members whose entry changed, also by harmless changes |
| Where an address was wrong, somebody else may know the tokens between the two instances | Remove that member from every shared network, then let it join again: the address is then right, both tokens are new. On a tree, never remove your own parent: leave the network, then join again under it |
| A member of two networks waits in the second while introduced there at an address not on record in the first | Ask it for its address. Wrong in the first: enter it as in the next row. Wrong in the second: once its members list the right one, leave it and join again (with a vote where it has one) |
| A member that moved is no longer found through the other members | Set `INSTANCE_URL` on it, and it tells its new address itself. If it cannot reach you, enter the address with an instance-admin token: `POST /api/sync/networks/:networkId/members` with `instanceId`, `label` and `url` |
| On a tree, an instance below a removed parent keeps that parent until its own operator acts | Leave the network there. To go on under another parent, join again after that |
| An instance that was removed by a vote and joined again before the upgrade still refuses the members (`401 ejected`) | Leave the network on that instance, then join it again |
| Each instance applies the rules below itself | Update every member |

### Fixed

- **Security:** the address and the name of a member change only when that member announces them, answers with them, or an administrator enters them. Another member's list no longer changes them. A different address in such a list is said once in the log.
- **Security:** no token goes to an instance that is already a member here unless the address it is introduced at is on record for it. Until then the pairing waits, and Settings → Networks shows why.
- **Security:** a pairing that ended before it was complete stores no member, and the token made for it is revoked.
- **Security:** a join or a removal passes only with a vote. On a tree, the path to the root decides alone only where this instance opened the round or knows the whole path. Otherwise every member has to agree.
- **Security:** a removal that another instance of a tree opened takes a member off your list only with your own yes.
- **Security:** a passed join puts the new member on the list only on the instance that opened the vote. In a closed or democratic network the others pair with it as before.
- **Networks:** the notice to a removed member goes to the address on record. An instance that has no record of the member sends none.
- **Networks:** an instance that was removed by a vote and joins the network again syncs with it again. Until now its members got `401 ejected` from it. One that joined again before this update leaves the network and joins it again.

## [6.5.13] — 2026-12-25

**A security patch for every instance: a request without a login can no longer stop a server that others can reach; update every instance, those the internet reaches first.**

| Changes on upgrade | Action |
|---|---|
| A `TRUST_PROXY` or `trustProxy` range such as `::ffff:10.0.0.0/8` (IPv4 in IPv6 form, prefix below 96) matches no IPv4 address any more; it trusted every client | Write `10.0.0.0/8` before the upgrade, or your proxy is not trusted: with `requireEncryptedTransport` requests then get `403` |
| A plain IPv6 range in `TRUST_PROXY` or `trustProxy` that was meant to cover IPv4 proxies too, such as `::/1`, matches no IPv4 address any more; no `::ffff:` range matches a plain IPv6 address such as `::1` | Write the IPv4 range too. List a proxy with an IPv6 address by that address |
| A request body with `Content-Encoding: zstd` is read where the server's Node.js can; until now it got `415`; the space import still answers `415` | None |
| Rare `Content-Type` headers are read differently: with `charset` given twice the first one counts, and `application/json;` with nothing after the semicolon is read as JSON | None for usual clients |

### Fixed

- **Security:** a fault that let a request without a login stop the server is closed (body-parser 2.4.0, GHSA-27r3-jxmh-p828). This concerns every server that others can reach.
- **Security:** a fault that left memory behind on the server is closed (compression 1.8.2, GHSA-vc2v-76pw-4v95). This concerns every server that others can reach.
- **Security:** a `TRUST_PROXY` range written as an IPv4 address in IPv6 form no longer trusts every client (proxy-addr 2.0.8, GHSA-jqcg-44mw-7w3h).

## [6.5.12] — 2026-12-25

**A patch against data loss in every network that syncs files: a file you edited is no longer replaced with a member's older version because an upload that never arrived was taken as delivered.**

| Changes on upgrade | Action |
|---|---|
| A file that a sync replaced with a member's version stays replaced (since 5.5.0) | Search the server log for `FILE_REPLACED`: each line names the path and the member. Such a line is also written when only the member had changed the file, which is right. Where an edit is missing, upload it again |
| An edit from the last sync before the upgrade can still be replaced once, in the first sync after it | Look for `FILE_REPLACED` in the log of that first sync, and upload a missing edit again |
| A file deletion that a member never took can be forgotten here, and the file can come back from that member (since 2.2.5) | Delete the file again |
| A member that still runs an older version can still lose an edit of its own this way | Update every member |
| Not repaired: while you and a member hold different versions of a file that both changed, every sync stores the member's version beside yours once more | Put the same version on both members, then delete the extra copies |
| A token that may join no network gets `403` at once when it tries to join one; until now the inviting instance was called first | None |
| Not repaired: an edit saved on a member in the seconds in which another member's upload of the same file arrives there can be lost; for a large file the time is longer | None now; the next release after the 6.5 versions repairs it |

### Fixed

- **Sync:** an uploaded file counts as delivered only when the member's own answer says so. Until then the file here stays, and it is offered again at the next sync.
- **Sync:** a member on a newer version that keeps its own copy of a file is understood. Your file stays, and the member's version arrives beside it as a conflict copy.
- **Sync:** a file deletion is offered to a member again until the member has answered for it.
- **Security:** the size limit for an answer from another server (`YTHRIL_MAX_UPSTREAM_RESPONSE_BYTES`) holds while the answer arrives, and an answer that breaks off is an error, no longer an empty one.
- **Networks:** a token that may join no network is refused before the inviting instance is called.

## [6.5.11] — 2026-12-24

**A patch against data loss: two changes of one record at the same moment both stay, a save in the web client sends only the properties somebody changed, and a restore beside a rename no longer empties the space.**

| Changes on upgrade | Action |
|---|---|
| What was lost when two calls changed one record at the same moment stays lost: tags (since 0.1.0), property values (since 0.2.0), links (a file's beside a move since 4.0.0, all since 5.0.0) | Check records that several programs write at once, and send again what is missing |
| A space that a restore emptied beside a rename stays empty (since 6.0.0) | Back up now. Then rename the space to its old id and restore the older backup. This sets **every** space back: what was written since stands only in the new backup |
| An edit, a merge of two entities or the removal of one link that lost against other writes eight times in a row answers `409` `write_race_lost`. Until now an edit then answered `404` for a record that is there | Send the call again |
| The second of two calls that remove the same link at the same moment answers `404`, no longer `204` | Treat it as "already removed" |
| A member of a network that still runs an older version can still remove a link that another call added at the same moment, and that removal reaches every member | Update every member |
| Not repaired: a link removed from a file while the file is being moved, or after a restart cut the move off, can come back at the new path | Remove it again after the move |
| Not repaired: links set through a file's details while the file is being moved stay at the old path, and the call answers `404` | Set them again at the new path |
| Not repaired: after a restart cut off a file's move, a new file at the old path can show the moved file's links. A new version at the new path can miss a link added during the move, and can lose all links while the old path has a record | Check the links of the files at both paths |
| Not repaired: a file uploaded again at its path while its deletion still runs can lose the new description, tags and properties and its processing; the file itself stays | Upload it again once the deletion has answered |
| Not repaired: saving a record under its existing id, with a save tool or a create call, can replace what a sync stored in it at the same moment under the same version | Change existing records with the update calls |
| Not repaired: a save still sends the form's name, description and links, a fact's or chrono entry's tags, and start values nobody chose; they replace what was stored elsewhere meanwhile | Reload the page before you edit a record that something else writes to |

### Changed

- **Links:** with strict linkage, adding a link is no longer refused when another link of the same record points at something that is gone.

### Fixed

- **Records:** two edits of one entity, fact, chrono entry, edge or file's details at the same moment both keep the properties they set, for entities and edges the tags too. The later one overwrote the other, and both answered success. An edit that meets a sync is covered too.
- **Records:** a merge of two entities keeps what another call stored in one of them while the merge ran.
- **Records:** an edit or the resolving of a version conflict no longer brings back the text of a chrono entry that the retention period cleared in the same moment.
- **Files:** writing a file again while its record is being removed leaves a file with its record; the record was missing.
- **Links:** adding or removing one link changes that link only, also when the face recogniser adds it. A link that another call added at the same moment was removed, on every member of the network, and one that another call removed came back.
- **Links:** a link added to a file during its move stands at the new path; it was removed. A move that stopped halfway and is finished later keeps every link. A file whose record had moved keeps the links it had before the move when a new version is uploaded at the new path; it lost them all.
- **Links:** a link gets a version above a deletion of the same link that arrives while the link is being written. The other members of the network refused such a link, and it stood on one instance only.
- **Restore:** a restore asked for while a space was being renamed emptied that space and ended as completed. It is now refused with `409` `restore_rename_stands` until the rename has ended.
- **Restore:** beside a rename that stopped part way, a restore leaves that space as it is, restores the other spaces, and its report says why. The same holds for a space whose rename ended after the restore was asked for. Until you abandon that restore, only an instance admin can use the instance.
- **Web client:** a save sends only the properties somebody changed in the form. It sent all of them, and an older value on the form replaced one that a tool, another tab or a synced instance had stored meanwhile. This holds for the record form and the JSON window.
- **Web client:** a property that somebody removed elsewhere, or that a change of type removed, no longer comes back with the next save of an open record.
- **Web client:** a property marked "not declared" keeps its value when it is renamed to a property the type declares. That property's start value, such as 0 or "false", was saved in its place, with no message. The upgrade does not restore a value lost that way.
- **Web client:** a text typed in one record is no longer taken for typed in the next record that is opened, where it could be stored as a number.
- **Web client:** a number stored as text stays text when its field holds an unreadable entry, such as "5-10", and the record gets another type.
- **Web client:** a value typed by hand is stored as the number, date or yes/no that the record's type declares, also when choosing that type is the last step before the save. It was sent as text, which a strict space refused.
- **Web client:** answering no to the question about removed properties no longer changes the type of another record that was opened meanwhile.
- **Web client:** a value typed before the name of its property is no longer lost when the record gets another type.
- **Web client:** renaming a property no longer leaves its value field empty while a value is still stored under it.

## [6.5.10] — 2026-12-24

**A patch against damaged properties in every release up to 6.5.9: saving a record in the web client no longer turns numbers and yes/no values into text, removes a property that was stored elsewhere meanwhile, or keeps the old value of a field somebody emptied.**

| Changes on upgrade | Action |
|---|---|
| Numbers and yes/no values that became text stay text (since 1.0.1) | `filter` with `{"properties.<key>": {"$type": "string"}}` lists the records of a space where one is text; store the value again through the API or a tool, the property rows keep a text as text |
| Texts in a number or yes/no property stay replaced: "5 kg" became 5, "yes" became `false` (since 1.0.1) | No filter finds them. Check such properties in records that people edited in the web client |
| Properties that a save removed stay removed: the second of an open record (since 6.0.0), any of a fact (up to 2.4.0) or chrono entry (2.0.0 to 2.4.0; 0.10.0 to 0.10.2 in the Graph page's JSON) | Check records edited in the web client while something else wrote to them; store what is missing |
| Texts and dates that somebody emptied are still stored (since 1.4.4); a fact holds an empty text instead | Open the record again, empty the value and save; in a fact, take the property out. Neither removes a property with a dot in its name |
| Numbers that somebody emptied or mistyped are stored as `null`: in a fact or edge (since 1.0.1), a chrono entry (since 2.0.0), an entity (1.0.1 to 3.4.0) | `filter` with `{"properties.<key>": {"$type": "null"}}` lists them. Take the property out in the web client, or with `deleteFields` |
| Not repaired: a save still sends every value the form shows, also a start value nobody chose, and replaces one that was stored elsewhere meanwhile | Reload the page before you edit a record that something else writes to; opening the record again can show an older state |

### Fixed

- **Web client:** editing one property of a record no longer turns the undeclared numbers and yes/no values of its other properties into text, for example 5 into "5".
- **Web client:** a stored or typed value that does not fit its declared type stays as it is until somebody edits it. "yes" in a yes/no property became `false`, "5 kg" in a number property 5. The row of a number or date now shows such a text; it was empty.
- **Web client:** an edited number or yes/no value without a declared type keeps its type when the new text fits it.
- **Web client:** a property whose name begins or ends with a space is no longer renamed when another property of the record is edited.
- **Web client:** emptying an optional text or date removes it when the record's type declares properties. The save succeeded, but an entity, edge or chrono entry kept the old value, and a fact stored an empty text. A property with a dot in its name still keeps its value.
- **Web client:** an optional declared number can be emptied too. The save of an entity was refused with an error; a fact, edge or chrono entry stored `null`.
- **Web client:** a number or date that the browser cannot read, such as "5-10", is marked in its row, and saving keeps the value from before. Such a number was treated like an emptied one.
- **Web client:** the second save of an open entity, edge, fact or chrono entry no longer removes a property that was stored elsewhere after the page had read the record.
- **Web client:** a property that is added and taken out again in the drawer is removed also when the first save was stored but its answer was lost.

## [6.5.9] — 2026-12-24

**A security patch: when a model server refuses a call and repeats the key it was sent, people who may only read a space no longer see that key, neither in the answer to a search nor in a stored error message.**

| Changes on upgrade | Action |
|---|---|
| Every earlier release could show such a key in a search, which leaves no trace. It needs a provider that repeats keys; no real provider was tested | First replace the key, at the provider and in the settings, if yours repeats keys or you find one below: every copy is then worthless |
| The first start repeats the failed embedding jobs of records, which replaces their messages (since 2.8.0); a restart drops those of ingest runs (since 5.2.0) | Look before you upgrade: the `lastError` of each job in `list_embed_jobs`, waiting ones included, and `ingest_status` |
| A failed file keeps its message (since 1.3.0) until it is repeated | Find it with `filter` on `files`, field `mediaJobError`; after the upgrade `retry_embed_media` repeats a space's failed files |
| Network members that fetched a file's details were sent its message too. From 5.5.0 on they do not store it; one that ran 4.0.0 to 5.4.3 may still hold it | Look through the files of such a member the same way. Repeating may not remove it there: the failed job was the other instance's |

### Changed

- **Docs:** changed: the brain operations and media embedding pages. The first said that a retry's audit entry holds the failure's message; it does not.

### Security

- **Models:** a search, and a save that embeds before it writes, answer the refusal of the embedding server with `[key]` where it repeated a key.
- **Models:** the stored messages show `[key]` too: those of records' embedding jobs, of files and of ingest runs. This holds for every model key of the settings or the environment.
- **Models:** the stored message about an answer that is no valid JSON says so, and quotes the answer only when it is short, with `[key]` for a key.
- **Models:** a password or a key inside a web address is hidden in these answers and in the message of an ingest run.

## [6.5.8] — 2026-12-24

**A patch against data loss in every release from 5.0.0 to 6.5.7: saving a fact, a chrono entry or a file's details in the web client no longer detaches the links it had when it was opened.**

| Changes on upgrade | Action |
|---|---|
| Links lost in the web client stay lost; no edge between entities was removed | Check facts, chrono entries and files saved in the web client on 5.0.0 to 6.5.7 for links that are missing or wrong, first those saved from the Graph page or saved twice, and correct them |
| Fields overwritten by such a save stay overwritten | Check records of every kind, edges included, for fields of the record that was opened right after them, and files for an emptied description or tags or those of another file |

### Fixed

- **Record drawer:** a fact or a chrono entry opened from the Graph page keeps its links when it is saved; the first save there detached every linked entity, and adding a linked fact to a chrono entry replaced those it had.
- **Record drawer:** a fact or a chrono entry saved, closed, opened again and saved keeps its links; the second save detached every linked entity. Opened again before the first save is done, it still shows the old text, and saving that takes off what the first save added.
- **Record drawer:** a record opened while the one before it is still being saved stays open; the earlier record took its place, and the next save wrote the opened record's fields and links onto it.
- **Files:** a file keeps its linked entities, facts and chrono entries when its details are saved a second time without opening it again; that save detached them all.
- **Files:** details that could not be read are not saved over, and the form says why; the save replaced them with an empty form and detached every link. While they are being read, Save cannot be pressed; a file opened again while its save runs is read once more after it.
- **Files:** details are saved to the file that was opened; after a change of folder they, links included, went to the file of the same name there, and a late answer could fill the form with another file's details.

## [6.5.7] — 2026-11-26

**A security patch: on a pub/sub network only the publisher decides a network vote, so a subscriber can no longer change the network's schema or remove a member for everyone.**

| Changes on upgrade | Action |
|---|---|
| A pub/sub subscriber's schema edit answers `200` and stays in its own definitions, not `202 vote_pending`; `targetNetwork` on it is refused `400` | Change the network's schema on the publisher, and upgrade the publisher: an older one still passes a subscriber's round |

### Changed

- **Docs:** changed: network types, the sync protocol, the spaces, schema and networks API pages, the settings guide and decision 12.

### Security

- **Networks:** on a pub/sub network only the publisher's cast decides a round: a subscriber's yes or veto counts nothing, and the publisher adopts and passes only rounds it opened. Every 6.5.x let one subscriber change the network's schema for every member.
- **Networks:** a pub/sub subscriber's schema edit lands in its own definitions, opens no round and never reaches the publisher; the publisher's schema outranks it.
- **Networks:** a join or removal round on a club or pub/sub network, and a space addition on a pub/sub one, is never adopted and never passes. A club round passes on its proposer's yes: any member's yes passes that member's own round.
- **Networks:** a pub/sub publisher takes no cast on a round it did not open (`409 round_not_opened_here`); a round a subscriber opened on an older release ends at its deadline.
- **Networks:** rounds that passed before this release stand. On a publisher, a `passed` outcome on `vote-outcomes` with `yes: 1`, `eligible` above 1 and another member as `subjectLabel` is one; an edit on the publisher puts its schema back.

## [6.5.6] — 2026-11-20

**A security patch: a `HEAD` request is now checked and audited as the `GET` of its route, and the audit log records a request however its path is spelled.**

| Changes on upgrade | Action |
|---|---|
| A request that no rights rule decides is refused `403` with `code: "route_unclassified"`; no route of this release meets it | None; report one if you see it |
| A `HEAD` of a stored file, an event stream, a space's completeness or an export answers its headers only, and is recorded in the audit log | None |

### Changed

- **Docs:** changed: the tokens API and audit log API pages.

### Security

- **Rights:** since 2.6.0 a `HEAD` skipped a space's area rung on path-scoped reads: a token reaching the space read an area's statuses and headers (file size, name, type), unaudited. `HEAD` is now checked and audited as `GET`; a request no rights row decides is refused `403 route_unclassified`.
- **Audit:** a request is now audited whatever the casing of its path or a trailing slash (a write under `/API` left no entry); a `HEAD` of an export reads nothing and counts no documents as sent.

## [6.5.5] — 2026-11-08

**A patch release: in a bulk write, an edge now follows what its records finally did when one of them lost a race with another request, and an edge with two new ends is stored only when both were written.**

| Changes on upgrade | Action |
|---|---|
| A bulk edge whose record or other end in the same call was not written is no longer stored; its row and the `bulk.write` webhook's counts say so | Resend the failed record with its edges |

### Changed

- **Docs:** changed: the brain API, bulk write and write semantics pages, and the `save_bulk` tool description.

### Fixed

- **Brain:** a bulk edge follows its records' final outcome: stored when a record lands on its re-try after a lost race, not stored when the record or either `$ref` end fails.
- **Brain:** a bulk item whose record another request deleted mid-call is written as a new record; `refs` and its edges name the new id.

## [6.5.4] — 2026-11-07

**A patch release: rewriting a file keeps the properties you did not send, a peer's token can no longer store a file as this instance's own, and a failing storage answers as a fault instead of as an empty folder.**

| Changes on upgrade | Action |
|---|---|
| A file rewrite (`write_file`, `POST /api/write_file`, the upload) merges its `properties` over the stored ones; `properties: {}` keeps the bag | Remove a key with `update_file_meta` `deleteFields` |
| A peer-bound token's upload that carries `description`, `tags`, `properties` or `ttlDays` is now `400` (it was ignored) | Send a peer's bytes alone; metadata arrives by metadata sync |
| Listing or reading a file whose storage fails now answers `500` `file_system_fault` (it answered an empty listing, `404` or `File not found`) | Treat that `500` as a server fault to report |

### Changed

- **Files:** a rewrite of a file merges the `properties` it sends over the stored ones, as `update_file_meta` does; `description` and `tags` still replace.
- **Files:** a peer-bound token's upload that carries file metadata is refused `400` before anything is stored; it was ignored.
- **Files:** `list_dir`, `read_file` and the REST listing and download answer `500` `file_system_fault` when the storage fails, not an empty listing or "not found".
- **Docs:** changed: the files guide, write semantics, MCP, personal views, tokens, sync and the sync protocol, auth and limits, setup, audit log, upgrading and user guide pages, and the contribution guide.

### Security

- **Tokens:** a peer-bound token can no longer store a file as this instance's own upload through `write_file` (`403`, and the tool is not listed for it).

## [6.5.3] — 2026-11-07

**A security patch: the bundled database stops writing its root password to a log file on its volume; delete the file an earlier 6.4 or 6.5 left there.**

| Changes on upgrade | Action |
|---|---|
| The bundled database no longer writes `runner.log`; one left on `ythril-mongo-logs` by 6.4 to 6.5 holds the database password | Delete it: `docker exec ythril-mongo rm -f /var/log/mongodb/runner.log` |

### Changed

- **Docs:** changed: the hosting guide (where a refused mongot heap setting is logged; its log command works under any compose project name) and the dependencies guide (volume names start with the project name).

### Security

- **Database:** the bundled database no longer writes its root password in clear text to `runner.log` on its log volume.

## [6.5.2] — 2026-11-07

**A patch release: a dialog you have typed into asks before Escape, the X or Cancel throws your draft away, and the release gate checks that a release is dated the day it is tagged.**

### Changed

- **Docs:** changed: the UI primitives guide (a dialog's own dismiss is guarded too) and the contribution guide's release steps (how a release is dated).
- **Releases:** the release gate refuses a tag whose CHANGELOG section is not dated the day the tag is cut (Europe/Berlin calendar), and warns before the tag when the date is not today.

### Fixed

- **Client:** pressing Escape, clicking the X or Cancel on a dialog you had typed into no longer throws the draft away silently; it asks first, and keeping the draft leaves the dialog open.

## [6.5.1] — 2026-11-07

**A patch release: Ythril stops using the MongoDB driver's client-side timeout, whose timeouts could hand one call another's answer, and moves to driver 7.8.0, with every database call still ended at its bound.**

| Changes on upgrade | Action |
|---|---|
| A `timeoutMS` in `MONGO_URI` has no effect; the server says so once at start | Remove it; `YTHRIL_WRITE_TIMEOUT_MS` is the bound |
| A `mongodb+srv` connection string's hosts are checked against its domain | None, unless your SRV record points outside it |

### Security

- **Database:** no database call uses the MongoDB driver's client-side timeout any more, whose timeouts could leave one call's answer for another (CVE-2026-119179); calls are ended by the server's deadline and Ythril's own backstop.
- **Database:** the MongoDB driver is 7.8.0, which also checks that the hosts a `mongodb+srv` record names belong to its domain.

### Changed

- **Docs:** changed: the hosting guide (`MONGO_URI`, `YTHRIL_WRITE_TIMEOUT_MS`), the storage page of the user guide, and the contribution guide's npm publishing steps.

## [6.5.0] — 2026-11-07

**A minor release: security fixes for space rights, AI connector approval and database answers reaching the wrong call, bounded model and sidecar answers, recall and scans that say when an index missed or is not ready, passages split to the embedder's size, and clearer Brain and Settings pages.**

| Changes on upgrade | Action |
|---|---|
| The `doc-render` and `doc-office` images are `0.2.0`; an existing `0.1.0` image is not rebuilt by `docker compose up` alone | Run `docker compose up --build` (or `pull`) once |
| The `route` label of `ythril_http_*` metrics is the full route pattern (`/api/tokens/:id`), not the router's own part (`/:id`); an unmatched path is `unmatched`; a request refused before any route carries its mount path | Update dashboards and alerts keyed on the old labels |
| A network with no spaces left is seen, left, updated and deleted by the instance admin only; a non-admin token gets `404` | None; ask the instance admin |
| A sync that times out (`504`) or fails (`500`, `503`) answers the members it had finished, `refused` and `membersTotal` | Read them; `ok: false` and the status are unchanged |
| A page over `RENDER_MAX_PIXELS` (40 megapixels) renders at a lower DPI (`dpiUsed`), and below 72 DPI is skipped; a render answer past `RENDER_MAX_RESPONSE_BYTES` (128 MiB) ends with `truncated: true` | For larger pages at full DPI, raise both with `DOC_RENDER_MEM_LIMIT` |
| Calls that were refused (`401`, `403`, `429`) or named a space this instance does not have are no longer counted as space activity | None |
| A document passage stored earlier that is over `embedding.maxInputBytes` (6000 bytes) is not embedded as a cut text; its embed job ends `failed` at once | Run `retry_embed_file` on each file `list_embed_jobs` names; it converts the file again |
| AI connectors approved earlier by a peer-bound token keep working | Find them in the `mcp.oauth.consent` audit rows (resolve the approving token with `GET /api/tokens`), treat one whose approving token is gone as suspect, and revoke them |

### Added

- **Tokens:** a connector's record says which token approved it (`approvedByTokenId`), and the token list marks peer-bound tokens and the approver of each connector.
- **Rendering:** `RENDER_MAX_PIXELS` and `RENDER_MAX_RESPONSE_BYTES` for both render sidecars, shown in their health answer.
- **Embedding:** `embedding.maxInputBytes` (default 6000, 512 to 65536) sets the most bytes one embedder request may carry; document passages are split to it.
- **Metrics:** `ythril_embed_jobs_failed_total`, `ythril_embed_input_cut_total`, `ythril_conversion_chunks_unembedded_total` and `ythril_recall_undecided_total` (filtered recalls that could not tell whether the index missed a match).
- **Metrics:** `ythril_scan_holds_total` counts the types a background scan held over a vector index that was not ready, by scanner.
- **Schema:** the schema package is published to npm as `@ythril-network/schema` from 6.5.0, by the release workflow through npm trusted publishing with provenance (no npm token is stored); the first version is published by hand once, and the steps are in the contribution guide.
- **Schema:** `spaceMetaFromTypeScript` in `@ythril-network/schema/from-typescript` reads a space's schemas back from TypeScript with the app's own `typescript` (an optional peer); what it cannot read is refused by name, what the source cannot carry is in `notRead`.

### Changed

- **Networks:** a network whose spaces were all removed is the instance admin's alone, as one with spaces is; a join that would carry no space is refused for a non-admin.
- **Sync:** a waited sync that times out or fails says which members it had finished; the all-networks MCP sync records every network's answer instead of stopping at the first failure.
- **Embedding:** an embedder's HTTP 413 ends the embed job at once (a 400 keeps its attempts); an input over the ceiling reaches an HTTP embedder as its beginning; a whole-document vector is made from the beginning of the text.
- **MCP:** `retry_embed_file` converts a file that completed again, to split its passages.
- **MCP:** each budgeted tool's `maxChars` says how its first item is treated (returned whole above the ceiling, or split at it for `read_file`) and names its continuation field.
- **Media:** the Validate step shows as working, or warns with the vision steps when no vision model is set; a dimmed step says it will not run.
- **Media:** a replaced file's old caption, faces and passages stop matching when its new analysis starts, or at once when the new bytes are not analysed.
- **Files:** a file written with other bytes drops, in the same write, the description, excerpt and search text its old bytes made; a description a person wrote stays.
- **Settings:** a refused sync is a translated message; the tokens page shows its summary after the list; the server log colours a line by its own level only.
- **Spaces:** turning embedding suppression on asks before Save, and says Save removes the stored text vectors and Backfill restores them.
- **Tooling:** the changelog check covers `sidecars/` and `scripts/`; `npm run test:up` first clears a test stack left by a run without a project name.
- **CI:** a pull request whose exact tree already passed a Full run reads that run's results instead of running every suite again; the `ci:full` label forces the whole graph.
- **Schema:** the package is named `@ythril-network/schema`: a packed tarball is `ythril-network-schema-<version>.tgz`, and the header of the TypeScript it writes and the refusal of its from-typescript entry carry the new name.
- **Releases:** the release gate refuses a tag that differs from the version of the manifests, and a prerelease tag is no longer marked Latest on GitHub.
- **Docs:** changed integration guides: hosting, upgrading, auth and limits, recall, brain operations, choosing a search, files, conversion pipeline, media embedding and face recognition.
- **Docs:** changed integration guides: spaces, schema, tokens, networks, sync, MFA and conflicts, setup, audit log, duplicates and webhooks, and MCP.
- **Docs:** changed user guide pages: getting started, Brain, files and schemas, settings, media and embedding, storage, and connecting an AI assistant; and the workstation mode guide.
- **Docs:** changed: the contribution, testing and UI primitives guides, the dependencies note, the decisions index with records 10, 19 and 20, and the `@ythril-network/schema` README.

### Fixed

- **Rate limits:** three busy tokens behind one address no longer trip the per-address flood backstop; it counts only requests no token's own limit meters, and its `429` says so.
- **Recall:** a filtered recall the vector index answered with nothing said nothing over an absent, dropped or lagging index; it now says `index_not_ready` or `filter_window` when an older record satisfies the filter, and stays a plain empty answer when none does.
- **Contradictions and duplicates:** a contradiction scan passed over records searched on an unready index and showed a clean queue; it now keeps its place until the index serves. A hold 20 hours old is warned, scan answers name held types (`indexHeld`), and a deleted space loses its scan cursors.
- **Embedding:** a table, fence or long line larger than an HTTP embedder accepts was sent whole and refused, leaving its passage with no vector; it is split at row or line breaks.
- **Media:** a file written again with other bytes while its job ran was analysed under the old run's claim, and its old caption and faces stayed; its job is now a whole new run, a few seconds after the last write, and the old run writes nothing more.
- **Media:** a retry kept what a deferral had carried over, such as the stored caption; a retry is a clean run, and never takes a job a worker has just claimed.
- **Media:** a file whose new analysis could not be queued read `pending`; it reads `failed` with the cause.
- **Faces:** a face the gallery could not answer for (index unavailable, deferrals spent) lost the label it had; it keeps it, matched by box overlap and only from the same bytes. A face the gallery answered no one for stores no label.
- **Metrics:** `ythril_faces_stored_unmatched_total` counts faces the gallery could not match, a kept label included; `ythril_media_jobs_retried_total` includes superseded runs.
- **Unsaved changes:** leaving a page lost an unsaved edit everywhere but Spaces. Every page now asks first (sidebar, Back, reload, the Brain's tab and space switches), including a space's retention and embeddings settings.
- **Graph:** Retry was not clickable after a graph had been drawn; the stale graph, its counts and its controls are hidden while the error shows.
- **Rendering:** a render window the sidecar ended early skipped the pages in between.
- **Translations:** the retention line and nine other summaries kept the language of their first render; German and Polish said "Ausweis"/"dowód" for an ID; nine model fields had no input type.
- **Accessibility:** the local-store badge, the suppression notices and the read-only rights matrix are announced to a screen reader.
- **Docs:** `PUT /schema` on a networked space is a vote whose passed result is applied as a merge; the guides said it applied directly.

### Security

- **Database:** a timed call the MongoDB driver gave up on after sending no longer leaves its answer for the next call on that connection, which could read another caller's documents (CVE-2026-119179).
- **Second factor:** five wrong codes in 15 minutes now lock the token (and a trusted address) with `429 MFA_LOCKED`, a correct code included; an `mfa.locked` audit row and two `ythril_mfa_lockout*` metrics report it. Replayed or stale codes are not counted.
- **Rights:** a request path in a different letter case (`/Api/Brain/...`) skipped a space's area rung: a token without that rung could read the area. The rung is now asked of the registered route.
- **MCP connectors:** a peer-bound or schema-library token could approve an AI connector that then outlived the peer's revocation; both are refused (`403`) at consent and at token creation.
- **Logs:** a URL's password stayed in a log line when the scheme followed a digit or one of `+ . -`, or after an `@` inside the password; both are redacted.
- **Models:** a model server's error message is cut at 200 characters in errors and stored job failures, and an embedding endpoint's password is redacted from its address.
- **Activity:** unauthenticated calls naming invented space ids grew the activity counters without bound; only configured spaces are counted.
- **Metrics:** paths no route matched each minted a `route` label; they share one label now.
- **Workstation:** the networks setup script writes `.env` and the local connector token owner-only (`0600`) and never passes the token as a command-line argument.

## [6.4.0] — 2026-11-03

**A minor release: recall and similar answer with what they can find and say so while a search index builds or cannot serve, the search process's heap and logs are the operator's to set and read, a token's default rate limit is 1200 a minute, and `@ythril/schema` types a space's schemas.**

| Changes on upgrade | Action |
|---|---|
| The first start recreates the database container and every search index rebuilds; recall and `similar` answer `degraded: ["index_not_ready"]` with fewer old records until each index serves | Expect it; ask again once serving |
| A recall or `similar` over an index that is re-initialising or rebuilding answers `200` with `degraded`; it answered `503` | Read `degraded`; keep handling `503` for a dead search process |
| `degraded` gains `index_not_ready` and `index_unavailable` on recall, `similar` and the ingest run | Treat an unknown reason as degraded |
| A token with no limit of its own gets 1200 requests a minute; it got 300 | None; set a token's own limit to change it |
| New setting `YTHRIL_MONGOT_HEAP_PERCENT` (default 25, sensible range 1-90); changing it recreates the database container | None; raise `YTHRIL_MONGO_MEM_LIMIT` as spaces grow |
| New volume `ythril-mongo-logs`; `docker logs` still shows nothing for the database container (its logging driver is `none`); its search process and runner write `mongot.log` and `runner.log` to the volume, and neither file rotates | Read them there; truncate them when large |
| `index_not_ready` that lasts for hours means a lost index, which the server does not recreate | Run the space's **Rebuild search indexes** |

### Added

- **Schema:** `typesOfSpaceMeta` in `@ythril/schema` turns a space's type schemas into TypeScript types for its properties, and reports what the types cannot carry (rules, naming patterns, unresolved `$ref`s).
- **Hosting:** the search process's heap is a setting, `YTHRIL_MONGOT_HEAP_PERCENT` (default 25, the JVM's own default made visible), as a share of `YTHRIL_MONGO_MEM_LIMIT`. Changing it recreates the database container.
- **Hosting:** the bundled database keeps `mongot.log` and `runner.log` on a new volume, `ythril-mongo-logs`. Neither file rotates; the hosting guide gives the sizes and the truncate command.
- **Metrics:** `ythril_faces_stored_unmatched_total{reason}` counts faces stored unlabelled while the face gallery could not answer (`index_unavailable`, `deferral_spent`).

### Changed

- **Limits:** the default rate limit is 1200 requests a minute per token, up from 300. A token's own limit and `YTHRIL_RATE_LIMIT_PER_MINUTE` still win; a request with no credential stays at 300.
- **Faces:** an image whose face gallery cannot answer yet, in a space with a labelled face, is deferred: it runs again a minute later without spending a retry, and reuses its stored caption. Deferral stops after 30 minutes; the face is then stored unlabelled.
- **Faces:** a face index that refuses every search (for example one of another width) stores the face unlabelled at once, and the image job completes.
- **Recall:** a recall over records whose vector index is absent or still being built now carries `degraded: ["index_not_ready"]` and keeps what recent writes, keyword search and other collections found. A new or empty collection answers with no reason.
- **Recall:** an index that refuses for another reason (a dimension mismatch, a failed index) is left out with `degraded: ["index_unavailable"]`, instead of a 503 for every space. A dead search process is still a retryable 503.
- **Recall:** only the states the search process reports while it builds an index, and an absent index, are read as "not ready yet". A failed or stale index, and any message that merely mentions a search index, no longer read as an empty collection.
- **Similar:** `similar` (MCP, and REST `/api/brain/similar`) returns `degraded` when its matches may be incomplete, and one broken index no longer fails a cross-space `similar`. It does not count toward `ythril_recall_degraded_total`.
- **Metrics:** `ythril_recall_degraded_total` counts each reason once per recall, not once per collection that gave it.
- **Duplicates:** the duplicate scanner scans again, once the index serves, the records it read while the index was not ready; on `index_unavailable` it moves on.
- **Ingest:** an ingest run whose entity matching read an incomplete index completes and lists the reasons in a new `degraded` field on the run, instead of failing on one refusing index.
- **Hosting:** on the first start after the upgrade the database container is recreated (new settings and volume), and every search index is rebuilt; recall answers with fewer records and says so until each one serves.
- **Docs:** the hosting guide gains the search process's heap, the `ythril-mongo-logs` volume, reading a database stop and truncating the logs; the dependencies note and the workstation mode guide name the volume and the setting.
- **Docs:** the recall, choosing-a-search, authentication and limits, MCP, ingest, setup (metrics) and spaces guides carry the new reasons, the `200` in place of a `503`, the new metric and the new default rate limit.
- **Docs:** the brain operations, media embedding and duplicates guides and the `@ythril/schema` README say what an index that is not ready or refuses does, and the README lists the reasons `typesOfSpaceMeta` reports.
- **Docs:** the space schemas guide documents `typesOfSpaceMeta`; the face recognition guide and the user guide's Brain, Settings, Media Processing and Storage pages say what an unready index shows and how to repair it.

### Fixed

- **Faces:** a photo uploaded while the face index was rebuilding, or while it did not exist, was recorded as a stranger for good in a space whose gallery had labelled faces: the gallery now waits for the index instead, as the face recognition guide promised.

## [6.3.2] — 2026-11-02

**A patch release: the space-schema vocabulary and its validator are the `@ythril/schema` package, and the schema dry run refuses a `$ref` to a missing or wrong-kind library entry as the save does.**

| Changes on upgrade | Action |
|---|---|
| The schema dry run (`POST /api/spaces/:id/validate-schema`) answers `422` with the save's sentence for a `$ref` to a missing library entry or one of another kind; it answered `200` | Handle `422` |
| `ToolRefusal` statuses on MCP `schema_validate` gain `422` (they were 400, 403, 404, 409, 410, 429) | Handle the status |

### Added

- **Schema:** `@ythril/schema` (in `schema/`) carries the space-schema types, limits and validator: `validateSpaceMeta` checks a space meta offline with the server's own refusals. The server imports it.
- **Schema:** `@ythril/schema` is licensed Apache-2.0, with its own `LICENSE` and `NOTICE`.
- **Schema:** `libraryRefRefusal` answers the `$ref` refusal alone. A direct parse outside `withSchemaLibrary` throws "no schema library installed" instead of reading an empty library.

### Fixed

- **Schema:** the schema dry run (`POST /api/spaces/:id/validate-schema`, MCP `schema_validate`) refuses a `$ref` to a missing library entry, or to one of another kind, with `422` and the save's own sentence, as the save does.
- **Embeddings:** a document whose text finishes embedding quickly is no longer left showing pending: the file row is marked before its job can be picked up.

## [6.3.1] — 2026-11-02

**A patch release: every door answers a waited sync with the same verdict, a local database failure is no longer counted against the peer, file metadata is counted, and shutdown waits for a running sync cycle's page.**

| Changes on upgrade | Action |
|---|---|
| REST `ok` of a waited sync is true only when `outcome` is `success` (it was true whenever the cycle ran) | Read `outcome` and `members` |
| A waited sync in which no member synced answers `502` `sync_failed` (`503` `sync_store_failed` when this instance's database failed) on every door, the generic `POST /api/network_sync` included (it answered `422`) | Handle the status |
| Sync history and `ythril_sync_cycles_total` write `refused` for a cycle that met only too-old peers (history wrote `failed`); a version from before this one reads `refused` in history as an unknown word after a rollback | None |
| The metric `ythril_sync_items_pulled_total` / `_pushed_total` gains `type="filemeta"`, and `type="files"` counts files moved on every series (a held or refused file metadata row was counted under `files`) | Update dashboards that read `files` |
| A member's failure counter resets on a turn in which the peer answered with a sync (a peer too old to sync with neither raises nor resets it), and no longer moves for this instance's own database failure | None |
| A push request may carry `incomplete`; sync triggers answer `503` `shutting_down` while the server shuts down | An older receiver ignores the field; retry a trigger after the restart |

### Added

- **Sync:** a waited sync names each member's outcome (`members`) and the cycle's one verdict (`outcome`, the word history and the metric carry), on every door.
- **Sync:** the network view shows a member's `consecutiveLocalFaults`, with a **Local store failing (N)** badge and a degraded chip at 3.
- **Metrics:** `ythril_sync_member_outcomes_total{outcome}` counts each member's outcome on both sync doors.

### Changed

- **Sync history:** a row shows the translated status word, every family's count (chrono, links and file metadata included) and the number of files moved as a plural; the failing badge's title says the peer did not answer.

### Fixed

- **Sync:** a database failure on this instance while it lands a pulled page or a pulled tombstone page is no longer counted against the peer, on the scheduled cycle or a triggered one, and the cycle is not reported as success.
- **Sync:** a manual sync reports a transfer that stopped early, as the scheduled cycle does.
- **Sync:** file-metadata transfers are counted in the history and the metrics.
- **Sync:** a push no longer lets an up-to-date receiver record an edge or a link as missing its target when the target's family stopped early in the same cycle (the push names the families still to come in `incomplete`).
- **Sync:** pre-6.0 peers are no longer counted as failing every cycle.
- **Shutdown:** a running sync cycle stops at its next page, and is waited for (5 s at most) before the database closes.
- **Docs:** every sentence that states the order the replicated families travel in is marked and held to the family list by a test.

## [6.3.0] — 2026-11-01

**A minor release: a space export of any size restores, as an act on its space that catches up with its network on the next sync, and exports, imports, key rotations and the server's own deletions are audited.**

| Changes on upgrade | Action |
|---|---|
| Records an earlier import stored with an expiry that is not a date are repaired by the sweep; those whose repaired expiry is past are deleted over the first cycles, on every instance of a network | Check the retention windows of restored spaces before upgrading |
| A space import may answer `202` (queued) instead of `200`; its result is then in the audit log | A client that imports reads `202` as accepted |
| A space import whose body is not `application/json` answers `415` | Send the export as `application/json` |
| A space import from another instance's or another space's export no longer keeps file sync agreements: a file that differs from a peer becomes a conflict copy at the next sync | None |

### Changed

- **Import:** the export names the instance that wrote it (`instanceId`); an import answers `deletedOnRestore` and `due` per family, `202` when it is still running, `415` for a body that is not JSON, and refuses writes to its space with `space_being_imported` while it runs.
- **Audit:** an entry the server writes for its own work can carry an `entryId`, a token label, an address, a status and `changes`; every list of changes an act hands over is cut to the fields its operation allows, on REST and MCP.

### Fixed

- **Import:** a space export of any size restores, compressed with gzip, deflate or br or not, bounded by `importBodyMaxBytes` and `importMaxDocuments`; a malformed body is refused whole before anything is written, and an import resumes after a crash.
- **Import:** an import whose saved body can no longer be read after a restart (corrupted, or the master secret changed or removed) fails with `422` and frees its space; it was retried for ever.
- **Import:** of two imports sent at once, the second is answered `409` (`space_being_imported`); both were taken.
- **Import:** a body of large records lands about 32 MiB at a time, not 500 records at once whatever their size.
- **Import:** a restore leaves out what this instance deleted after the export was taken, and the next sync brings the network's newer versions and deletions back.
- **Import:** an export from another instance or another space no longer brings its file sync agreements or its owed fork decisions.
- **Export:** a space export leaves out file chunks, face records and legacy read spills, which the import never restored.
- **Export:** a space export whose database fails before the first record answers `503`; the client got a closed connection and no status.
- **Audit:** exporting a space (`space.export`), importing one (`space.import`), rotating the signing key (`signing.rotate`) and approving a client in the MCP OAuth consent (`mcp.oauth.consent`) each write an audit entry; none was written before.
- **Audit:** an export the client cuts off is audited once, with `complete: false`, whichever way `audit.logReads` is set; the export of the audit log too.
- **Audit:** an entity the duplicate scanner merges on its own is audited (`duplicate.automerge`), and each TTL sweep cycle audits what it deleted per space and kind (`ttl.expire`); the sweep's log line names each space and its count.
- **Audit:** a config reload is audited with its measured duration, the requester's address and the status it ended with.
- **Retention:** an import keeps an expiry only when it is a real instant with an explicit zone (`Z` or `±hh:mm`); a number, an object, or a zone-less or impossible date such as `2020-02-30` is dropped and the record gets this instance's window.
- **Retention:** the TTL sweep repairs expiries an earlier import stored as anything but a date, including a chrono entry's content expiry; a repaired expiry already past is deleted by the next cycle and the deletion goes to peers.
- **Docs:** the settings guide says a plain edit never re-slides an expiry, how to apply a shortened window to existing records, and what an import and a peer's record are stamped with.

## [6.2.0] — 2026-10-31

**A minor release: a token's request quota can be changed after it is created, two instances holding different copies of one record converge, and `reembed` repairs records whose vector no longer matches their text.**

| Changes on upgrade | Action |
|---|---|
| Records whose embed job was lost, and records stored with an empty vector, are not found until `reembed` has run | After upgrading, run `POST /api/spaces/:id/reembed` once per space |
| The space hash takes a link over its relationship; spaces with links disagree with a peer on an older version | Upgrade every instance of a network |

### Added

- **Tokens:** an existing token's **Requests per minute** can be changed in Settings > Tokens, or emptied to inherit the instance value again; `PATCH /api/tokens/:id` takes `rateLimitPerMinute: null` to clear it. A value over the instance ceiling is refused with the same message as on create.

### Changed

- **Brain:** no user-facing effect: the edge-list read moved from `brain/edges.ts` to `brain/list-edges.ts`, with its behaviour unchanged.
- **Docs:** no user-facing effect: source comments and contributor docs state each project rule they lean on, or name where it is kept, instead of pointing at an untracked local file; the contribution guide says where the maintainers' working rules live.

### Fixed

- **Tokens:** `PATCH /api/tokens/:id` accepts `rateLimitPerMinute` on its own; it answered 400 unless `name`, `rights` or `mfa` came with it. The audit entry records the quota before and after.
- **Tokens:** a `PATCH /api/tokens/:id` whose `rateLimitPerMinute` is refused changes nothing: it used to apply the new name, rights or second-factor exemption first, and spend the second-factor code. The audit entry of a token edit records the second factor and the quota.
- **Sync:** two instances holding different copies of one record at the same version (fact, entity, edge, chrono entry) now both keep the lower-hash copy as the record and the other as a fork, and their space hashes agree. Nothing is deleted; an older pair converges at the next delivery.
- **Sync:** two instances with different metadata for one file at the same version now agree on the lower-hash copy, and the one that lost keeps its copy in **Conflicts** (Keep mine or Keep theirs; `GET /api/conflicts` says `kind: "metadata"`).
- **Sync:** **Keep mine** on a metadata conflict puts back every field its table shows, including the description's source and whether embeddings are suppressed, and answers `400` naming a field it cannot put back.
- **Sync:** a pair of file copies that differs only in when the file was created or who wrote it settles with no row in Conflicts.
- **Sync:** a link a peer sends under an id other than the one its endpoints derive is refused, on push and on pull, and counted in `links.rejected`. A receiver also counts it, and a file row it keeps at an equal version, on `ythril_sync_arrivals_set_aside_total` by family and verdict.
- **Sync:** the space hash takes a link over its relationship: one relationship held under two ids, or created on two instances, no longer reports a divergence. Against a peer on an older version, spaces with links disagree until it upgrades.
- **Sync:** after an upgrade, a dangling end an older version already recorded as a link violation is not recorded or announced a second time, and keeps its original `detectedAt`.
- **Sync:** the cache of Merkle leaves is bounded by the leaves it holds, not only by the number of spaces.
- **Sync:** a record a peer sent that this instance keeps out of semantic search is stored with this instance's own lexical text of it, and text search finds it.
- **Conflicts:** the bulk bar offers only the actions every selected row accepts and asks the file-replacement confirm only for file copies.
- **Config:** on Windows, saving `config.json`, the secrets file or the schema library no longer fails while another program has the file open for a moment.
- **Brain:** a deleted fact, chrono entry, entity or link is removed together with its tombstone, by the delete doors, the TTL sweep and the link reconcile. A tombstone the store refuses now fails the delete and keeps the record.
- **Brain:** merging entity A no longer moves the edges of a fact or chrono entry that holds A's id, and resolving a fork of a fact or chrono entry no longer moves an entity's edges: an edge end is matched by kind as well as id.
- **Brain:** in a `strictLinkage` space an edge or link written while its entity is deleted or merged no longer survives naming it: a delete takes back what this instance wrote meanwhile, a merge moves it, and a save whose edge was taken back is refused `409` `endpoint_removed`.
- **Brain:** a link created on its own to such an entity is refused `409` `link_target_removed`; a link written inside a record (fact, entry, file, inline) is dropped and `warnings` says which.
- **Brain:** an edge whose endpoint kind this version does not know no longer fails a traverse, an endpoint-name read or the linkage check; the linkage check reports that end as missing.
- **Brain:** merging two entities stores the survivor's searchable text with its new vector; when the embedding model cannot be reached the survivor keeps its previous pair and is queued, and a suppressed survivor loses its vector.
- **Embeddings:** `POST /api/spaces/:id/reembed` and `space_reembed` also queue records whose stored text is not their current text (`stale` in the answer), such as an update whose embed job was never queued. The call now reads every record of the space once.
- **Embeddings:** rewriting an existing fact, entity, chrono entry or edge by its id with new text now re-embeds it; the old vector was kept. Until the job has run, the record keeps its previous lexical text.
- **Embeddings:** the warning for a failed enqueue says the repair covers updated records too, and a failed enqueue of a single local write, a file's metadata among them, now warns.
- **Embeddings:** after upgrading, run `POST /api/spaces/:id/reembed` once per space: it queues records already stale and suppressed records a peer sent that have no lexical text.
- **Embeddings:** the first `reembed` after upgrading is a partial reindex: it also re-embeds records written under an older text format, records with no stored text, and edges whose endpoint was renamed.
- **Embeddings:** `reembed` counts each record once, in exactly one of `enqueued`, `remaining` and `skippedSuppressed`. After a drained queue it owes nothing, except a record whose text cannot be built, queued each time.
- **Embeddings:** `reembed` queues records stored with `embedding: null` or `[]`, and suppressed or orphaned records still holding a vector; it no longer re-queues a chunk of a suppressed file on every call.
- **Embeddings:** a record with a wrong-typed field (`tags: "x"`) no longer fails a whole `reembed` call or an arriving page; a warning names it. An edge with an unknown endpoint kind is embedded with the raw id.
- **Embeddings:** a suppressed file whose text is filled in no longer keeps a vector beside it.
- **Embeddings:** a reindex no longer queues a chunk of a suppressed file that holds no vector.
- **Settings:** the Danger tab's **Backfill missing embeddings** says how many queued records had searchable text older than their content, stays usable while embeddings are suppressed (it then writes searchable text only), and its result is read out by screen readers.
- **Docs:** a token's own request quota is set by an instance admin, or by a space admin for a token in their scope.
- **Development:** `npm run test:up` builds the test image from the checkout; the unregistered-files check accepts a file a `.gitignore` rule names above a catch-all such as `*.txt`.

## [6.1.0] — 2026-10-29

**A minor release: MCP `network_sync` and `read_file` take the parameters their REST doors already had, and file sync now carries moved, re-uploaded and decomposed-name files that 6.0 left behind.**

| Changes on upgrade | Action |
|---|---|
| `POST /api/admin/data/restore` answers `202` before reading the records; a broken record now fails every space's act, which then needs an abandon, instead of answering `400` | Read the restore's report on the Data page, not only the answer |
| MCP `network_sync` waits at most 30 seconds per network by default | Pass `timeoutMs` for a longer wait |

### Changed

- **MCP:** `network_sync` takes `wait` and `timeoutMs`, as `POST /api/networks/:id/sync` does, and waits at most `timeoutMs` per network (default 30 seconds) instead of without limit. It still waits by default; REST still does not. Every answer says the `wait` it used.
- **MCP:** `read_file` takes `limit`, `skip`, `imagesLimit` and `imagesSkip` like `GET …/files/extract`, and adds the file's chunk and image listing to its answer when you send any of them.
- **Files:** the extract's chunk page is held to the answer budget in whole chunks, saying `chunksTruncated` and `chunksNextSkip` when cut.
- **Data:** `POST /api/admin/data/restore` answers `202` after checking the manifest and each file's first line, not every record. A broken record fails every space's act, nothing replaced (abandon it); a missing or truncated file or no secret is `400`; a file-system error is retried.

### Fixed

- **Data:** the Data page's "accepted" line for a restore or migrate is replaced by the end sentence when the act ended before its first poll, and once by "cannot finish, abandon it" when every unfinished space needs an abandon.
- **Files:** a bad `imagesLimit` or `imagesSkip` on `GET …/files/extract` is refused naming the parameter you sent, not `imageslimit`.
- **Files:** a file moved back to its old path, or onto a path whose earlier file was deleted, now reaches peers; a file uploaded again at a path that held another instance's deleted file reaches peers too.
- **Files:** deleting a file costs commands per level of what it left, not per chunk; a directory delete reads its roots in pages; a file-tombstone prune pass removes at most 20 pages and resumes on the next.
- **Files:** deleting, moving or renaming a file by the decomposed (NFD) name a listing reports acts on the bytes held under that spelling, on REST and MCP alike, and a folder held under such a name is listed by its NFC name. A delete used to leave the bytes behind, and a move answered "not found".
- **MCP:** `read_file` on a missing file answers `404` through `POST /api/read_file`, as the extract does, not `400`.
- **Sync:** `ythril_positions_building_spaces` counts only the spaces this instance serves and reaches 0 after the 6.0 carry; it counted spaces deleted before the upgrade.
- **Sync:** a space created with the id of a space deleted before the 6.0 upgrade is ready when its create answers, instead of answering `503 positions_building` until the next minute.
- **Sync:** an edge that arrives (push, pull, import) and breaks its label's `endpoints` or `functional` rule is counted in `schemaViolations`; it is still stored, never refused.
- **Sync:** a file delete whose version could not be read is published even after an earlier delete of the same path, and a leftover from before the upgrade is not published twice.
- **Sync:** one file path whose disk cannot be looked at no longer fails a whole page of file metadata or stops a pull at it; the settle says it once per window.
- **Sync:** a file-metadata document whose `_id` or `path` is over 4096 characters (the file tombstone's bound) is refused alone.
- **Sync:** a peer's manifest entries that leave the space are said once per window with their count, not once per entry on every cycle.
- **Sync:** a file row an older release stored under a non-canonical id (a decomposed name, `a//b`, `./a`) is put at its key on first use and on a networked space's first sync cycle, keeping its version and author. No tombstone is written, for the file or its links.
- **Sync:** a file stored under a decomposed (NFD) name is advertised by its NFC key and can be fetched by it; the space hash is the same for either spelling. `GET /api/files/:space?path=` and MCP `read_file` find a file held under another Unicode form of the path.
- **Sync:** a file tombstone stamped from the wall clock alone after its clock seed could not be read is now said once per window for every failure, and counted in `ythril_file_tombstone_seed_fallback_total`; a store-side failure said nothing before.
- **Spaces:** renaming a space on Windows no longer fails, or leaves its upload folder behind, while a file under it is still open; the move waits for it for about five seconds, and reports the rename as incomplete if the file is still held.
- **Spaces:** a rename into an id whose upload folder is empty or holds only an old upload's leftovers is no longer stopped by it (it blocked every other space operation for a day); a non-empty files folder still stops it, and the answer no longer names the server's data path.
- **Spaces:** deleting a space no longer waits without limit on the search service: each collection's search indexes are given 15 seconds, and the face gallery index goes with the space.
- **Spaces:** a delete that could not drop a collection's search indexes in time now says so in the log; a create or rename under that id meanwhile answers `503` `space_still_being_removed` with `Retry-After`; send it again in a few seconds.
- **Audit:** a tool call that is refused or fails now leaves one audit row at the status it was answered, on MCP and on `POST /api/<tool>`: a refused or failed read (when the log records reads), a write refused before its space resolved, and a refused act.
- **Audit:** `POST /api/brain/recall`, `/api/brain/similar` and `…/traverse` leave one audit row per call, not two.

## [6.0.1] — 2026-10-28

**A patch for defects present in 6.0.0, two of them security (a space administrator could mint a token that writes to every space, or take over a token that may create spaces); take it before or instead of 6.0.0.**

| Changes on upgrade | Action |
|---|---|
| `config.json` gains `versionMarks`, written by the server; a space's version numbers (`seq`) can jump by up to 100,000 after a start or a restore | Nothing; keep `config.json` with your backups, and never copy `versionMarks` to another instance |
| A space administrator minting a token must name its own spaces in `rights`; a request without `rights` is refused (`403`) unless an instance administrator sends it | Send `rights` from space-administrator integrations |

### Added

- **Config:** `config.json` carries a new key, `versionMarks`, written by the server: per space, the highest version its counter may already have reached. Do not edit it and do not copy it to another instance. A version can jump by up to 100,000 after a server start or a restore.

### Changed

- **Webhooks:** The webhook admin routes are listed as instance-admin in the rights table. No user-facing effect: managing webhooks still needs instance admin with MFA.
- **Client:** the networks page's sync history panel and the advanced query's request builder are their own modules. No user-facing effect.
- **Server:** the space act runner's request, context and knob types are their own module, and the runner re-exports them. No user-facing effect.

### Fixed

- **Config:** a change saved to `config.json` (a token, a space, a network, a peer's sync position) is no longer undone when it lands while a background save of sync bookkeeping is finishing.
- **Restore and wipe:** edits after a restore onto an empty database, a `docker compose down -v` that kept `config.json`, or an import onto an emptied space are no longer lost on peers. Losing `config.json` with the database, or a crash just before, can still lose them.
- **Migrate:** a migrate whose copy is retried keeps one backup, the one its report names, instead of one full dump per attempt, and a backup that fails part-way no longer leaves its directory behind. Offsite copies of earlier attempts stay until the offsite retention prunes them.
- **Migrate:** a completion write that fails (a full disk) no longer leaves every space refusing writes after you abandon the migrate; writes close only once the new URI is saved.
- **Data page:** the migrate block and the maintenance pill now show how a migrate ended, or that the instance stopped to switch database, instead of keeping "Migration accepted: N spaces are being copied" and the last copy count.

### Security

- **Tokens:** a space administrator can no longer mint a token that writes to every space by leaving `rights` out of `POST /api/tokens`, and can no longer rename, regenerate or revoke a token that holds `createSpaces` or `instanceAdmin`.

## [6.0.0] — 2026-10-27

**6.0 turns proxy spaces into personal views, pages sync by landing position (5.x and 6.0 peers do not sync; upgrade every instance of a network together) and keeps both edits of every record kind; a failing store answers a retryable `503`.**

| Changes on upgrade | Action |
|---|---|
| **Breaking:** a proxy space is now a personal view of one token, id `@<name>`; the upgrade makes one for each live instance-admin token, or keeps an unclaimed definition when none is live | Claim unclaimed views; recreate each integrator proxy as its own view |
| **Breaking:** sync pages by landing position (`afterPos` or `cursor` in, `positions: 1` in answers); `sinceSeq` and 5.x cursors answer `400`; a 5.x peer is refused ("Version too old") | Upgrade every instance of a network together |
| Fixed here only, no 5.6 patch: a server failure showed the runtime's text or data path, an unreadable folder read as a refusal, a restore or migrate was one act over every space, a search missed a moved file under its new name | Upgrade from 5.6.x |
| Fixed here only, no 5.6 patch: German and Polish named record kinds inconsistently, counts ignored plural forms, refusals read in English; a webhook subscription that went `failing` stayed so | Upgrade; on 5.6 re-enable a failing subscription by hand |
| The old proxy id leaves `spaces`, every network (peers see this member leave) and every token's rights, and answers `410` `space_retired` on every door; creating, renaming or joining under it is `409` | An instance admin purges it (`POST /api/admin/views/retired/:id/purge`) |
| The upgrade writes `config.json.pre-6.0` only when it converts proxies; 5.x does not read views, and views live in `config.json`, not in database backups | Restore the copy to undo a conversion; back up `config.json` |
| A webhook subscription that named only retired ids is disabled, not emptied | Subscribe to the member spaces |
| `targetSpace` is refused by name on every write door (both REST spellings, MCP), as is `proxyFor` on `POST /api/spaces` and `save_space` | Send `space`; make a view with `POST /api/views` or `view_create` |
| New REST and MCP doors: `/api/views` (list, read, create, rename, delete, copy) and `view_list`, `view_get`, `view_create`, `view_update`, `view_delete`, `view_copy` | A view id in a URL is percent-encoded (`%40team`) |
| New admin doors `/api/admin/views/{orphans,claim,retired/:id/purge,migration}` and their `view_*` tools; `GET /api/spaces` lists `retiredSpaceIds` to admins | Read the migration report after upgrading |
| A read door takes your view as `space`, reads each member you can read at that moment and names them in `viewMembers`; a view never writes; 50 views per owner, 1 000 members | Name a member space to write |
| A write or config door given a view id, and any door given a missing space in its body, answers `404 Space '<id>' not found`; network create, fork, add-space were `400`; `graph_merge`, merge, `reindex`, `reembed` refuse before any work | Name a member space; branch on `404` |
| Revoking a token deletes its owner's views at once; a connector rotation keeps them; a sweep ends the views of an owner with no live token for 30 days (OIDC owners' views are kept) | Copy a view first (`view_copy`) to keep it |
| A read through a view is one audit row with `spaceId: null` and `spaces`; `view.*` and `space.retired_id.purge` rows carry the owner key and member count, never a name | Query by `operation`, not `spaceId` |
| New metrics `ythril_views_total`, `ythril_views_deleted_total{reason}` and `ythril_retired_space_ids` | Alert on `ythril_retired_space_ids > 0` until each id is purged |
| A store failure (a timeout, a full or closed pool, a paused store; REST, sync, MCP) answers `503` with `Retry-After` and `retryable: true`, was `500`/`400`/`404`/`409`/`422` | Branch on `retryable`; retry on `503` |
| An unmeetable write concern answers `500` with `retryable: false`, was `503`; other non-store failures answer `{"error":"Internal server error"}` | Do not retry on `retryable: false`; update body matchers |
| Options in `MONGO_URI` win; `connectTimeoutMS` and `serverSelectionTimeoutMS` default to 10 s, `heartbeatFrequencyMS` to 5 s | Check the options your string carries |
| `DELETE /api/files/:spaceId`, `POST /api/delete_file` and `delete_file` answer `404` to a repeated delete of a flagged file or derived record (chunk, face), writing nothing; a store failure: `503` | A retry's `404` may mean the first delete completed |
| A path with neither bytes nor metadata, a move with a missing source and a path through a regular file (`a.txt/x`) answer `404` on REST and MCP (were MCP `400`, REST `500`) | Handle `404` on both doors |
| A path a regular file blocks (move, `mkdir`, upload, `write_file`; a directory into itself) is `409` `path_blocked`, was REST `500`, MCP `400` | Branch on `code` |
| A move onto a file, folder or file record is `409` `destination_exists` and changes nothing, was a `200` replace (upload, restore and `keep-incoming` still replace) | Delete the destination first (deleted on every replica) |
| `keep-both` (`rename`) and `save-to-space` onto a file, folder or record are `409` `destination_exists`, were a `200` replace; `save-to-space` needs `files: write` there | Choose another name or space |
| A directory delete needs `confirm: true` (`422` `confirm_required`; space root `400`), on MCP too; a `files: write` token can delete a tree; one `file.deleted` per file removed (was none) | Send `confirm`; review `files: write` tokens |
| A file act whose file-system call fails is `500` `file_system_fault` with `retryable: false` on every door, `write_file`, upload and chunked upload included (was `400` with the data path on `write_file`, a bare `500` on upload) | Update body matchers |
| A name that fits a path component but whose temporary name does not is `file_system_fault`, never `path_blocked` about your path | Shorten the name if it recurs |
| A delete the storage refuses is `500` `file_system_fault` (an unreadable path was `404`); REST's other delete failure is `500` `Failed to delete`, was `… file` / `… directory` | Update body matchers |
| An error in the server's code (`TypeError`, a thrown non-Error) is `500` `Internal server error`, `code: "internal"`, `retryable: false` on `POST /api/<tool>`, MCP and the read routes (was `400`); a socket failure is `502` | Branch on status and `code` |
| A `RangeError` the runtime raises on the upload, delete, move, `mkdir` and conflict-resolve routes is `500`, was `400`; our own path, encoding and chunk refusals stay `400` | A sync sender no longer drops a file for a server fault |
| An unreadable stored file is `500` in our words on REST as on the tool doors; a synchronous sync trigger's and the join's failure bodies no longer carry the exception's text | Update body matchers |
| A bulk conflict resolution's failed item for an error in our code is `code: "internal"`, was `file_system_fault` | Update body matchers |
| A bulk write (`save_bulk`, `POST /api/brain/spaces/:id/bulk`) with an item that is not an object (`null`, a number, a string, an array) is `400` naming the item, writing nothing; was a `500` or a silent `200` | Send objects; fix the named item |
| `GET /api/admin/data/browse-dirs` answers `404` for a gone directory, `403` for one the server may not read, `500` otherwise, in our words (was `400` with the runtime's sentence) | Update body matchers |
| New counter `ythril_tool_failures_total{door,tool,class}`: tool calls answered by the caught-failure classifier, `class` from a fixed set | Alert on a rising `internal` or `file_system` |
| A partly finished move is `503` `move_still_owed` with `Retry-After`; an act whose deletion cannot be recorded is `500` `act_not_recorded` | Retry (a `404` can mean it finished); repeat a move an older version stranded |
| A move another file's records hold back is `409` `destination_held_after_move` (`path`, `heldBy`); one whose sidecar target was taken finishes without it (was `503`) | Delete `heldBy`, repeat; reprocess the file |
| The sweep removes what earlier releases left behind deleted files, irreversibly | Watch `ythril_leaked_rows_removed_total` |
| `POST /api/admin/reload-config` answers `500` naming spaces that failed to initialise, or `503` with `Retry-After` when the database was down, was success | The next reload retries them |
| `npm run links:convert` exits non-zero when a space could not be converted; the rest still convert | Check the exit code in upgrade scripts |
| A background job's failure is logged as `<job> failed for space '<id>' (<part>): <reason> — retried <when>` or `<job> stopped: the store is not answering …` | Update log matchers |
| One entity merge relinks at most 2500 records: a larger one answers `422` `code: "merge_too_large"` and writes nothing; a merge a `strict` space refuses answers `400`, was `500` | Split the merge or delete records first |
| A bulk fact or chrono item carrying the `id` of an existing record counts in `updated`, not `inserted` (new records only); `bulk.write` fires for a batch that only converged | Read `updated` as well as `inserted` |
| A pushed fact over 50 000 characters is refused on the sync door, and `batch-upsert` allows a fact at most 10 forks | Older peers pushing these are refused; upgrade both ends |
| A pulled page is validated and decided as a push is, and a sender pushes targets first (facts, entities, chrono, file metadata, edges, links) | Upgrade both ends: an older sender may trigger link violations an older receiver does not record |
| A record arriving by push, pull or import without an expiry gets this space's retention window, counted from its creation; an older one is due at once and the sweep deletes it | Check the retention windows before syncing old data |
| The Merkle root no longer hashes `spaceId`, instance-local files (conversion sidecars too) or soft-deleted file rows; equal data now matches | Mixed-version `merkle: true` networks log `MERKLE_DIVERGENCE` until all upgrade |
| A file a peer pushes or this instance pulls fires no `file.created` webhook and no live-view event (a push did, with the peer's token) | List files instead of waiting for `file.created` |
| Converted and extracted files (`_converted/`, `_extracted/`) no longer travel; each instance converts by its own settings, an offer answers `200 {"ignored":"instance-local"}` | Peers' sidecars are retired on upgrade |
| A document or media file a peer pushes or this instance pulls is converted by this instance's pipeline, external assist included where consented | Expect conversion load and consented external-model traffic |
| A removed description, source, property, tag or suppression mark reaches a peer only when both run this release; one made while a peer ran older reaches it on the file's next edit | Upgrade both ends; edit the file to resend |
| A soft-deleted file's row stays local (never pushed, served or hashed) and the deletion travels as the file tombstone, applied by the receiver's own `softDeleteFileMeta`; an older sender still pushes the row, stripped of its flag | Upgrade senders |
| A file's processing status, or a move of another instance's file, no longer changes its `updatedAt`; one that drifted converges after a `MERKLE_DIVERGENCE` re-reads that peer's files | Without `merkle: true` it clears at its next edit |
| A soft-deleted file's record answers `404` on the by-path read, the extract and `PATCH`, `update_file_meta` refuses it as a missing path, and leaves stats, search, graph and link targets; `filter` still returns it | Filter on `deletedAt` to find deleted files |
| A file row whose `updatedAt` is not an ISO instant under 40 characters is refused on the sync doors (`400` on push) | Send ISO timestamps |
| `ythril_reindex_in_progress` is the number of spaces with a run going, was 0 or 1; a second reindex of a space with a run going answers `409` | Change an alert `== 1` to `> 0` |
| `POST /api/brain/similar` answers in the `similar` tool's shape: hits `{score, spaceId, type, record}`, `source` `{type, id, summary}`; `topK` above 100 is `400` | Read `hit.record.<field>` and `source.id` |
| `recall` or `similar` without `space` (or `similar` with `crossSpace: true`) search only spaces where the token holds the tool's area; a `files: read` token no longer ranks records | Grant the area on the spaces to search |
| `POST /api/brain/spaces/:spaceId/traverse` answers `400` for what it clamped (`maxDepth` outside 1-10, `limit` outside 1-1000, a bad `direction`, `edgeLabels` or blank `startId`); a bulk array over 500 items is `400` (was `207`) | Send values in range |
| `400` past: `tags`, `deleteFields`, `edgeLabels`, `folders` 100; `linkEntities`/`linkFacts`/`linkChronos`, id lists (`spaces`, view `members`, `ids`) 1 000; inline `edges` 500; bulk-resolve `ids` 2 000; notify `data` 8 KiB; `types`/`kinds`/`events` beyond their set | Stay within them |
| An `ingest` conversation over 1 000 sessions or 20 000 turns, an upload whose JSON `tags` is not an array, `network_sync_history` `limit` outside 1-100 and an embed-queue `limit` over 200 answer `400` | Send values in range |
| A fifth concurrent `ingest` run answers `429`; each live-event stream kind admits 200 connections (then `503` with `Retry-After`) and drops a reader 256 KiB behind | Retry later; read events promptly |
| `POST /api/<tool>` carries the answer once: `data` holds it and `text` is one fixed sentence (still the answer when a tool has no structured result) | Parse `data`, not `text` |
| MCP `content` and `structuredContent` are each held to half the stated budget; `read_file` is budgeted and paged by `markdownSkip` with `truncated` and `markdownNextSkip` | Follow `nextSkip` / `markdownNextSkip` |
| Every list that stopped at a number says so and pages whole rows to the end on both doors (`count`, `total`, `limit`, `skip`, `truncated`, `nextSkip`); a non-numeric `limit` or `skip` is refused | Page until `truncated` is absent |
| A type-schema write sending a changed definition beside a `$ref` answers `400` naming the field, was stored inline | Change the library entry or drop `$ref` |
| The admin import refuses a document whose `seq` is not a non-negative integer below the ingest ceiling and lists each in `refused` | Check `refused` after an import |
| `POST /api/duplicates/scan` and `POST /api/contradictions/scan` answer `200` with `scannedSpaces` beside `failedSpaces` (`[{ spaceId, reason }]`); a dead store is `503` | Read `scannedSpaces` |
| On a pub/sub network or a tree, a deletion from your direct publisher or parent now deletes the records it delivered to you, whoever wrote them (its retention sweep's too), never records you wrote | A compromised publisher can delete what it relayed |
| In its first sync each space stamps each record once with its delivering peer, then re-reads every upstream's tombstones; a deletion the upstream already pruned is not recovered | Upgrade root-first; watch `ythril_sync_tombstone_rereads_owed` reach `0` |
| File tombstones carry `issuer` and `rowSeq`, apply only under the deletion rule and only to the version they name; `POST /api/sync/file-tombstones` takes pages and answers `{ applied, refused?, declined? }` | Send pages; read `declined` |
| `GET /api/sync/file-tombstones` takes `cursor` and answers `nextCursor`; without `cursor` it answers as before, cut at its fixed ceiling | Page with `cursor` to read past the ceiling |
| `POST /api/sync/tombstones` answers `declined`; a peer's upload of a file this instance deleted answers `200 { tombstoned: true }`; batch `filemeta` gains `tombstoned` | Read a missing counter as zero |
| A rollback leaves `deliveredBy` on stored records: an older build hashes and serves it; a `merkle: true` network logs divergences and an older peer refuses those file records | Expect the warnings until the upgrade is redone |
| A refused inline `edges` entry stores nothing (a bulk item with one is refused whole), answering `schema_violation`: REST `400` on create, `422` on update (was `500`); MCP a structured `422` (was `400`); `strictLinkage` refuses a missing far end of any kind | Branch on `schema_violation` |
| `POST .../edges`, `save_edge` and a bulk top-level edge refuse a missing end as `schema_violation` (REST `400`, MCP structured `422`; was `{ "error" }` / plain `400`) | Match on `schema_violation` |
| A write that stored its record and failed on its connections answers the cause's status with `retryable: false`, no `Retry-After` and `written: { kind, id, edges }` (was a retryable `503`); a bulk row carries `written` | Send the missing edges to `written.id` |
| Each edges collection gains a unique index (background pass; a restore rebuilds it) | Races refused once the pass has run |
| A second edge to the same `to` of another kind under a `functional` label is refused; `validate-schema` adds `staleGuards`; a relabel onto a held identity answers `409 edge_identity_taken`, was `500` | Read `staleGuards`; handle `409` |
| A webhook or live-view `entry` no longer carries instance-local fields (`_expireAt`, `_contentExpireAt`, `syncBase`, `deliveredBy`, `matchedText`) | Fetch the record if you read them |
| A cast on a round past its deadline answers `409` `round_expired` naming it (it was taken) and the round is never listed as open | Handle `409`; read rounds on `/votes` |
| The first minute after upgrade concludes every round already past its deadline, and a failed join's orphaned peer credentials are revoked, which cannot be undone | Read the upgrade notes before upgrading a network with old rounds |
| A `strict` space refuses a write that adds a property key its type does not declare (a type with any property is a closed list); `warn` returns it, `off` ignores it; stored keys are never refused | Find them with `validate-schema` |
| A schema refusal's `truncated` is a count (was `true`); a refused merge answers the standard refusal body, still `400`; an invalid body answers `{ "error", "issues" }` without received values | Match `issues[].code` |
| `validate-schema` pages by `nextAfter` and stops at a full page (`skip`, `count`, `total`, `nextSkip`, `totalViolations` gone; `truncated` = size budget cut); a value needs `knowledge: read`; MCP `save_edge` answers `warnings` | Page by `nextAfter` |
| `meta.rules` and a type's rules need `schema: admin` (single-type `PUT`, and a `validate-schema` proposing rules: `403`); `meta.stampSkew` is accepted (was `400`); a library entry cannot change kind while used (`409`) | Grant admin to tokens that edit rules |
| A member on 5.6.x refuses a schema carrying `rules` or `stampSkew` whole; a write setting one warns, naming them | Upgrade every instance of a network first |
| **MCP:** a top-level argument a brain write does not take is stored with a warning, not refused; Refuse refuses it, and an unread option or a server-written key sent back (`400`) | Read `warnings`; send only what you change |
| New per-space, per-instance setting `unknownWriteFields` (`warn` or `refuse`; `PATCH /api/spaces/:id`, `update_space`, Schema tab "This instance"); never shared with a network; read back as `refuse` only | Set `refuse` only on the instances that want it |
| A refused brain write names its unknown fields in `warnings`, without values; so does a stored record whose connections failed; `bulk.write` `errorCount` counts them | Read `warnings`; do not alarm on `errorCount` alone |
| Chrono `PATCH {superseded: true}` is accepted (was `400`); an empty PATCH names the accepted fields; a link field a record cannot hold (`linkFiles` anywhere) is an unknown field: Warn stores without it (a bulk item's was refused) | Read `warnings` |
| Sync votes, members and change-notes answer `403` to a user token, an unlisted or other-network peer, or for a network not held (was `404`) | Read votes at `/api/networks/:id/votes` |
| Add-space's `202` carries `round` as the vote list shows it (no `pendingMeta`); other opening doors gain `round` | Read proposals on the space |
| `DELETE /api/spaces/:id` and the admin wipe answer `200` (was `202`) when this instance's own yes passes the round and the change ran | Branch on `status`, not `202` |
| `202` `status: "passed"`, `queued: true` while the change runs; `500` `space_act_failed` (`503` for a store outage) if it failed in the call; a networked delete and any admin wipe need `{ "confirm": true }`, else `400` | Send `confirm`; do not retry a passed `500` or `503` |
| A write into a space being deleted, wiped, renamed, restored or migrated is `409` `space_being_<that>`; after a networked wipe each member re-reads the space once | Read an unknown `space_being_*` as busy |
| A restore answers `202` and restores each space after it; `GET /api/admin/data/restore` reports it and its index results, `POST …/restore/abandon` releases it | Poll until `state` is not `running` |
| A restore empties spaces the backup lacks; refuses a backup not whole or naming an unserved space (unless in `leaveOut`); audit log, queues, file bytes stay | Name gone spaces in `leaveOut` |
| A migrate copies online, answers `202` (`GET …/migrate` reports), refuses writes once done, then exits; `…/abandon` ends a stuck one; `409` `INFRA_MANAGED`, `target_not_empty` | Drop the old database once checked |
| While either stands the instance is in maintenance (an instance admin passes on every path; the web client loads for anyone; `{ active, manual, heldBy }`) and a backup is `409` | Read `heldBy` |
| Audit `data.restore` and `data.migrate` are now `….requested`; a set's end is a row of its own | Update audit queries |
| A 5.x build never finishes a `restore` or `migrate` act | Let them end before rolling back |
| A contradiction resolve against the standing choice is `409` `resolvedOtherwise` (was `200`, overwriting); answers carry `notes`; dismissing a resolved one is `409` `alreadyResolved` | Branch on `code`; re-read it |
| An unclosed resolve shows as `resolving`; after 10 minutes another choice takes it over, undoing what it recorded | Finish with the same choice, or dismiss |
| A `filter` or `recall` predicate on a withheld field (`embedding`, `deliveredBy`, the write guard) other than `$exists` is `400` | Use `$exists` only |
| A projection of withheld fields only (`{embedding: 1}`) answers `{_id}`, was every field | Project the fields you read |
| The first 6.0 start carries each space into position space once, in the background (every document is rewritten, the vector index re-reads it); its sync doors answer `503` `positions_building` meanwhile, held, no failure counted | Expect the cost; watch `ythril_positions_building_spaces` |
| A rollback to 5.6 runs `node server/dist/tools/positions-rollback.js` first, with 6.0 stopped (`docker compose run --rm --no-deps ythril …`); a re-upgrade repairs what 5.6 changed | Run it before 5.6 starts, or `merkle: true` networks log divergence |
| Entities, edges and chrono fork as facts do; a fork's id derives from its parent, the version it forked at (`forkAt`) and its body; text-derived fact fork ids still count | Upgrade every member together |
| Each space's edge identity index is rebuilt over non-fork rows in the background; a page carrying a fork edge answers `503` `edge_identity_building` meanwhile, the edges family held | Watch `ythril_edge_identity_building_spaces` |
| `resolve_fork` and `POST …/forks/:forkId/resolve` require `kind`, `forkId`, `keep`, `ifMatchSeq` and `ifMatchParentSeq` (`0` only for a fork whose parent is gone) | Send all five from the list row |
| Deleting a record deletes its forks; an update, relabel, save by id or merge naming a fork is `409` `fork_row_read_only`; the space hash omits a derived field's name at the top level only | Resolve or delete the fork |
| A rollback to 5.6 refuses while entity, edge or chrono forks are stored, and `--discard-unresolved-forks` deletes them | Resolve them in Review first |
| Records 5.6 shadowed stay missing; `POST /api/networks/:id/reread` and `network_reread` (admin, MFA on REST) re-read a network from every member, one space per cycle; records peers deleted and forgot can return | Run it where records are missing |

### Added

- **Sync:** `file_stamp_report` (admin; REST and MCP) lists files a 4.0–5.5 version likely stamped with its own author, from each peer's file feed. It repairs nothing: [Spaces API](docs/integration-guide/06-spaces-api.md).
- **Sync:** Arrivals (push, pull, import) the local schema does not accept are stored, never refused, and counted by name (`schemaViolations`).
- **Sync:** Pages carry `through` and `head`; a pull stopped at the cycle cap is `partial` (`refused` is a new `ythril_sync_cycles_total` status); the admin network view adds `rereadOwed` and `spaceRecordCounts`; new `ythril_position_clock_unusable`.
- **Networks:** New `GET /api/networks/:id/vote-outcomes` and MCP `network_vote_outcomes` list how rounds ended (passed, vetoed, expired), the newest 50 kept locally; a vote shows when it opened and what it changes.
- **Schemas:** `rules` on a type and the space: CEL with a message, saved only if this instance runs them, refused in `strict`, returned in `warn` ([Schema API](docs/integration-guide/06a-schema-api.md#rules)); `invalidRules` names any that stopped compiling.
- **Schemas:** `schema_validate` (MCP) and `validate-schema` check a sample record or the stored data; `space_schema_layers` answers `fields` (`own`, `effective`, `winner`, `hidden`), `unknownFields`, `refusedRounds`.
- **Schemas:** A write reaching several networks answers `layers`; unknown meta keys in a layer or round are named, not refused; a round carries only its changes, applied whole.
- **Server:** New `ythril_schema_refusals_total`, `ythril_schema_rules_invalid`, `ythril_schema_rule_engine_available`, `ythril_schema_violations_recorded_total`, `ythril_webhook_retry_ticks_cut_total`: labels in the Setup API.
- **UI:** The Schema tab gains a Rules editor and **Validate**; record forms mark undeclared keys.
- **MCP:** `save_entity`, `save_chrono` and `save_edge` take `waitForEmbedding`, as REST does.
- **Writes:** `seq` is a record's version: an edit stores a higher one only if its read version is current; over the ceiling `409` `record_version_at_ceiling`, clock before 2005 `503` `positions_clock_unusable`. Every list defaults to landing order.
- **Brain:** Review lists and settles forks: `GET /api/brain/spaces/:id/forks`, `POST …/forks/:forkId/resolve`, MCP `list_forks`, `resolve_fork`, every kind. Keeping a side writes its body onto the parent above both versions, deletes this instance's copy and repoints its edges and links.
- **Brain:** A fork another instance resolved, whose removal this instance's deletion rules decline, stays in Review marked `resolvedElsewhere` for this instance to decide.
- **Brain:** Keeping a version in Review is refused `422` in the schema's own words when a `strict` space's schema refuses its body, and nothing is written; a fork row in the Facts, Entities, Edges and Chrono lists carries a "Fork in Review" marker that opens Review > Forks.
- **Brain:** An entity merge points what named an absorbed entity's fork at its new id, counted in the merge bound; `ythril_unresolved_forks` counts unresolved versions by kind, and the `MERKLE_DIVERGENCE` line says how many await a decision.

### Changed

- **Errors:** The store-failure `503` carries the store's `code`, `codeName` and one retry sentence on REST (writes included), `POST /api/<tool>` and MCP; recall, similar and traverse send `Retry-After` too.
- **Errors:** An unmeetable write concern (`w` above `1` on a standalone) carries `code` and `codeName` and may have applied its write: read before repeating; a sync receiver stops the page. Pool checkouts time out only where `MONGO_URI` has `waitQueueTimeoutMS`.
- **Database:** New `YTHRIL_WRITE_TIMEOUT_MS` (default 30 s per write) and `YTHRIL_HOLD_DEADLINE_MS` (45 s per hold); both refuse `0`. A `MONGO_URI` `timeoutMS` does not apply to them; boot warns once on a `socketTimeoutMS` below the write bound.
- **Database:** Boot logs one INFO line, `MongoDB client options: …`, a changed string takes a restart. An operation in flight when the database stops answering ends with a retryable `503` (`0`: no bound; `loadBalanced`: selection only). The compose healthcheck waits out the first boot.
- **Database:** The first connection retries more kinds of "not up yet"; bad credentials fail at once. A late `mongot` is picked up by a retry; a waiting space stays `building` (`indexWaiting`, `indexWaitingSince` on `GET /api/spaces`).
- **Database:** `indexStatus: "failed"` now means only a build that failed or timed out; an alert on it stops firing on a late service. `INDEX_READY_TIMEOUT_MS` starts when indexes are confirmed. `GET /ready` shares one probe.
- **Database:** A collection's vector index exists only while it holds a record: dropped `SEARCH_INDEX_DROP_DELAY_MS` (`60000`) after its last goes, and at boot for empty ones; search answers empty (`empty: true` in `pipeline-status`).
- **Server:** `space.reload_added` is written after initialisation with its real status. A refused manual reload moves `ythril_config_reload_failed_total` and holds `ythril_config_reload_pending`; a successful reload clears the gauge.
- **Server:** A `links:convert` failure prints `<id>: FAILED (<reason>) | not converted, not marked | file seqs NOT stamped`; the boot summary *"Link conversion FAILED for N space(s)…"* names hung, not-reached and skipped spaces.
- **Server:** A failure is said once per step, space and part in a window; the old per-step lines (*"Candidate prune"*, *"Tombstone prune"*, …) are gone.
- **Server:** New `ythril_housekeeping_space_failures_total`, `ythril_housekeeping_records_failed_total`, `ythril_interval_tick_skipped_total`, `ythril_unknown_write_fields_total` and gauge `ythril_housekeeping_quarantined_spaces` (labels: [Setup API](docs/integration-guide/11-setup-api.md)).
- **Housekeeping:** A repeating job still running skips its next tick; an error escaping a tick logs `<job> failed:`. The retention sweep removes up to 500 records per collection per 5 minutes and keeps this instance's expiry over a peer's update.
- **Records:** Automerge leaves a `merge_too_large` pair open. A conflict plan is `422` on `POST /api/graph_merge`, `409` on the REST merge route.
- **Records:** A merge relinks a hub in one transaction of few bulk writes. An entity delete with `cascadeToken` removes edges 500 per transaction with their tombstones, one `edge.deleted` webhook per edge after its chunk commits.
- **Records:** A bulk write reads a batch once and writes one block per kind; items still see earlier items. An item on an unwritten one names that refusal; a `$ref` key used twice refuses the batch.
- **Records:** A converge that loses a race is decided again against the current record; losing twice is `409` on a create door and an item error in a batch. `save_bulk` declares the `id` of fact and chrono items.
- **Sync:** (breaking) `sinceSeq` answers `400`; riders, the grouped tombstone answer and the import's `counterBehind` are gone; `ythril_seq_horizon_oldest_hold_seconds` is now `ythril_record_position_oldest_hold_seconds`. A mesh push sends only tombstones issued here.
- **Sync:** A fork's id derives from the parent's id, the version it forked at and its whole body. Documents past the 500-per-family cap and records the store refuses count in `rejected`; an older receiver accepts an eleventh fork.
- **Sync:** A link under another id for linked endpoints is `skipped`. A space's Merkle root is not re-read when nothing changed: `GET /api/sync/merkle` and `merkle: true` cycles are far cheaper; root date: `computedAt`.
- **Sync:** Each space gets a `(pos, _id)` index per record collection, built in the background on first start (paging stays tie-safe, slower). Each record stores its delivering peer (`deliveredBy`: local, never sent or shown).
- **Sync:** New `ythril_sync_tombstones_applied_total`, `ythril_sync_tombstones_declined_total` and gauge `ythril_sync_tombstone_rereads_owed`. New `ythril_sync_file_arrivals_total{door,outcome}` counts file arrivals.
- **Sync:** A subscriber that left a pub/sub space gets `423` `space_declined` once; the publisher stops sending it; sync history lists it `declined`, not held. A tombstone of a type the receiver does not know still answers `400`; the sender resends once upgraded.
- **Embedding:** The bundled model runs in a supervised child process: embedding cannot block the server, nor a native fault take it down; it exits after 10 idle minutes.
- **Embedding:** `mem_limit` or a pod memory limit counts both processes. The child holds no secrets. A lost process is replaced after a growing delay; a record killing it three times is `failed`, the crash in its `lastError`.
- **Embedding:** New `ythril_embed_wait_seconds`, `ythril_embed_process_restarts_total`, `ythril_embed_process_state`; `GET /api/admin/pipeline-status` gains `inference` and `state: "down"` on a sticky load failure.
- **Embedding:** A recall query is embedded ahead of queued documents; `embedConcurrency` keeps its defaults (2 bundled, 8 external). A model that cannot load stays failed until it, an offline flag or the process restarts.
- **Embedding:** `POST /api/brain/spaces/:id/reindex` and `space_reindex` record a run and return; it survives a restart. `GET .../reindex-status` and `space_meta` carry `reindexRun: { running, remaining, failed }`: poll until `running` is `false`; recall refuses until every record is rebuilt.
- **Search:** `filter`'s `limit` stays uncapped: a single-space read stops at twice the answer budget and answers `truncated` with `nextSkip`. `recall` and `similar` with `traverse > 0` walk up to 16 result rows together.
- **Search:** Fused results carry `vectorRank` and `lexicalRank` beside `fusedScore`. An answer the size budget cuts carries `budgetBoundBy`.
- **MCP:** `recall`, `similar`, `filter` and `read_spill` take their size parameters from one schema: MCP accepts any `maxBytes` and raises a `maxChars` under 1000 to it. `list_embed_jobs` takes `skip` and returns `transientFailures`.
- **MCP:** Tool calls cache one validator per token reach (64 kept), counted in `ythril_tool_validator_cache_total{result="hit|miss|evict"}`. Delete tools and `move_file` say which peers a deletion reaches.
- **Schemas:** A schema-library type reads as `{ "$ref": "library:<name>", ...definition }` on `GET /api/spaces/:id/meta` and `space_meta`; `resolve=false` returns the stored `{ $ref }` alone.
- **Spaces:** `GET /api/spaces/:id/meta` and `space_meta` keep `stats` and `actualSchema` per space until its records next change. The admin wipe of a space in no network answers `status: "wiped"` beside `deleted`.
- **Spaces:** Deleting or wiping a space shows its outcome and owed retry in the Danger tab, owed changes show on Networks and the Spaces list, and the confirmation says whether it acts at once or opens a vote.
- **Networks:** A closed or democratic network connects every member to a newcomer; entries others propose wait for **Accept** (REST, or MCP `network_introduction_accept`), listed as `introductions`.
- **Networks:** A club is a mesh: members pair directly via `POST /api/sync/networks/:id/pair` and `/pair/confirm`. A deletion or wipe a vote passes is applied as a completed act: retried on failure, the space write-closed and its peer exchange held until done.
- **Networks:** A deletion or wipe the proposer's own yes passes (a club or pub/sub network, or a sole member) is applied at once, answering `200`.
- **Files:** A file's extract returns its converted Markdown whole or in whole paragraphs paging to the end (was cut at 256K characters); its image list says when cut. `GET …/files/extract` takes `read_file`'s budget parameters.
- **Files:** A chunked upload's `202` carries `maxBodyBytes`; a chunk may send `x-expected-sha256` (`422` on a mismatch). A push above a peer's single-body limit goes chunked (was `413`).
- **Files:** A delete tombstones the links this instance wrote from the file and its derived ids, not others'. `read_file` and the extract hold only their window. An unknown extension is `skipped`; a twin with a job in progress is left alone.
<!-- file-act-codes -->
- **Files:** Every refused or failed file act carries one `code`: `path_blocked`, `destination_exists`, `destination_held_after_move`, `confirm_required`, `space_root_refused`, `move_still_owed`, `act_not_recorded`, `file_system_fault`, `space_retired`.
- **Import/Export:** The admin export omits this instance's own state; the import never keeps the replaced copy's stamps or sync base.
- **Import/Export:** The import drops file chunks, face records, byte-describing file keys and a restored file's old `embedding`, and names records restored over a local deletion in `restoredOverTombstone`.
- **UI:** **Settings → Preferences** has a **Date and time** card (**Automatic**, **ISO 8601** or **Day.month.year, 24-hour**; **local time** or **UTC**), kept in this browser.
- **UI:** The Files page says why a rename, delete or new folder was refused; a remedy stays until dismissed and a server fault shows its request id. Sentences name each record kind by its tab (Räume → Spaces, Akta → Pliki).
- **UI:** Settings → Spaces shows a space waiting for search as "Waiting for search service". The Graph view reads every page of `graph_traverse` and says when the walk stopped at its `limit`.
- **Docs:** The hosting guide names `YTHRIL_MONGO_MEM_LIMIT` (default `4g`). Help gains a testing guide. The integration guide's tool tables come from code; an edge's `type` is free text.
- **Backup:** A restore reports, per space, files no longer matching their records (the page, `GET /api/admin/data/restore`, the log), and repairs nothing ([guide](docs/integration-guide/12a-data-management-api.md)).
- **Webhooks:** `ythril_webhook_first_deliveries_lost_total` gains `reason` (`not_stored`, `not_known_stored`), counting every retry-row write; alert on `not_stored`. New `ythril_webhook_probes_total{outcome}`, `ythril_webhooks_failing`; answers carry `nextProbeAt`, `probeAttempts`.

### Fixed

- **Errors:** A write the store could not finish answers `503 retryable`; a timed-out transaction leaves no document locked.
- **Contradictions:** The structured scan found no fact or entity property conflict: the seed had no claims (since July 2026).
- **Sync:** A relay forwards what it pulled; a tombstone-only cycle moves the marks; a relayed tombstone reaches every hop before it is pruned.
- **Sync:** A chrono `type` outside the space's vocabulary is still stored on pull (a push answers `unknownType`). A pull that finds one version under different text forks as a push does.
- **Sync:** Strict-linkage violations are recorded for every landed edge and link, on every door, once per dangling end after a pull or push is whole. A push no longer waits for it; a part-way pull checks what landed.
- **Sync:** A file deletion reaches every peer once: its tombstone is sent once per path once the file is gone, never pruned unsent, and survives a wipe or a peer that sent the bytes first.
- **Sync:** A stalled write cannot stop replication (the write bound ends it): gauge `ythril_record_position_oldest_hold_seconds`, warning `record position held …`.
- **Sync:** A pull counts a file under a decomposed (NFD) name once, touching its bytes in place.
- **Sync:** A driver argument error drops only its own document (`rejected`; a single route `400`). a tombstone `instanceId` blank or over 256 characters is refused.
- **Sync:** A file deleted on one peer is removed on the others at the version it names; one re-created since is kept. An admin restore removes a file description, source, property, tag or mark its backup lacks (`keysRemoved`).
- **Files:** A peer's file, pushed or pulled, is processed by this instance's rules (converted, chunked, media); a new version replaces old passages; a failed record write leaves no new file unless the database was down.
- **Files:** Changed media over a `complete` file is analysed again. A re-upload with metadata takes one seq; a no-op write none. A soft-deleted file keeps no description, vector, chunk or face; its record goes one file retention window after deletion, or stays with no window.
- **Files:** A record ends wholly at one path, a case-only rename moves it, a retried move completes only one it began, a move carries queued jobs.
- **Files:** A deleted file no longer returns from a peer unless re-created; a delete (audited `kind: "directory"` for a tree) takes its derived records and embed jobs, even a running media job's, on every door. A file's id is its canonical path (NFC, no `.` or empty segments); peers reject others.
- **Files:** A media or conversion job writes nothing for a file deleted, moved or wiped mid-run; the TTL sweep removes rows a previous version leaked. A moved file is re-embedded and keeps its cached hash; a deleted one is no longer a near-duplicate, contradiction or fresh recall hit.
- **Files:** New `ythril_file_act_answers_total{code}`, `ythril_file_move_rows_replaced_total{space}`, `ythril_file_move_link_fallback_total`; without hard links a move renames, defeatable by a foreign write.
- **Records:** A small entity merges into a hub of any size; a too-large refusal says *more than* the bound. Two writers can no longer both store an edge under a `functional` label in a `strict` space.
- **Records:** A cascade-removed edge always leaves its tombstone. `graph_traverse` and its REST twin answer whole nodes in hop order with `skip`/`nextSkip`, `remainderDump`, `limitReached`.
- **Schemas:** `GET /api/schema-library` answers `usageCounts`; the dry-run reports checked-of-total per collection.
- **Schemas:** `PATCH` and `schema_update` store `meta.stampSkew` and `whenDuePasses` (one refused, one dropped); a library `PATCH` no longer drops `suppressEmbeddings`, `endpoints` and `functional`.
- **Networks:** Every door opening a vote round answers it as the vote list shows; a joiner past its deadline loses its credential next sweep. A round ends at its deadline unattended; a peer's round past it, past 72 hours or concluded here is never adopted.
- **Housekeeping:** A failing or hung space no longer stops a background job for others. New `YTHRIL_HOUSEKEEPING_OP_TIMEOUT_MS` (default 240 s) ends each database operation. An unresumed reindex retries every few seconds; a dead sweeper's run is taken over at lease expiry.
- **Housekeeping:** A pass ends early when the store does not answer or 3 spaces in a row time out; a timed-out space is skipped 60 s, doubling to 300 s. Duplicate and contradiction scans report a failed lookup, skip a record that keeps failing and page past 500.
- **Server:** Background jobs no longer log under the arming request's id. An unknown tool answers `404`. Own `config.json` writes never reload the instance; no schedule arms once shutdown begins.
- **Database:** Pushed, pulled and store-side bulks write in chunks of at most 99 999 operations and 16 MiB; a duplicate key then a timeout answers `503`, not `400`. The `MONGO_URI` user must be able to list and end its own operations.
- **Database:** A write answered `503` "timed out, retry" can no longer land after the answer (the server's deadline ends it, 500 ms backstop). `POST /api/admin/data/config/test` answers an unreachable host `200` `{ "ok": false, "error": … }`.
- **Backup:** A scheduled backup's failure line reads `Scheduled backup failed: …` (was `… error: …`).
- **Backup:** A restore holds each space until it equals the backup with every index (a failed unique one retries), never lowers its counter, resumes after a crash; peers resend what followed. A migration no longer comes back empty.
- **Media:** A job holds its file by path and is complete only after its file is; ffmpeg stops after 10 minutes, audio at 5, video at 1000 keyframes; a killed job leaves no plaintext; `reprocessSyncedImages` off skips faces on pushed images too.
- **Webhooks:** One subscription's retry backlog no longer delays another's. A failing subscription is probed until it recovers.

### Security

- **Errors:** Every door, the two `sync?wait=true` routes included, answers a store failure with one fixed `503` message; those routes echoed the driver's text (hosts, ports, the store's address).
- **Errors:** An unrecognised driver error answers `500` ("An internal database fault stopped this operation"), not `400` carrying its message; the database's own refusals stay `400`. Logged as `Store-side failure answered 503`.
- **Server:** Values quoted back in answers and stored error text (an embed job's `lastError`, a reindex run's, media job's and webhook delivery's `error`) are bounded and escaped; a refusal names its first five references, ten keys.
- **Spaces:** A write, delete or retry through a proxy space could reach members the token may not write (5.6.x too); personal views replace proxies.
- **Sync:** A planted tombstone blocks no create beyond its own id nor names this instance as issuer; a peer cannot lift a record's version to the ceiling or mark its rows as written here.
- **Sync:** One deletion rule decides every record and file tombstone: the issuer's own, or the direct upstream's on a pub/sub network or a tree, for what it delivered.
- **Sync:** A peer's file tombstone needs its issuer's or the upstream's authority (any admitted peer could); a relayed one keeps its issuer. A held one refuses a later copy only as a record tombstone would; a peer cannot block a path.
- **Sync:** A pull no longer fetches a file past the space quota, stores nothing from a body that is not as declared, and takes back bytes no row names.
- **Search:** No read answers `deliveredBy` or a write guard (`filter` did; `{embedding: 1}` returned every field), and a filter naming one by key or `"$field"` path is refused.
- **UI:** Import conflicts show a type's name as text; a blocked entity delete names what to edit first.

## Earlier releases

- [5.x](changelog/CHANGELOG-5.x.md) — 31 releases
- [4.x](changelog/CHANGELOG-4.x.md) — 6 releases
- [3.x](changelog/CHANGELOG-3.x.md) — 6 releases
- [2.x](changelog/CHANGELOG-2.x.md) — 17 releases
- [1.x](changelog/CHANGELOG-1.x.md) — 10 releases
- [0.x](changelog/CHANGELOG-0.x.md) — 18 releases
