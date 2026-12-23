# CRDT & Notes Sync

Notes and journal entries are Yjs documents. Yjs is a CRDT (conflict-free replicated data type): two devices that edit the same note offline each produce updates, and applying both sets of updates in any order gives the same document. The desktop app's documents are owned by the Rust core (`crates/memry-core`) and served to editor windows by the desktop crate (`crates/memry-desktop`).

## Source of Truth

The Yjs document is canonical. Markdown is a derived, lossy export: useful for `.md` interop, but not authoritative.

The corollary is a rule: **the editor writes to the document whenever a vault is open**, signed in or not, online or not, with an account or with none. An edit that does not enter the document does not exist. It can reach the markdown file and still be lost, because the next thing that rebuilds the document, such as a sign-in that pulls the note's server body, writes that document back over the file. Nothing fails to merge in that sequence. There is nothing to merge.

So the editor gate asks one question, "should this note's local document be live?", and the answer is yes for every note (`isLocalCrdtDocLive` in `apps/desktop-tauri/src/renderer/src/sync/collaboration-status.ts`). The sync session may decide whether anything is synced. It never decides whether the editor writes to the canonical store.

## Where documents live {#the-tauri-editor}

The desktop backend is Rust with no JavaScript in it, so the Rust core owns the documents editor windows type into. The pieces:

- `crates/memry-core/src/api/editor.rs` (`Editor`): opens a note's or journal day's document for a window, stores each window edit, and hands every committed update to the document's listeners.
- `crates/memry-core/src/crdt/editor_resident.rs` (`Resident`): which documents are in memory and which windows hold each one.
- `crates/memry-desktop-kernel/src/editor/`: `EditorHost` serves the editor to windows over Tauri channels (`host.rs`), holds typing while an outside edit lands (`typing.rs`), compacts logs on a timer (`compaction.rs`), and lists, restores and keeps versions (`versions.rs`).
- `apps/desktop-tauri/src-tauri/src/commands/editor.rs`: the window-facing commands, `crdt_open_doc`, `crdt_apply_update`, `crdt_sync_step_1`, `crdt_sync_step_2`, `crdt_close_doc` and `crdt_typing_sent`.
- `crates/memry-desktop-kernel/src/vault/`: the consumer that feeds outside edits into documents, the write-back that writes bodies out to files, and the late-write watch. [Vault Files](/architecture/vault-files) covers the consumer and the write-back.
- `crates/memry-desktop-kernel/src/locks/`: read-only locks on disk.

There is no separate document store. A document is the replay of its update log in the vault's `.memry/core/data.db`, so the documents in memory are a cache that can always be rebuilt from the log.

### Documents in memory

A window opens a document and receives its whole state in one frame (`crdt_open_doc`). Each window that opens a document is a named holder, so a window that opens a note twice holds it once, and a closed window lets go of everything it held (`EditorHost::forget_window`).

Up to 32 documents stay in memory (`EDITOR_LIFECYCLE` in `editor_resident.rs`). A document no window holds leaves 30 seconds after its last holder let go, and the host sweeps for those every 15 seconds (`SWEEP_EVERY` in `editor/host.rs`). A held document is never evicted, so more than 32 open notes stay in memory. Coming back to a note later replays its log from SQLite, which costs a read instead of memory.

A log that does not replay leaves the document `Unreadable`. The window gets an error, never a half-built document, and the core does not try the same log again on every request.

### A window edit

`Editor::apply_update` takes one Yjs update from a window:

1. It applies the update to the resident document first. An update `yrs` (the Rust Yjs port) refuses writes nothing. An update that changes nothing, such as a resend, is not stored, queued or sent on.
2. It writes the update row and its outbox row in one transaction. A local-only note gets the update row and no outbox row. The bytes are stored exactly as the window sent them (protocol chapter 12 §12.5.0).
3. Only after the commit does it hand the update to the listeners. When the rows or the commit fail, it drops the resident document, and the next access replays it from the log. A document in memory therefore never holds an edit the log does not.

The host then schedules the note's write-back, which writes the file once the note is quiet.

**Read-only notes take no window edit.** The open's answer says why a document is read-only: the note or a folder above it is locked, the file is large-file class, the file is in an excluded folder, or the vault's database opened read-only (`read_only_name` in `editor/mod.rs`). `apply_update` checks again under the writer and refuses before it applies, stores, queues or sends anything.

### Fan-out and origins

Every update reaches each listener with its origin (`crates/memry-core/src/crdt/body_writes.rs`):

| Origin     | Byte | Written by                                        |
| ---------- | ---- | ------------------------------------------------- |
| `Local`    | 0    | a window's edit; it names the window that sent it |
| `Remote`   | 1    | a merge from the server                           |
| `External` | 2    | an edit to the vault file made outside the app    |
| `System`   | 3    | the app itself: a command, a repair, a restore    |

