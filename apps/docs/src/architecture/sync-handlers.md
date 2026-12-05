# Sync Item Handlers

How a pulled sync item is merged into the local data DB, and which file owns each rule.

This page describes the Rust core (`crates/memry-core`), which the Tauri app (`apps/desktop-tauri`)
and the iPhone app both link. The core has no handler object per type. It makes one `match` on the
item's type and keeps each rule in one file. The Electron app (`apps/desktop`) applies the same
rules through its own TypeScript handlers. The two clients agree through `docs/protocol/` and the
vectors in `packages/contracts/test-vectors/`, not by sharing code. Paths below are relative to
`crates/memry-core/src/` unless they name another crate.

## Owners

| Rule                                         | Owner                                                                                                   |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Pick the merge for an item's type            | `apply_record` in `sync/apply/record.rs`, the one `match` on the type (chapter 06 §6.8)                 |
| Apply one pulled page                        | `apply_page_into` in `sync/apply.rs`                                                                    |
| Apply a pulled delete                        | `apply_tombstone` in `sync/apply/tombstone.rs`                                                          |
| Vector-clock compare and merge               | `compare` and `merge` in `sync/clock.rs`                                                                |
| Document-level gate (§6.3.1)                 | `document_gate` in `domain/task_merge.rs`                                                               |
| Field-level merge (tasks, projects)          | `sync/field_merge.rs` and `domain/task_merge.rs`; versioned keys in `sync/versioned_apply.rs`           |
| Settings (§6.9)                              | `sync/settings_merge.rs`                                                                                |
| Journal tags and properties (§6.12)          | `sync/journal_merge.rs`; one journal item per day in `sync/journal_day_merge/`                          |
| A concurrent merge re-queues its result      | `sync/hardening/requeue.rs`                                                                             |
| Keys this build does not model survive       | `StoredPayload` in `storage/repositories/payload.rs` (chapter 13 §13.2)                                 |
| Omitted key versus explicit `null`           | `merge.rs` of each overlay type: `domain/inbox/`, `domain/calendar_items/`, `domain/home_page/`         |
| Push payload rebuilt from the live row       | `push_payload` in `storage/repositories/sync_items.rs` (§6.5.2 P2)                                      |
| Row and push obligation in one transaction   | `enqueue` and `commit` in `sync/outbox.rs`                                                              |
| Local-only notes never reach the server      | `enqueue` in `sync/outbox.rs`                                                                           |
| Keep text a pulled delete never saw          | `sync/delete_keep.rs`                                                                                   |
| Drop queued edits of a deleted item          | `drop_queued_edits` in `sync/apply/tombstone.rs`, through `sync/outbox.rs`                              |
| Server answers `SYNC_DELETE_WINS`            | `sync/delete_wins.rs`                                                                                   |
| A child whose parent is missing              | `sync/hardening/orphans.rs`                                                                             |
| A record this build's schema refuses         | `sync/refused_items.rs`                                                                                 |
| Vault files and renderer events after a page | `ApplyObserver` in `sync/driver/observer.rs`; observers listed in [After the commit](#after-the-commit) |
| Platform seams (keychain, HTTP, network)     | traits in `seams/`, desktop implementations in `crates/memry-desktop/src/seams/`                        |

## Dispatch

Chapter 06 §6.8 is a table over item types. `apply_page_into` hands every pulled record to
`apply_record`, so the steady-state pull and the first sync's metadata pass both reach the same
choice. A third inbound path gets it by construction.

- `task` and `project` run the document gate, then the per-field rule (§6.3).
- `settings` runs dotted-path field clocks (§6.9).
- `journal` runs the document rule for every key except `tags` and `properties` (§6.12).
- `note` runs the document gate, then unions the note's attachment references (§6.8.1). A daily
  note's pictures merge id by id (`sync/day_picture_refs.rs`).
- `inbox`, the four calendar types, `canvas`, `vault_lock` (desktop builds only), `canvas_folder`,
  `home_page`, `sticky_draft`, `agent_conversation` and `agent_message` each have a `merge.rs` under
  `domain/<type>/` that follows the matching Electron handler rule for rule.
- The tag schema runs the document gate, then §6.11's join of its versioned `schema` key.
- Every other subscribed type runs the document gate alone (`apply_document`).

Two types are append-only. A `task_activity` id this device already holds live is skipped, and an
`agent_message` is written once: an id this device holds keeps the local record.

A merge that fails is never a skip. `apply_record` flags the row corrupt with the reason
(`refuse`) and the page goes on (§13.2 rule 5), so one poisoned row cannot hold the cursor forever.
If SQLite rolled back the whole page transaction (a full disk, an interrupt), the error propagates
and the page applies again on the next pull. A record a type's schema refuses goes into the
refused-items ledger, and a later core build re-fetches it by id.

## Conflict Resolution

`document_gate` compares the two record clocks. A local clock that dominates skips the remote. A
remote clock that dominates stores the remote. For a type with no field rule, concurrent clocks
store the remote under `merge(local, remote)`, never the remote's own clock: dropping the local ticks would lower the
clock total and hand the next concurrent peer the win (§6.10).

Every merge branch re-queues the merged row in the transaction that stores it
(`sync/hardening/requeue.rs`, §6.5.2 P3). Example: task `t` is at `{a:1}`. Device A retitles it
(`{a:2}`, pushed) and device B changes its due date (`{a:1,b:1}`, pushed). A pulls B's row and
keeps both edits under `{a:2,b:1}`. Without the re-queue, A never pushes that union, and B keeps
the old title until someone edits `t` again. The push rebuilds the payload from the live row, so
the union clock goes out as stored and is not ticked again. Two devices that merged the same pair
then settle instead of ping-ponging.

Tasks and projects merge field by field over their declared fields (`domain/task_merge.rs`,
`sync/field_merge.rs`). See
[Sync Protocol](/architecture/sync-protocol#field-level-merge-tasks-projects).

Settings merge per dotted path (`sync/settings_merge.rs`): the higher tick sum wins and the remote
wins a tie. A path whose winner has no value keeps the local value. An older build strips a setting
it does not model but still echoes its clock, and removing on that echo would delete the setting
everywhere. A path whose local clock is concurrent with or ahead of the remote's re-queues the
merged payload in the same transaction (#2399, #5506). A peer can push a payload it built before
pulling this device's tick, and the server, with no record clock for settings, stores it whole.
Without the re-queue the device that holds the newer value is the only one that ever has it. A
merge where every local clock is equal or behind queues nothing, so pulling back your own push does
not loop. The shared `settings-merge.json` vectors run against both clients.

Journals merge `tags` and `properties` per unit (`sync/journal_merge.rs`, chapter 06 §6.12). A unit
is `tags.<tagKey>` or `properties.<key>`, decided by its claims, and a winner with no value removes
the unit, so a removed tag stays removed. A unit's clock is the document clock its writer last
wrote it at, and a side's unit clocks count only while `fieldClocksAt` equals its `clock`. An older
build keeps the keys but ticks the clock past the stamp, so its payload is read whole at its clock.
An untrusted side clocks no unit, and its clock is its floor on every unit. A floor beats only a
claim it strictly dominates, so a concurrent write its writer never saw survives. A day applied
whole from an untrusted record keeps no unit clocks and stores the record's clock as
`fieldClocksFloor` (#5572). A merge that changed the remote's fields is stored at the union clock
ticked for this device and re-queued. One that holds the remote's fields is stored at the union
clock and not pushed. Local edits restamp the units in `apply_local_edit_in`
(`storage/repositories/sync_items.rs`). The shared `journal-merge.json` and
`journal-merge-sim.json` vectors run against both clients. One journal item exists per day:
`journal_day_merge::plan_inbound` owes a merge for a foreign id instead of storing a second row
(#2939).

## Keys This Build Does Not Understand Survive the Round Trip

A newer client can write a field this build does not model, say `snoozedUntil` on an inbox item. If
this build parsed the payload into its own type and pushed that type back, the next local edit
would push a payload without `snoozedUntil`, and the server copy would lose the field for every
device.

The core never rebuilds a payload from its model. `StoredPayload`
(`storage/repositories/payload.rs`, chapter 13 §13.2) keeps the received string verbatim and hands
projectors a parsed copy. On an unedited row the received bytes are what gets pushed. The one path
that serializes is `StoredPayload::merge`: it parses a copy, merges the changed keys into it, and
serializes that merged object with the unknown keys still in it. Keys nested inside a known object
survive the same way, because the whole JSON object is the input. `serde_json` keeps key order, so
the order of a note's `properties` does not reshuffle on other devices after an edit here.

The overlay merges keep the rule too: inbox and calendar records start from the local object and
insert every remote key. A record outbox row carries no payload at all (§6.5.2 P2). The push reads
the live `sync_items` row at send time through `push_payload`, so a queued row can never push a
frozen, older payload.

## Nullable Fields: Omitted vs Explicit Null

A nullable field has two remote signals, and they mean different things:

- **Key absent.** The sender predates the field. Keep the local value.
- **Key present, value `null`.** An explicit clear. Apply it.

Collapsing them loses data either way. Reading absence as a clear lets an older peer wipe a field it
has never heard of. Reading `null` as absence strands a real clear forever: unsnooze, unarchive and
unfile all push `null`, and ignoring that would leave an item snoozed on the other device.

`domain/inbox/merge.rs` lays the remote over the local payload key by key: an omitted key keeps the
local value and a `null` clears it. `title`, `type` and `attachmentId` are the exceptions
(`NEVER_CLEARED`): a `null` keeps them, matching the Electron handler's reads, and a capture's upload
never un-happens. With no local row, the remote applies as it arrived.

`domain/calendar_items/merge.rs` follows the four Electron calendar handlers, which read most keys as
`data.x ?? existing.x`. There a `null` keeps the local value, and only the external event's rich
fields (`attendees`, `reminders`, `visibility`, `colorId`, `conferenceData`) and the event's routing
keys are read by presence. `domain/home_page/merge.rs` keeps an absent `name`, `position` or
`widgets`, skips a record that sends one of them as `null`, and clears `icon` or `cover` on `null`.

## Delete Wins Over a Concurrent Write

`apply_tombstone` (`sync/apply/tombstone.rs`, chapter 05 §5.8) records a clocked tombstone's clock
for a later re-create of the id, then weighs it. Only a live local row whose clock happens strictly
after the tombstone keeps the item. A local clock merely concurrent with the tombstone loses: the
row is deleted and the local edit is dropped. A tombstone with no clock applies unconditionally. A
pulled `settings` delete is skipped (#5433): no client issues one, and applying it would wipe every
preference.

The delete is one transaction: the record row, its projection, and for a note or journal the body
log. A crash between them would leave a deleted note with a live body, which §7.15 forbids, so a
failure rolls the delete back and the page applies again.

Before the row goes, `delete_keep::keep` saves text the delete never saw (#3029). The text of a note
or journal day counts as unseen when a local change still waits in the outbox, the local clock is
concurrent with the tombstone, this device's last own body update is no earlier than the delete
minus 60 s, or the tombstone's body state vector does not cover an update in this device's log
(#3037). A vault file that holds bytes the document never took keeps its text whatever those rules
say (#5758, #5796). The text becomes a new inbox `note` capture, written inside the tombstone's
transaction, so a delete that arrives again finds the row gone and keeps no second copy. The
`delete-keep.json` vectors pin the rule against the Electron implementation.

Then `drop_queued_edits` retires the item's queued non-delete rows (#5413, #5427). Pushed, such a row
is an update the server stores over the tombstone, and the item comes back on every device. A
re-create whose clock is after the delete returned earlier, so it stays queued. A document's queued
body updates and its body debt go with the body log (#5379, #2297).

The server applies the same rule from its side and answers a push against a tombstoned id with
`SYNC_DELETE_WINS` unless the incoming clock happens strictly after the stored one.
`sync/delete_wins.rs` owns the answer. The answer is a bare server string, so it deletes nothing by
itself: the push wave pulls the id with its markers, and the row is deleted only on a signed
tombstone, an attested marker, or an unattested marker this device remembered. Otherwise the row
stays live and the edit is acknowledged. An unattested marker the reconcile kept a row against is
applied as a delete before the push, because the server has no clock to refuse that edit with and
would undo the delete on every device.

## Local-Only Notes Must Not Reach the Server

A local-only note never leaves the device, and that holds for its deletes too. A tombstone carries
no body, but the note's id and deletion time would still be encrypted, uploaded and fanned out to
every device in the vault.

`outbox::enqueue` (`sync/outbox.rs`) is the one place the rule lives. Every writer reaches the
outbox through it, record rows (deletes included) and body updates alike, so a writer cannot forget
the rule. It returns `None` for a local-only note's change and queues nothing. The note's own
`sync_items` row is still written, so local state is complete and only the push is withheld. The
flag lives in `domain/note_files.rs`. Clearing it queues the whole note.

## Missing Parents

Three record types name a parent: a task its project, an external calendar event its source, and
an agent message its conversation. The core stores the child as it arrives, with no foreign key
between record rows, so a child that lands before its parent applies normally and nothing loops.

`sync/hardening/orphans.rs` repairs what is left at the end of a pull run that reached the head of
the feed and applied something:

- **A parent this device never held is fetched by id**, once per parent per pull loop. A parent the
  server does not serve stays absent, and its children stay.
- **A task or external event whose parent is a tombstone here is tombstoned**, and the delete is
  pushed. The children are fetched again first, so a move a peer pushed with the parent's delete
  lands before the check. A child with a local change queued is left to that change.
- **A message of a deleted conversation is kept.** No conversation delete cascades to its messages.

Only a tombstone counts as gone. A parent the server merely did not return keeps its children,
because absence carries no clock (chapter 05 §5.12.3). On the push side, `sync/outbox/claim.rs`
sends a parent's delete only while no row of the child type is queued, so a move in backoff is never
overtaken by the delete it came with.

## Row and Push Obligation in One Transaction

The outbox is the one table whose loss loses a user's work. `outbox::enqueue` refuses to run in
autocommit mode, so an outbox row written outside its source row's transaction is a runtime error.
`outbox::commit` opens the transaction, writes the source row, then the outbox row, and returns a
`Durable` acknowledgement only after the commit. A crash therefore leaves either both rows or
neither, and no sweep is needed to find clocked rows with no queue row.

A record enqueue supersedes every earlier non-CRDT row for the same `(item_type, item_id)`, because
the push rebuilds the whole item from the live row. A CRDT row never coalesces: the Yjs update bytes
are the change, and the server acknowledges each one against the sequence it assigned.
`apply_local_edit_in` (`storage/repositories/sync_items.rs`) refuses autocommit for the same reason.

## Atomicity

`apply_page_into` applies a page's items and the pull loop (`sync/pull.rs`) advances the one record
cursor only after they are applied (§5.11). A delete runs in one transaction, and every merge branch
writes its row and its re-queue together.

Atomicity stops at the data DB. Vault files, attachment downloads and renderer events follow the
page after it commits.

## After the Commit

The core writes no vault file and sends no renderer event from inside an apply. After a pulled page
commits, it tells each `ApplyObserver` (`sync/driver/observer.rs`) what the page changed. Observers
run off the async runtime, so a slow file write never holds the database writer, and a panic in one
observer call does not stop the others. The Tauri app registers these observers:

- `crates/memry-desktop/src/sync/disk.rs` schedules the vault file write-back for each changed note
  or journal day, and reconciles locks.
- `crates/memry-desktop/src/sync/attachments/mod.rs` downloads the attachments a pulled note needs.
- `crates/memry-desktop/src/canvas/mirror.rs` writes pulled canvases to disk.
- `Loop::observers` in `crates/memry-desktop/src/sync/run_loop_pass.rs` sends the renderer events,
  reports notes too large to push, and records conflict telemetry.

[Desktop Runtime (Tauri)](/architecture/desktop-runtime#where-sync-runs) shows where sync runs in
the Tauri app.

## Adding a New Sync Type

1. Specify the payload in chapter 13 of `docs/protocol/` and give the type a row in chapter 06 §6.8.
2. Add the type to the lists in `packages/contracts/src/sync-api.ts` and to
   `RECORD_SYNC_ITEM_TYPES` (and `SUBSCRIBED_ITEM_TYPES` when the core subscribes to it) in
   `protocol/types.rs`.
3. A type that runs the document gate alone needs no apply code. Any other rule gets a
   `merge.rs` under `domain/<type>/` and an arm in `apply_record`.
4. Add a projector under `storage/repositories/projectors/` when the app reads the type from a
   table.
5. Write local changes through `outbox::commit`, so the row and its push obligation commit
   together.