`EditorHost` sends each update to every window that has the document open, except the window that sent it. A channel message is the origin byte followed by the update bytes (`frame` in `crates/memry-desktop-kernel/src/editor/mod.rs`). The renderer applies every origin as `'remote'`, so its provider never sends an update back. Byte 4 alone (`PURGED`) means the document was purged by a delete; the window drops its copy and opens the document again. Bytes 5 and 6 are the typing barrier (`editor/typing.rs`), described in [Vault Files](/architecture/vault-files#the-consumer).

Every other writer of a body log reaches the open documents too: a sync merge, an outside edit fed from the file, a note or journal command, a version restore. The editor observes its vault's database. After any write that touched the log of a document in memory, it reads back the rows that write committed, applies them, and passes each one that added something to the listeners with the writer's origin (`api/editor/catch_up.rs`). A write that rolled back adds nothing.

A window subscribes before the core opens the document for it. An update committed while the open runs then arrives either in the state the window receives or on its channel. Yjs ignores the copy it gets twice. The renderer's sync step 1 after the open (`crdt_sync_step_1`) closes the same gap a second way.

### Offsets count UTF-8 bytes

Every index a core document takes or returns counts text in UTF-8 bytes (`OFFSET_KIND` in `crates/memry-core/src/crdt/registry.rs`, #3601). Block edits, the tag rename and the writing-tools sentinel removal all count bytes, as does the iOS `BlockEdit` range. #4194 made every index write agree on this for non-ASCII text, with the cases in `crates/memry-core/tests/offset_kind.rs`.

The offset kind never reaches the wire: an update encodes item clocks in UTF-16 whatever the document counts in, so every client exchanges the same updates. `StickyIndex` mixes the two units on non-ASCII text, so writing-tools anchors resolve on a UTF-16 copy of the text instead.

### Seeding, compaction and quit

The vault consumer seeds a new note's body from its file (`seed_body_if_empty` in `crates/memry-core/src/domain/external_feed.rs`, called from `crates/memry-desktop-kernel/src/vault/consumer/body.rs`). The open's answer carries `needsSeed` when a document's body is still empty and no server body is owed. A note that is owed its server body is never seeded from the file, because a seed shares no Yjs items with that body and the merge would hold both (#2536). The renderer does not bind an editor to such a document. It keeps the editor on the note's markdown, and the first save seeds the document.

The host compacts logs every 60 seconds (`COMPACT_EVERY` in `editor/compaction.rs`). A document whose log grew by 512 KiB since its last compaction is folded (`COMPACTION_GROWTH_BYTES` in `crates/memry-core/src/api/editor/compaction.rs`). The fold rewrites the log, never a window's copy, so an open window keeps typing through it and receives nothing.

On quit, `flush-writebacks` writes every waiting note to its file, and `close-snapshots` then keeps the file of every note a window still holds as a `close` version (`crates/memry-desktop-kernel/src/vault/consumer/tier/writeback.rs`). See [Quit and Shutdown](/architecture/shutdown).

### Versions

A version is a whole note file kept in the `note_snapshots` table of `.memry/core/data.db`. Versions never sync. One function writes them, `keep` in `crates/memry-core/src/domain/note_snapshots.rs`, with these rules:

- **Deduplicated by hash.** A text the note already holds as a version is not kept twice. The existing version is moved up to the newest instead, so a text that comes back is not the next one pruned.
- **5 minutes between automatic versions.** An `auto` or `timer` version is skipped when the note's last version is less than 5 minutes old (`MIN_INTERVAL_MS`).
- **Significant means 10 words or bytes the app did not write.** A replaced body that the app wrote is kept when the word count moved by 10 or more (`is_significant`). Bytes the app did not write, such as an outside edit or a peer's merge the file never held, are always kept.
- **50 per note.** Each kept version prunes the note to 50 (`MAX_PER_NOTE`), oldest first, never the version just kept. A version kept because the app wrote over outside bytes (`OutsideWrite`, stored as `significant`) prunes only `significant` versions (#4195). A tool that rewrites a locked note's file in a loop therefore rotates the significant versions and never pushes out a `close`, `manual`, `auto` or `timer` one, even when that leaves the note at 51.
- **Dated never behind the newest.** A version is dated now, or just after the note's newest version when the clock is behind it, so the version just kept is always the newest.

The callers decide when a version is kept. Paths under `vault/`, `editor/` and `locks/` are in `crates/memry-desktop-kernel/src/`:

| When                                                                                                                   | Reason                         | Code                                            |
| ---------------------------------------------------------------------------------------------------------------------- | ------------------------------ | ----------------------------------------------- |
| The write-back replaces the file and moves the body by 10 words or more                                                | `significant`                  | `vault/writeback/pass.rs`                       |
| The write-back replaces a file the app did not write                                                                   | `significant` (`OutsideWrite`) | `vault/writeback/pass.rs`                       |
| An outside edit replaces the body                                                                                      | `significant` (`OutsideWrite`) | `crates/memry-core/src/domain/external_feed.rs` |
| An outside edit meets typing the file does not have yet; the typing wins and the outside file is kept                  | `significant` (`OutsideWrite`) | `vault/consumer/body.rs`                        |
| A save replaces a file the app did not write, or moves the body by 10 words or more; a template apply changes the body | `significant`                  | `vault/app_edit.rs`                             |
| A restore replaces the body; always kept, even when a version already holds that text                                  | `significant`                  | `vault/app_edit.rs` (`keep_restore_point`)      |
| An outside change to a locked note is reverted                                                                         | `significant` (`OutsideWrite`) | `locks/restore.rs`                              |
| An outside writer writes into a file the app just replaced                                                             | `significant` (`OutsideWrite`) | `vault/late_writes.rs`                          |
| The note is open as the app quits                                                                                      | `close`                        | `editor/versions.rs`                            |

The `auto`, `timer` and `manual` reasons are kept for files written by other builds; this app writes none of them.

**Restore** (`notes_restore_version`, `apps/desktop-tauri/src-tauri/src/commands/notes_versions.rs`) replaces the note's body with the version's body in the note's write turn. It keeps the file it replaces as the newest version first, and the feed keeps the document's body when that body is ahead of the file, so the text the user had can be restored in turn. Windows receive the restored body as a `System` update. The note's frontmatter stays as it is, because it carries the note's id, tags and properties, which change only through their own edits. A locked note refuses the restore.

### Outside writers in the middle of a save

An editor that saves in place truncates the file, then writes it. Two guards keep its text when the app's own write lands in between.

**An emptied file waits 2 seconds.** A note file that reads empty over a row that names other bytes, and that the app did not write, is not taken as the note's new body until it has stayed empty for 2 seconds (`EMPTIED_SETTLE` in `vault/consumer/body.rs`). A writer's truncate and its write are moments apart, so the refilled file arrives first and is fed as one outside edit. A save that meets the empty file in the meantime goes into the document, but its file write is refused, so the app never renames over the writer's file (#4281).

**Late writes are kept as versions.** A writer that stalled longer still holds the file the app's atomic rename took off its path, and on Unix its writes land in that file, which no path names any more. When a write replaces a file the app did not write, and that file was modified within the last 10 seconds, the app keeps the replaced file open for 10 seconds and keeps each text the writer puts in it as a version (`vault/late_writes.rs`). The app's text stays on disk. At most 32 files are watched at once.

The replaced file is held open only on local volumes whose type is known to keep an open file across a rename: APFS, HFS+, exFAT and FAT on macOS, and ext2/3/4, btrfs, XFS, tmpfs, F2FS, ZFS, bcachefs and overlayfs on Linux. Windows and network volumes are never held, because a rename over an open file can fail there (Windows, SMB) or leave a `.nfs*` file in the vault (NFS). Text a writer adds after its vault closed is not kept, and the close logs it.

### Locks

A lock is a `vault_lock` sync record. The record in `sync_items` is the owner, and the `vault_locks` table of `.memry/core/data.db` is its projection (`crates/memry-core/src/domain/vault_locks/mod.rs`, `storage/migrations/data/0027_vault_locks.sql`). Setting a lock writes the record and its outbox row in one transaction, and a peer's lock merges in. A note lock is keyed by note id, so it follows the note through a rename. A folder lock is keyed by the folder's vault-relative path and covers everything under it. Two device-local tables sit beside it and never sync: `vault_lock_baselines` (the locked text of each locked markdown note) and `vault_lock_file_modes` (each locked file's permission bits before the lock).

The core refuses body and record edits to a locked note, such as a window's update and the note commands, and the app edit refuses a restore. `crates/memry-desktop-kernel/src/locks/` refuses what moves, creates or removes files, before anything is written, with the fixed texts "The owner made this note read-only." and "The owner made this folder read-only." (`locks/mod.rs`).

On disk, locking records a file's permission bits and clears its write bits; on Windows it sets the read-only attribute (`locks/mode.rs`). The record names one file by its identity: the inode on Unix or the file index on Windows, plus the birth time. A file replaced from outside therefore gets its own bits back on unlock, never more than it had. Every vault open brings the disk in line with the locks (`locks/reconcile.rs`).

**An outside edit to a locked note is reverted and kept.** The consumer asks `Locks::restore` (`locks/restore.rs`) before it feeds an outside edit of a note or deletes the note of a removed file. For a locked note whose file no longer holds its baseline:

1. The changed text is kept as an `OutsideWrite` version.
2. The baseline is written back over exactly the bytes just kept, or into the path while it is free when the file was removed. A newer outside edit is the watcher's next report, and is kept before it is written over.
3. The window shows a toast, "“{title}” is locked, so its outside edit was undone", from the lock-restored event (`apps/desktop-tauri/src/renderer/src/hooks/use-vault-lock-restore-notice.ts`).

Nothing reaches the document, the record or other devices. When the version cannot be kept, the file is left as it is, nothing is fed, and the consumer tries again later. Changes made while the app was closed take the same path: the watcher's first rescan reports removals, and the open walk reports edits. The app's own writes to a locked file go through `Locks::write_through`, which records what it wrote as the new baseline, so they are never reverted.

## Comments Change Marks, Never the Body

A comment lives in two places: the document's `criticMarkupMarks` array, and the file, where the write-back serializes it inline as `{==text==}{>>…<<}`. A mark's `start` and `end` are offsets into the note's markdown text with the CriticMarkup taken out.

While a window holds the note, the window owns the marks and the document owns the text. The review state (`apps/desktop-tauri/src/renderer/src/components/note/review/use-critic-markup-review.ts`) moves the marks with the user's typing, and `ContentArea.tsx` writes them to the document. A save of a note a window holds leaves the marks root as it is (`CriticMarks::Kept` in `crates/memry-core/src/markdown/convert/apply.rs`, chosen in `crates/memry-desktop-kernel/src/vault/app_edit/document.rs`, #4425), because the save may be older than the window's marks. Any other body replace takes the marks from the markdown.

### Marks follow the text at write-back

The document's offsets can be stale: a merge or another window moved the text after the window last wrote them. So the write-back places every mark again before it writes (`placed_marks` in `crates/memry-core/src/markdown/convert/note_body.rs`). A mark takes a range that holds its words and overlaps no range taken before it, and suggestions take theirs before comments. In order, a mark tries:

1. the same mark's range in the file, moved onto the current text through the text diff since the last write;
2. its document range, which comes first when it touches text the diff changed, because a peer that wrote its offsets is ahead of the file;
3. the copies of its words, in order.

A comment that finds no range is dropped when it starts inside a placed mark, when its words are gone, or when there is no file. Otherwise the file is kept as it is and nothing is written over it. The write-back puts no offsets back into the document.

### Review marks merge by id {#review-marks-merge-by-id}

The `criticMarkupMarks` root holds one plain object for each suggestion or comment. Yjs merges the array but never the keys inside an element. If two devices edit the same comment offline, the merged array holds two elements with the same id, in the same order on every device. The readers keep the first valid element of each id (`read_critic_marks` in `crates/memry-core/src/markdown/convert/roots.rs`, `readCriticMarkupMarksFromYDoc` in `packages/shared/src/critic-markup/yjs.ts`).

The writers (`write_critic_marks` and `writeCriticMarkupMarksToYDoc`) change only the elements that differ, ignoring key order. They delete removed ids and later copies of an id, insert new ids in place, and keep every element this build cannot read, so a newer build's marks survive (#5574). A rewritten element keeps the keys the writer does not know.

The writers compare the stored mark, read as this build reads it, with the new mark and ignore `start` and `end`. An element that differs only in its offsets stays untouched. The window moves offsets as the user types, so an offset-only write would replace a comment another device edited and lose that edit. As a result, the stored offsets of an untouched element can lag behind the text, which is why the write-back places marks itself.

A write coalesces adjacent deletes and adjacent replacements into runs. It never deletes and re-inserts an element it does not change: the stale copy would come before another device's concurrent copy of that id, so first-copy-wins would lose that device's edit or undo its delete. Each Yjs operation walks the array from its start, so a write that changes `k` separate runs of an `n`-element array costs O(k·n). Only many scattered changes in one write reach that limit.

The core's own comment reader for other clients (`crates/memry-core/src/crdt/comments.rs`) is read only: protocol §12.5.1 forbids a non-desktop client writing the root.

## Markdown Write-Back

Every local or remote document update schedules a write-back that re-serializes the whole document to its vault `.md` file. The write-back lives in `crates/memry-desktop-kernel/src/vault/writeback/` and is described in [Vault Files](/architecture/vault-files#the-write-back). The conversion it runs is [the Rust markdown converter](#the-rust-markdown-converter), which fails closed: a document it cannot represent leaves the file as it is.

## Local-Only Notes Keep Their Body

A note marked **Local only** never sends its record or its body to the server. The flag is `note_files.local_only`, and one check honours it: `enqueue` in `crates/memry-core/src/sync/outbox.rs` writes no outbox row for a local-only note, for a record row and a body update alike. Every writer reaches the outbox through that function, so a writer cannot forget the rule. The note's `sync_items` row and its update log are still written, so the note edits exactly like any other, signed out, offline, or with no account.

The snapshot pusher reads the same flag and refuses a local-only note (`Refusal::LocalOnly` in `crates/memry-core/src/crdt/snapshots.rs`).

`set` in `crates/memry-core/src/domain/notes/local_only.rs` is the one owner of the flag and settles what was queued:

- **On** drops every unsent record upsert and body update of the note, including a body update typed in the second before the toggle. A queued delete stays.
- **Off** queues the whole note, because nothing else will: the record, rebuilt from `sync_items` at push time, and the body as one full-state update. A full Yjs state merges idempotently with what peers and the server already hold.
- **A body too large for one update** (the server caps a decoded sealed update at 5 MiB, chapter 07 §7.3) is refused before anything is written. The flag stays on, nothing is queued, and the caller shows `TooLargeToSync`. The server never holds a record without its body.

The pull side does not check the flag. A local-only note's server body, if the server holds one from before the flag was set, is still pulled and merged.

## Snapshots and incremental updates

Note bodies reach the server two ways (chapter 07):

- **Incremental updates**: each Yjs update a window commits rides the outbox to `POST /sync/crdt/updates`.
- **Snapshots**: the whole document state, to `POST /sync/crdt/snapshot` or, for many notes at once, `POST /sync/crdt/snapshot/batch` (`crates/memry-core/src/crdt/snapshot_batch.rs`).

A snapshot is destructive: storing one makes the server delete every device's updates at or below its watermark (§7.7). So every snapshot passes `SnapshotGate` and `SnapshotPusher::prepare` in `crates/memry-core/src/crdt/snapshots.rs`, which refuse a document that is owed server state, local-only, purged, empty, or over the 5 MiB cap. A pushed snapshot stores the revision the server answered, and the watermark is the server's, never one the client computed.

The push wave requests a snapshot of every document whose updates the server stored. The shell polls `SyncDriver::snapshots_due` and runs a pass when one is due; the pass ends with `push_due_snapshots`, under the vault's pass gate, never beside a pull (`crates/memry-core/src/sync/driver/snapshots.rs`). The timing is 30 seconds of quiet, or 120 seconds from the first request for a document typed into continuously (`crates/memry-core/src/crdt/snapshot_cadence.rs`). At shutdown, `final_snapshots` pushes every pending one. Correctness never depends on a snapshot (§7.13.1); a snapshot only bounds the server's log.

## Note-Body Outbox

Body updates ride the same durable `outbox` table as records, as `crdt-update` rows (`crates/memry-core/src/sync/outbox.rs`). `Editor::apply_update` writes the update row and its outbox row in one transaction, so a crash, a quit while offline or a paused session loses nothing.

- **No coalescing.** A record enqueue supersedes the earlier row for the same item, because a record's payload is rebuilt from the live row at send time. A CRDT row is the opposite case: the update bytes are the change, so CRDT rows are never coalesced, and the server acks each one against the sequence it assigned.
- **Order.** The push wave sends CRDT rows first, grouped by document, then record rows, so a body edit never lands after its own note's delete (`crates/memry-core/src/sync/push.rs`).
- **Too large for one update.** An update over `MAX_UPDATE_PAYLOAD_CHARS` of base64 is never sent and never retired. Its batch goes as a snapshot of the whole document instead, which holds every update queued before it was encoded (`crates/memry-core/src/sync/push/crdt.rs`).

## Note Bodies From the Change Feed

A record push for a body edit carries `content: null`, so the record feed carries note metadata only. Bodies come down two ways: in the change feed's pages, and by a per-note pull.

**In the feed.** The feed pull declares `note_body` on `GET /sync/changes` (`PullLoop::with_note_bodies` in `crates/memry-core/src/sync/pull.rs`). Those pages carry the page's body rows in `noteBodies`, on the same cursor as the records (chapter 07 §7.17). `crates/memry-core/src/sync/note_body_feed.rs` handles them in two halves:

- **`fetch`** runs before the page applies and does the network work: each entry parsed on its own, a ref fetched, the envelope opened, the update parsed. Any failure costs that entry and owes its document a per-note pull; it never fails the page. After the first `429` of a page no further request is sent, and every entry still needing one owes its document instead. Three kinds of entry cost no request at all: one for a note this page deletes, one for a document this device holds no body state for (it is fetched whole when it is opened or when its record arrives), and a replay at or below the held `crdt:<docId>` cursor.
- **`land_and_advance`** is one transaction: the bodies stored, the debts recorded, then the record cursor. A body that cannot land is owed before the cursor moves past it, and a storage failure rolls the whole page back with the cursor unmoved. A body purged since it was fetched, by a delete or a revive, is owed rather than landed (#5356). The per-document cursor moves only over a contiguous sequence: an update past a gap is stored and its document owed.

Landed rows go into the update log. A document in memory merges them through the editor's catch-up, so an open window and the write-back see the change.

**Owed documents.** A document owed a per-note pull has one `meta` row, `sync.body_owed:<docId>` (`crates/memry-core/src/sync/body_debt.rs`). The row is written before the record cursor moves past the page that created the debt, and deleted only after a pull reached the end of the server's log and stored all of it, or when the document is tombstoned. The invariant: a live note or journal whose record came from the server and whose server body the log does not wholly hold is owed.

**The per-note pull** (`crates/memry-core/src/sync/body_pull.rs`) fetches the snapshot first when the cursor is `0` or the server advertises a snapshot revision different from the stored one, skips replays, and stops at an update it cannot open instead of advancing past it, so no update is skipped for good. A page's update rows and its cursor move in one transaction. The body step of each sync pass works the debts off within 200 requests a pass (`BODY_REQUEST_BUDGET` in `body_step.rs`); a `429` or a lost network ends the step, never the pass. After a first sync with partial coverage, the foreground drain keeps pulling rounds of at most 400 owed documents until none is owed (`body_drain.rs`).

**Older rows.** The feed never serves a row written before the server's cursor migration. The first time a server serves `noteBodies`, the device owes a pull to every document it holds body state for, in one transaction, and records `sync.note_body_legacy_pull` as `done` (`META_NOTE_BODY_LEGACY_PULL`). A one-time heal (`body_heal.rs`, #4315) also owes a pull to any live note left with no body state, no cursor and no debt by older builds.

**Journals** are the same CRDT documents under the journal id, so they need nothing extra.

## Sign-Out Keeps the Store

Signing out does not delete the update log. `AccountService::sign_out` (`crates/memry-desktop/src/account/teardown.rs`) stops the vault's sync, revokes the server session, deletes the keychain secrets and empties the sync config. Vault files, the outbox and the CRDT log stay, because editing never depends on a session.

Keeping the log keeps the merge history. Markdown has no causal information in it: with no local history, a note edited while signed out could not merge with the server's version on sign-in. It could only be taken whole, or re-seeded from markdown as an independent insertion, which duplicates the body. A note owed its server body is never seeded from the file (see [Seeding, compaction and quit](#seeding-compaction-and-quit)).

## BlockNote Compatibility

The editor is BlockNote, which uses Yjs natively. A window's BlockNote editor binds to its own copy of the document, which the renderer's provider (`apps/desktop-tauri/src/renderer/src/sync/yjs-ipc-provider.ts`) keeps in step with the core over the editor commands.

Markdown cannot represent arbitrary nested BlockNote paragraphs. Note markdown export and the write-back preserve those unsupported child blocks with hidden nesting markers, then restore them when the note is parsed again.

### The schema is a cross-process contract

The custom node types memrynote adds to BlockNote (wiki links, hash tags, link and date mentions, and the custom blocks) live in the `@memry/editor-schema` workspace package (`packages/editor-schema`). The Rust converter holds the same schema as a static table (`crates/memry-core/src/markdown/pm/specs.rs`), held equal to the TypeScript schema by the `pm-schema` vectors. This is a data contract, not tidiness: converting a document through y-prosemirror, or its Rust port `markdown::yxml`, deletes any element whose node name the schema does not know. A spec registered on only one side is data loss.

The same rule punishes a wrong _shape_, not just a wrong node name, and nothing reports it. A note's fragment is `prosemirror > blockGroup > blockContainer > block > text`, with exactly one `blockGroup` at the top, because that is the node BlockNote builds the fragment's root from. A writer that appends a `blockContainer` beside that group produces a document the schema cannot construct, and y-prosemirror removes a node it cannot construct. Every check a naive writer can run still passes: the update applies, the document encodes, extracting the text may even return the new words. The block is gone the next time the note is opened. Any client writing into a body has to find the existing `blockGroup` and append inside it, and refuse a top-level layout it does not recognise rather than guess.

### Two conformance classes make that a red build

Two vector classes under `packages/contracts/test-vectors/` hold every port to the same document.

`note-blocks.json` is the **read** direction: document bytes in, the block list a client renders out. Its corpus is authored through BlockNote's own `blocksToYXmlFragment`, so the bytes are the bytes a real note carries rather than a hand-built approximation. Coverage is asserted against `packages/editor-schema/src/registry-manifest.json`, so a node type added to the schema with no case is a failing test.

`block-edit.json` is the **write** direction: a base document, one operation, and the document the operation must leave behind, both authored through BlockNote. The assertion is "the writer produces the document BlockNote would have produced", which is the only form of the rule above that a test can check.

Neither class compares Yjs update bytes, on purpose. An update encodes `clientID` and per-client clocks, and struct ordering, origin ids and run-length packing are free choices an implementation may make differently while still converging. So the classes compare the resulting **document**, through a canonical textual rendering of the fragment (node names, nesting, attributes sorted, text) that every port emits identically.

### Blocks with a markdown form of their own

- **Diagram.** The editor registers the third-party diagram block; the converter builds the node from the shared schema. Its markdown form is a plain ` ```mermaid ` fence, so a build without the block reads a diagram back as a code block tagged `mermaid` and writes the same bytes out again, and a fence written by Obsidian or GitHub opens as a diagram.
- **View block** (a live list of notes in a note). A `codeBlock` whose `language` is `memry-view`, holding its definition as JSON (`@memry/shared/view-block`). It adds no node, so there is nothing for y-prosemirror to delete on a client that predates it, and the round trip is the code block's.
- **Portal block** (a live window onto another note, one block of it, or a search's results). The same shape: a `codeBlock` whose `language` is `memry-portal`, holding JSON (`@memry/shared/portal-block`). An anchor is plain text at the end of the source block, ` ^chl-7f2a`, written by an ordinary edit when the block is first portaled. `resolvePortal` (`@memry/shared/portal-resolve`) and the Rust core (`crates/memry-core/src/portal/`) resolve with the same `portal-resolve.json` vectors. Chapter 12 §12.6.3 is the normative text.
- **Whiteboard.** A pointer, not a drawing: its one prop is `canvasId`, the drawing stays in the canvas's own `.excalidraw` file, and the note holds one `![whiteboard](memry://canvas/<id>)` line.

### Parsing markdown into a document

The Rust converter is the parser. The core seeds a note's document from its vault file (`seed_body_if_empty`), and the renderer does not parse markdown when a Yjs fragment is present. So the `<!-- file:… -->`, `![embed](…)`, `![bookmark](…)` and `![whiteboard](memry://canvas/…)` marker lines are recognised in the converter's block layers. Markers inside a code fence are the author's text and stay text.

A YouTube embed is claimed from any whole `![alt](url)` line whose URL is a YouTube video, not only Memry's own `![embed](…)`, because Obsidian embeds a video from an image line with any alt text. The alt text is stored in the block's `alt` prop and written back unchanged. Image blocks an older build stored in a shared document are turned into embeds when the note opens (`normalizeYoutubeImages`, called from `apps/desktop-tauri/src/renderer/src/components/note/content-area/hooks/use-editor-sync.ts`). The embed writes the same line the image did.

Some inline nodes have no parse rule that could recognise their markdown form, because that form is ordinary text: a table cell's `[ ]` reaches the document as a plain text run. The renderer promotes these checkboxes back into nodes when the note opens (`use-editor-sync.ts`). Every promoter is idempotent: the promoted node serialises back to the exact token it was built from, so the second open writes no update at all. Hash tags stay text, because they need the note's tag list and colour map, which only the editor has.

The core turns `[[wiki link]]` into a `wikiLink` node when it seeds a note body (`SeedTarget::NoteBody` in `crates/memry-core/src/markdown/convert/seed.rs`). Generic fragments keep the text. A peer can read the link before anyone opens the note in the desktop editor. The renderer still handles typed links and text from older documents.

A link mention's `((mention:…))` and a date pill's `((date:…))` are promoted when the core builds the document from markdown (`normalize_link_mentions` and `normalize_date_mentions` in `crates/memry-core/src/markdown/convert/seed.rs`), on the first seed and on every outside edit, restore and file feed. Promoting in each editor is not merge-safe. Two devices that open the same seeded note before they sync each replace the same text with their own node, and Yjs keeps both: every mention and every date shows up twice (#3871). A token in code, emphasis or a colour stays text, because the node carries no styles and would drop the delimiters on write-back (#4652). The renderer still promotes tokens in a document an older build seeded, with the same functions (`normalizeLinkMentions` and `normalizeDateMentions` in `@memry/editor-schema/inline`).

The core's lighter markdown seed (`crates/memry-core/src/crdt/markdown_seed/`) exists for iOS, which converts no markdown of its own: a journal day or note made from a template, a filed inbox article and a paste. It promotes the same tokens by the same rule (`markdown_seed/mentions.rs`). Where it cannot tell what the converter would build, it keeps the line as literal text. iOS also promotes tokens a body already holds as text after each completed body pull (`promote_mention_tokens` in `crates/memry-core/src/domain/body_write.rs`). So the #3871 race remains for a body an older build seeded and for the tokens the iOS seed keeps as text.

The token carries only the URL, so a mention built from it has a domain and no title or favicon. The editor fills those in from a link preview, asks once per URL (`hydrateLinkMentions` in `use-editor-sync.ts`), and writes them as the node's attributes, off the undo stack, so the write merges with the same write from another device. The token's payload alphabet is closed to `[A-Za-z0-9.%-]`, so nothing in it can be read as markdown: `encodeURIComponent` alone leaves `_ ! ~ * ' ( )` raw, and two mentions on one line whose URLs each hold a `*` would read back as one emphasis run spanning both tokens.

Callouts are parsed back only in the exact shape Memry writes: a marker that is one of the callout types (lowercase), with nothing after the `]`, followed by one `> ` per body line. The claim is proven per note: the body is re-serialized and must reproduce the file byte for byte, or the run is declined. Everything else, such as `> [!danger]`, `> [!NOTE]`, a title after the marker, a blank `>` line, or a list in the body, stays a quote block with its bytes untouched, which keeps an Obsidian-authored vault byte-identical through Memry (`markdown::schema::callout_types`).

## The Rust markdown converter

The desktop backend has no JavaScript, so `crates/memry-core/src/markdown/` is the markdown converter, a Rust port of the TypeScript one (BlockNote on a server-side DOM), behind the cargo feature `markdown`. Desktop turns the feature on (`crates/memry-desktop/Cargo.toml`); the iOS build keeps it off and links none of it.

The port is proven, not trusted. The `markdown-convert` vector class in `packages/contracts/test-vectors/markdown-convert/` is generated by running the TypeScript converter in place (`apps/desktop/scripts/markdown-oracle`), and the Rust tests in `crates/memry-core/tests/markdown_*_vectors.rs` must reproduce every case byte for byte. A change to the converter in either language that moves an output fails one side until the vectors and the other side follow.

What the port covers:

- **Frontmatter** (`markdown::frontmatter`): the byte-exact split of a note into its frontmatter block and body, reading and writing notes, and the YAML bytes of an edited block. The edited path matches gray-matter 4.0.3 over js-yaml 3.15.1 for every value a vault produces: plain, single-quoted, double-quoted and folded scalars at 80 columns, dates written as ISO timestamps, keys in JavaScript object order (integer-like keys first), and shared nodes written as `&ref_0` and `*ref_0`. An unedited block is always re-emitted verbatim, so only an edit can respell it.
- **Large-file class** (`markdown::shared::markdown_class`): a file above 1 MB, or with a blank-line-free run above 128 KB, is not an editable note.
- **ProseMirror model** (`markdown::pm`): `Node`, `Fragment` and `Mark` with the checked constructors of `prosemirror-model`, the node and mark types of the memry schema as a static table (`pm/specs.rs`), and content expressions compiled to the same automaton, so `fillBefore` and `findWrapping` pick the same nodes.
- **Fragment conversion** (`markdown::yxml`): a Yjs fragment read into a ProseMirror document and written back with y-prosemirror 1.3.7 behavior. An element the schema cannot build is dropped with everything under it, and a parent left with invalid content is dropped in turn, exactly as y-prosemirror would delete them. The read only reports the removals and never changes the document, so callers keep reading from a detached copy.
- **BlockNote parse path** (`markdown::bn`): `markdownToHtml` (BlockNote's hand-written markdown parser, one scanner per JavaScript regular expression), an arena DOM filled by html5ever (the TypeScript path uses jsdom, also a WHATWG parser), `nestedListsToBlockNoteStructure` and whitespace normalisation, ProseMirror's `DOMParser` with the memry schema's tag and style rules, and `nodeToBlock`. The proof is `md-to-html.json`, `html-to-blocks.json` and `parse.json`.
- **Memry layers** (`markdown::shared`, `markdown::schema`, `markdown::convert`): the text layers (blank-line gaps, HTML comment tokens, hard breaks, nesting markers, link references, token, destination and cell-code masks), the marker layers (sidecar markers, block and table colors, inline color spans, task and plain checkboxes, Obsidian task fields, link cards), the block layers (callout types, math, toggles, columns, file, YouTube, bookmark and whiteboard markers, structured quotes), CriticMarkup and writing tools markers, and `prepare_fragment_seed`, which composes them over BlockNote's parse exactly as `prepareFragmentSeed` does. Offsets in CriticMarkup marks stay UTF-16 code units, as in the TypeScript. The proof is `memry-parse.json` and the `layer-*.json` files.
- **Block serializer** (`markdown::bn::export`, `markdown::bn::html_to_md`, `markdown::convert::serialize`): `serialize_blocks` is the TypeScript `serializeBlocks`: plain-checkbox and inline color tokens, HTML comment and emphasis tokens, BlockNote's external HTML exporter over the memry server specs, `htmlToMarkdown` over the arena DOM, `normalizeSerializedMarkdown`. A table cell goes through ProseMirror's `serializeFragment`, which keeps a mark open across neighbours. A block the schema lacks, a table without rows and a date mention that `btoa` cannot encode return an error, and the caller keeps the file. The proof is `serialize.json`.
- **Y.Doc half** (`markdown::convert`): `Converter` seeds a document from markdown (`seed_body`, `replace_body`), reads it back as markdown (`doc_to_markdown`, `doc_to_canonical_markdown`, `serialize_note_body`), as blocks, and reports the nodes the schema cannot build. A write-back restores the user's source spelling by a three-way merge against the preserved source record (Myers diff, 2000 edit budget), then the file's own spelling, and falls back to house style when neither is provable. Every entry catches panics and answers `None`, so the caller keeps the file; serialization reads a detached copy of the document, never the live one. The proof is `seed-doc.json`, `roundtrip.json`, `blocks.json`, `serialize-doc.json` and `replace-body.json`.

Beyond the vectors, the converter is checked on inputs nobody wrote:

- `markdown_proptest.rs` generates markdown from the grammar on every test run and asserts that nothing panics, that output stays within eight times its input, and that house style is a fixed point (after one pass, reading it back writes it unchanged).
- `markdown_differential.rs` (ignored, nightly in `.github/workflows/markdown-fuzz.yml`) mutates the vector inputs, runs both converters and compares them as `roundtrip.json` does. A mismatch is minimised and written to `crates/target/markdown-fuzz/`; the fix adds the input to `cases-parse.ts` and regenerates the class.
- `markdown_corpus.rs` (ignored) compares hashes of the converted bodies of whole vaults against the oracle (`corpus.oracle.ts`). Failures print the path hash and the field, never note text.
- `markdown_fail_closed.rs` pins what the write path does with a document the converter cannot represent. `crates/memry-core/fuzz` holds cargo-fuzz targets (`convert_roundtrip`, `frontmatter_split`, `replace_body`; nightly toolchain, run by the same workflow).
- `markdown_perf.rs` (ignored, release build) prints p50 and p95 of `doc_to_markdown` and `prepare_seed`.

## Writing-tools side data

Alternatives, ghosted ranges and the overflow list live in three top-level `Y.Array`s on the note document (`writingAlternatives`, `writingGhosts`, `writingOverflow`), not as editor marks. The converter builds its own ProseMirror schema, and y-prosemirror deletes marks a schema cannot build, so a new mark would be lost the first time the converter or an older build wrote the fragment. Side arrays sync through the normal CRDT pipeline and older builds ignore them.

Ranges are stored as `Y.RelativePosition` pairs against the fragment: the start on the first character, the end on the last character with `assoc: -1`. Deleting the whole range collapses it and the record stops resolving instead of attaching to neighbouring text. Records are normalized on read, and a rewrite overlays known fields onto the stored object, so fields added by a newer build survive.

The arrays are the live copy; the markdown file is the source of truth. The write-back puts each range into the body as a pair of comments around its text, and the rest into the `writing` frontmatter key:

```markdown
---
writing:
  alternatives:
    k3x9q2xm:
      original: ayaz # only while a variant is on show
      versions: [soguk, { text: keskin, ai: true }]
  overflow:
    - label: Spare
      text: Belki de en iyisi hic yazmamakti.
---

Sabah <!--alt:k3x9q2xm-->keskin<!--/alt:k3x9q2xm--> bir ruzgar esiyordu.
Kahve dukkani <!--ghost-->biraz fazla<!--/ghost--> kalabalikti.
```

The text between the markers is always the version on show, so the file reads as plain prose anywhere. Markers never reach the markdown parser: the seed swaps each pair for private-use sentinel characters, which ride the parse into the fragment's text, where the seed half reads them off as anchors and deletes them. The write-back does the reverse on a detached snapshot, so a range lands on whatever markdown character its anchor became. Format and codec: `crates/memry-core/src/markdown/shared/writing_tools/` (a port of `packages/shared/src/writing-tools/markdown.ts`); Yjs side: `crates/memry-core/src/markdown/convert/writing.rs` and `writing_seed.rs`.

- Every markdown-to-fragment door re-seeds the records: first open, an external edit, a version restore, a rename rewrite. Callers that read the whole file pass its `writing` frontmatter; one with only a body (template apply, an agent edit) keeps the versions and overflow the document already has.
- A marker with no partner is dropped and its text kept. A range that cuts into a CriticMarkup range is widened to cover it, so no comment ends up inside `{++…++}`.
- A document with alternatives or ghosts writes house style, as one with CriticMarkup does.
- The file holds overflow items as plain text. An item whose text is unchanged keeps the formatted copy (`html`) the document has for it; one edited in the file comes back as text.

## Files Worth Knowing

```
crates/memry-core/src/
├─ api/editor.rs              # Editor: open, apply a window edit, listeners
├─ api/editor/catch_up.rs     # other writers' rows reach open documents
├─ crdt/editor_resident.rs    # which documents are in memory, and their holders
├─ crdt/body_writes.rs        # update origins
├─ crdt/snapshots.rs          # snapshot gate, push and local prune
├─ sync/outbox.rs             # durable outbox, local-only check
├─ sync/note_body_feed.rs     # bodies from the change feed
├─ sync/body_debt.rs          # documents owed a per-note pull
├─ sync/body_pull.rs          # per-note body pull
└─ markdown/                  # the markdown converter

crates/memry-desktop-kernel/src/
├─ editor/                    # EditorHost: channels, typing barrier, compaction, versions
├─ vault/consumer/            # outside edits into documents
├─ vault/writeback/           # documents out to files
└─ locks/                     # read-only locks on disk

apps/desktop-tauri/src/renderer/src/sync/
├─ yjs-ipc-provider.ts        # window-side document provider
└─ use-yjs-collaboration.ts   # editor hook
```
