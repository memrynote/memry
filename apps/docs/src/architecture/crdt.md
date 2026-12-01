# CRDT & Notes Sync

Notes and journal entries use Yjs CRDTs so concurrent edits across devices merge cleanly.

## Source of Truth

The Y.Doc is canonical. Markdown is a derived, lossy export — useful for `.md` interop but not authoritative.

Which makes the corollary a rule rather than a preference: **the editor writes to the
Y.Doc whenever a vault is open — signed in or not, online or not, with an account or
with none.** An edit that does not enter the Y.Doc does not exist. It can be written to
the markdown file and to the database and still be gone, because the next thing to
rebuild the Y.Doc — a sign-in pulling this note's snapshot from the server — writes that
doc back over the file. Nothing fails to merge in that sequence; there is simply nothing
to merge.

That is not hypothetical. Until this rule was made explicit, the note editor was gated on
`isCollaborationActive(syncStatus)` — a predicate about whether a _remote sync session_
exists. With no session the editor was never bound to a Y.Doc at all, so a signed-out
edit reached markdown alone and was destroyed by the next sign-in, from the file on disk.

The two questions are now two predicates, in
`renderer/src/sync/collaboration-status.ts`:

| Predicate                       | Question                        | Read by                                      |
| ------------------------------- | ------------------------------- | -------------------------------------------- |
| `isLocalCrdtDocLive(noteId)`    | Should the local Y.Doc be live? | `ContentArea` (the editor gate)              |
| `isCollaborationActive(status)` | Is a remote session available?  | the canvas note-card lock, on its _negation_ |

Session state may decide whether anything is **synced**. It may never decide whether the
editor writes to the canonical store.

One consequence is worth stating plainly: because
[`useCreateBlockNote`](https://www.blocknotejs.org) builds its collaboration extension
exactly once per editor instance, the fragment has to be present when the editor is
created or it can never attach. So the note view waits on the binding rather than opening
a non-collaborative editor and upgrading it later — and `crdt:open-doc` waits for a store
init already in flight (`CrdtProvider.awaitPendingInit()`) instead of rejecting, since
vault open starts that init without awaiting it and a rejection would be permanent for
that editor. It waits for an init; it never starts one, because during a vault switch the
uuid it would resolve is still the outgoing vault's.

## Where Y.Docs Live

The **main process** owns Y.Doc instances, persists them to disk via y-leveldb, and exposes them to the renderer through an IPC provider.

This describes the Electron app, as does most of this page. The Tauri app keeps its documents in the Rust core instead; see [The Tauri editor](#the-tauri-editor).

```
renderer  ──Yjs IPC provider──▶  main (Y.Doc)  ──y-leveldb──▶  disk
                                       │
                                       └──network sync──▶  /sync/crdt/updates
```

## One Store Per Vault

The store lives in `userData`, not inside the vault folder, and is scoped to the
vault that owns the notes in it:

```
<userData>/crdt-stores/<vault uuid>/
```

The uuid is the vault's own identity — the `vault_metadata` singleton in its
`data.db`, the same value `X-Memry-Vault-Id` carries to the sync server. It is
stable across restarts, travels with the vault folder, and a linked device
adopts the initiator's value so both ends of a shared vault agree on it. The
directory name is the canonical uuid; anything that is not one is hashed rather
than placed in a path.

Scoping is not cosmetic. Store entries are keyed by **note id alone**, and note
ids are not unique across vaults: journal notes use deterministic date-based ids
(`j2026-08-13`), so two vaults' journals for the same day were genuinely one key
in the one store every install used to share.

Because the identity lives in the vault's database, the store can only be opened
once a vault is open. `CrdtProvider.initPersistence()` called before that
**defers** — it opens nothing and, importantly, does not mark itself settled, so
the vault-open path's call runs it for real. Vault open is what brings the store
up; a vault switch destroys the provider and the next vault's open brings up its
own.

### Inheriting the pre-scoping store

Installs upgrading from a build that used the single `<userData>/crdt-store`
directory hand it to the **first vault that opens after the upgrade, and to no
other**. The claim is recorded in `memry-config.json`
(`crdtStore.legacyStoreClaimedBy`) and the directory is then moved into that
vault's path. Every other vault starts from an empty store and re-seeds from its
own markdown, which is the ordinary path for a note with no stored history.

The legacy store is deliberately **not** a read fallback for every vault: its
contents belong to whichever vault last wrote a given note id, so sharing it out
would recreate exactly the cross-vault bleed scoping exists to remove. For the
overwhelming majority — single-vault installs — the one claimant is their vault,
and nothing about the upgrade is visible.

#### Documents two vaults could both have written

One claimant is not enough on its own. On an install that has opened more than
one vault, the claimant also inherits entries for ids it does not own. Random
note ids are inert — nothing ever asks for them. Deterministic ids are not: the
legacy store's `j2026-08-13` is _every_ vault's journal for that day merged into
one document, and a document that already has content is never seeded from
markdown, so the claimant would open its journal and silently get another
vault's text.

So on a multi-vault install the claim also records that those documents still
have to be set aside (`crdtStore.legacyStorePartitionPendingFor`), and the pass
runs before the provider opens the store. Each ambiguous document is copied to a
reserved `__memry_unattributable__/` name — which no note id can collide with —
and then cleared from its own, so the journal re-seeds from that vault's own
markdown while the ambiguous history stays on disk rather than being deleted.

Only an install that has known more than one vault pays for this. A single-vault
install has nothing ambiguous to set aside and inherits its journal history
whole.

#### Crash safety

The claim, and the partition it owes, are one file write made **before** the
move:

- crash after the claim, before the move → the directory is still there and
  still claimed, so the same vault finishes the move on its next launch and no
  other vault may take it;
- crash after the move, before or during the partition → the pending record
  still names that vault, and it — not the legacy directory, which by then is
  gone — is what drives the pass, so the next launch partitions the store the
  vault now owns;
- crash after both → the record is gone and the claim is settled, so there is
  nothing to apply twice.

Setting a document aside is idempotent (re-archiving replays the identical Yjs
update, which is a no-op, and clearing an already-cleared document does
nothing), so an interrupted pass is simply repeated. The record is cleared only
after a complete pass.

The move is a plain directory rename (falling back to copy+delete on a locked
Windows directory). Nothing about it bypasses the checks below: the inherited
store still goes through the full preflight, quarantine and probe — the
partition pass opens it through `openCrdtPersistence` for exactly that reason,
at the cost of one extra preflight child on the single launch that migrates.

### When the vault's uuid changes

A vault's uuid is stable for as long as it stays open, with one exception:
**device linking**. A device joining an existing vault adopts the account's uuid
(`adoptVaultLocally`), rewriting the `vault_metadata` singleton in place — and
the store directory is named after the value that function replaces.

Nothing breaks in the session where it happens; the directory is already open
and stays open. The next open is the problem: it resolves the adopted uuid,
finds no directory, and every note re-seeds from markdown as an independent
insertion instead of merging with the history the device already had.

So the adoption records where the store is (`crdtStore.pendingRenames`, adopted
uuid → the name the directory still has), and `prepareVaultCrdtStore()` moves it
before the store is opened. Doing it there rather than inside the linking flow
is deliberate: at that point the previous provider has always been destroyed
(`closeVault` awaits `destroy()`, which closes LevelDB, before
`resetCrdtProvider()`), so the directory is never moved out from under an open
LevelDB lock. The exception is a store that stalled during the close:
`destroy()` stops waiting for it (see [Markdown Write-Back](#markdown-write-back)),
and its lock stays held until the stalled call returns. Reopening the same vault
meanwhile cannot open the store, so that session runs in memory, and logs the note
the close stalled on (`stalledFlushNoteId`).

The record is written **before** the uuid it describes, for the same reason the
legacy claim is written before its move:

- crash after the record, before the rewrite → the vault still has its old uuid,
  so nothing fires and the store opens where it always was. The entry names a
  uuid no vault holds and is inert; retrying the link records it again,
  identically;
- crash after the rewrite, before or during the move → the record still names
  the old directory, so the next open finishes the move;
- crash after both → the record is cleared and there is nothing to redo.

Two edges are handled by leaving things alone rather than guessing. If the
adopted uuid **already** has a store — two local vaults claiming one uuid, or a
copy+delete whose delete failed — neither directory is touched and the record
stays pending, because the destination is somebody's history too. And a uuid
that changes twice before the store is next opened collapses onto the directory
that was actually written, rather than pointing at a middle name no directory
ever had.

If the move itself fails (every rename retry and the copy fallback), the store
opens **in place**, under the pre-adoption name, for that session, and the
record stays pending so the next open retries the move. Opening the adopted path
instead would let LevelDB create an empty store there, and from then on the
"adopted uuid already has a store" edge would keep the history stranded. The
legacy inherit is skipped in that session for the same reason: it would fill the
adopted path the retried rename needs.

The rename settles **before** the legacy inherit above. Both want to move a
directory into this vault's name and only one can: the pre-adoption store is
history this vault provably wrote, while the legacy store is history it can only
claim.

A device that linked under a build without this has an orphaned directory under
`<userData>/crdt-stores/<old uuid>`. Nothing recovers it automatically — the old
uuid was never recorded, and guessing from the directory listing is how the
wrong vault's history gets attached. No note content is at risk (markdown is the
source of truth); what is lost is the merge history, so those notes behave like
notes the account has never seen.

## Persistence Resilience

Opening the store is a self-contained step that lives in `crdt-persistence.ts`,
separate from the provider that owns the Y.Docs: it runs the checks below and
hands back either a usable store or nothing, which is what puts the provider
into in-memory mode.

The classic-level native binding is first exercised in a **disposable
utilityProcess** (`crdt-preflight-child.ts`) against the **real store
directory**: a binding that hard-aborts (unsupported CPU instructions, AV
interference) — or a store whose on-disk state (torn LDB/MANIFEST from a past
crash or full disk) aborts the binding — kills that child, not the app, and
the main process then never loads the binding at all.

The child reports how far it got by writing **stage markers** to stderr
(`crdt-preflight-protocol.ts`), because the exit code alone cannot tell a bad
store from a machine that cannot start a child at all:

- `bootstrap` — the child never reached JS. Observed on Windows, where the
  utility process dies in Chromium/crashpad init with exit `0xFFFF7003`.
- `binding` — the child ran but the native binding failed to load. The store
  was never opened.
- `store` — the binding loaded and the probe died using it. The child also
  announces each store operation _before_ running it (`open`, `write`, `read`,
  `clear`, `close`), so a native abort — which unwinds nothing — still names
  the operation that was in flight.
- `binding-in-use` — a `store` failure that reproduced against an empty
  directory. Not a marker the child can write; the provider assigns it (below).

The markers name the failing operation, not its cause. y-leveldb opens its
database lazily and runs every call inside a transaction wrapper that catches,
warns and resolves `null` — so a store that could not be opened at all used to
walk past the `write` and `read` markers and die on a null dereference, with the
LevelDB error never printed anywhere. The child therefore hands y-leveldb its
own level adapter, opens it **explicitly** right after the `open` marker, and
prints the whole cause chain root cause first (`IO error: lock <dir>/LOCK:
already held by process`, `Corruption: …`) — which is what tells a store held
open by a previous process apart from a store that is genuinely damaged. The
parent attaches that line to the failure `reason`, bounded and with absolute
paths stripped, so it reaches the `CRDT_PERSISTENCE_UNAVAILABLE` telemetry event
too.

A `bootstrap` **or** `store` failure is retried once as a plain node child
(`ELECTRON_RUN_AS_NODE`), which starts no Chromium and no crash handler. A
verdict reported with `transport: node` therefore means the Chromium-free
fallback failed too — the binding is broken on that machine rather than the
utility process being unable to start.

Only a `store` verdict implicates the store, and it has to prove it. Before
anything is moved, the same probe is run against an **empty control directory**
(`<store>.probe`, cleared before and after use) that the user's data cannot be
responsible for:

- **Control passes** — the data was at fault. The store is **quarantined**
  (renamed to `<vault uuid>.broken-<timestamp>`, next to the store it came
  from) and the app continues on a fresh store, reseeded from vault markdown.
  Moving falls back to retries and then copy+delete if the directory is locked.
- **Control fails** — the binding is at fault and the data is innocent. The
  store is **not touched at all**, and the failure is restaged as
  `binding-in-use` so telemetry stops reporting a data problem that does not
  exist.

If the control directory cannot be cleared, no control is run and the store is
left alone: no evidence means no reason to move a user's CRDT history.

Only after the child survives is the y-leveldb store probed
in-process (a write/read/clear round-trip with a timeout) before it is
trusted. A broken `classic-level` native binding doesn't
fail cleanly — it throws outside the promise chain or hangs its callbacks — so
the probe captures both. If the probe fails, the provider degrades to
**in-memory mode**: notes still load from vault markdown and write back to
disk, and the editor keeps working; only CRDT history persistence across
restarts is lost for that session. A probe that only timed out keeps waiting,
and the session switches to the store if it answers
([A store that answers late](#a-store-that-answers-late)). A mid-session load failure for a single doc
falls back to seeding from the vault file instead of blocking the note from
opening.

### What else the store holds

Besides each note's update log and state vector, the store holds one **snapshot
watermark** per note — `{ appliedSequence, snapshotRevision }`, written as a
y-leveldb document meta key. It is what lets the vault-wide sweep skip a
snapshot baseline the document already contains, across app restarts and a fresh
sign-in (see
[the sweep's conditional baseline](/architecture/sync-protocol#the-vault-sweep-s-conditional-baseline)).

It lives here rather than in the index DB or in settings because a watermark
that outlives the document it describes makes the sweep skip that baseline
forever, leaving a permanently stale body. Inside the store, the two share one
lifetime by construction:

- a meta key is inside the key range `clearDocument` clears, so purging a note
  or setting a legacy document aside drops its watermark in the same operation;
- quarantine, a rebuild and a re-path all move or destroy the whole directory,
  so watermarks travel with the documents or vanish with them;
- in-memory mode has no store handle at all, so no watermark is read from disk or
  written to it. The sweep still keeps each watermark in memory for the session.
  Closing a note destroys its document in this mode, so the next open starts
  empty, and an empty document drops its watermark and downloads the baseline
  (#2511).

In-memory mode also never rebuilds a closed note's document from markdown just to
push it (#2536). A markdown seed shares no Yjs items with the server body, so
pushing one adds a second copy of the body, and whichever copy Yjs orders first
hides the other on every device. So the launch seed pass (`seedExistingDocs`)
skips every note, the snapshot scheduler reopens a closed note without a seed,
and the full-state outbox flush reads its state without one. A create push and
the oversized-update fallback of a closed note merge the server's body first and
seed from the vault file only when the server has none, because for a note the
server has never seen, the vault file is the only copy of the body (#2594). A
vault file that differs from the merged body is kept as a version by the
write-back that replaces it. A merge that fails falls back to the seed, and the
note's unmerged flag routes that push to the non-pruning update endpoint.

An editor open of an empty document seeds from the vault file only for a
local-only note or a note the server provably holds nothing for (#5290). An
editor open of a note created on this device that never synced also seeds when
its merge does not complete, so the note opens editable offline (#5371). A
seeded push of the same note keeps waiting, so the push stays owed. The open
needs durable proof that the server holds nothing:

- The app's create command made the note here: it has a `notes_created_here`
  row. A file the vault ingest or the file watcher indexed has none, because a
  folder shared through iCloud, Dropbox or git can bring a note another device
  already synced. Notes created before this table existed have no row either.
- `note_metadata.synced_at` is null, and its `note` create is still queued.
- It has no `note_body_sync` row. Every body route records `sent` before its
  request leaves: the outbox, and the single and batch snapshot pushes (the
  scheduler, close, compaction). A stored push whose reply was lost still
  counts.
- The coordinator has no sign of a server body: no unmerged flag, no owed or
  deferred pull, no counted failure, and no update applied this session.

No snapshot push starts while the device is offline, as while sync is paused:
the request could only fail after recording `sent`, and the note would reopen
read-only offline. The edits wait in the outbox, and its flush once online
requests the snapshot again. A scheduled snapshot batch that comes due while
held stays with the scheduler and goes out on the reconnect or the resume.

This hold covers an offline **device**, not an unreachable **server**, and that
gap is a known, accepted risk (#5247, C58.1). Offline means the OS reports no
network (`apps/desktop/src/main/sync/network.ts:16`). Only that, or the sync
pause, holds a body push: the outbox pauses when the OS goes offline
(`apps/desktop/src/main/sync/runtime.ts:759`), and the snapshot paths hold
(`apps/desktop/src/main/sync/crdt-provider.ts:510`). When the OS reports online
but the sync server does not answer, a body push (outbox flush or snapshot)
still starts. Every body route records `sent` before its request: the outbox
flush (`apps/desktop/src/main/sync/note-body-outbox.ts:302`,
`apps/desktop/src/main/sync/note-body-outbox.ts:309`), the single snapshot push
(`apps/desktop/src/main/sync/crdt-snapshot-push.ts:104`,
`apps/desktop/src/main/sync/runtime.ts:652`) and the batch snapshot push
(`apps/desktop/src/main/sync/crdt-snapshot-batch.ts:159`,
`apps/desktop/src/main/sync/runtime.ts:692`). Then the request fails. The
`note_body_sync` row ends never-synced status
(`apps/desktop/src/main/sync/note-sync-state.ts:261`), so a note created on this
device reopens read-only while the device stays offline
(`apps/desktop/src/main/sync/crdt-provider.ts:467`), like a note that did sync.
No data is lost: the vault file and the outbox keep the edits. The state ends
with the next body push, outbox flush or snapshot, that reaches the server.
From then on the server holds the body, and the note is an ordinary synced note
that opens editable once its merge completes. The rule that a request that may
have reached the server counts as `sent` stays. A fix would hold every body
route (the outbox flush and both snapshot pushes) after a transport error until
the next request succeeds. That needs a new shared "last request failed" signal
for a cosmetic offline state, so the code is left as is.

The bypass has one residual risk: device A creates a note offline, so it holds
the marker; a shared folder carries the file to device B, and B syncs it before
A does. When A then opens the note offline, it seeds beside B's server body,
and the two copies merge into a duplicate once A is back online (#2536).

Journals never qualify. Otherwise, while its merge has not completed or the
note still has an unmerged remote body, the document stays empty and waits (`awaitingMerge`).
An update Yjs parks as pending structs does not end the wait; the document has
to hold a body, or nothing may be pending. The `crdt:open-doc` result carries
`awaitingRemote: 'merging'` and the renderer keeps its loading state until
main broadcasts `crdt:doc-loaded`. A seeded push of a waiting note pushes
nothing. The waiting document is never seeded from the file
(D-UNMERGED-OPEN-EXIT-2). A note whose body pull fails three times with an
answer from the server (an unresolvable signer, pending structs, a server
error; never offline, 429 or 401) counts as stuck, about three minutes with the
pull backoff; the count is kept in memory too, so it progresses when the debt
table is unavailable. Main then broadcasts `crdt:doc-wait` with `stuck`. When
the session ended (`hasSessionEnded`: the refresh token was rejected for good
or is gone), the open result carries `awaitingRemote: 'signed-out'`, and
when the last vault key read found no key (a locked keychain), `'vault-locked'`
(#5342). A refresh that merely failed (offline, a 5xx) is neither. The pull
stays owed. While a note is stuck, signed out or vault-locked, or the device is
offline, the editor shows the vault file read-only with a notice, with no
binding and no saves. A reason that changes after the open reaches the editor
as `crdt:doc-wait`: the coordinator sends it once a note is stuck, and the
runtime for every waiting editor once the session ends, or with `merging` once
any sync cycle reads the vault key again. Once the renderer is signed in again,
a signed-out editor returns to its loading state, and the next sync drains the
owed pull. The pull that later merges the body, or a pull that proves the
server holds nothing, ends the wait, and the editor binds. A reconnect retries
the merge of every waiting editor document (`resumeWaitingEditorDocs`), which
is how any other note the server never saw seeds after an offline open.

A launch restores its tabs while the sync runtime still starts, so an editor
open can arrive before the runtime wires its merge (`setRemoteMerge`). In
in-memory mode that open waits as well, with `merging` (#2536). Nothing is known
yet of the server body, and a seed from the vault file at that point lands
beside the server body that the first pull merges later. The editor then
deletes one of the two roots, and which one survives depends on Yjs client-id
order: typing was lost, or the next launch with a store wrote an empty file and
orphaned the note's comments. The runtime ends the wait when its start ends.
A start that wires the merge merges every waiting document before its first
full sync (`resumeWaitingEditorDocs`), and the rules above decide the seed. A
start that settles that this install does not sync seeds them from the file
(`settleUnwiredEditorDocs`). That covers no session, an unconfirmed recovery
phrase, no paid plan, a vault held for another account, and the sandbox vault.
A start that fails, for example on a vault key it cannot read or an account it
cannot reach, leaves them waiting with `stuck`. The editor then shows the file
read-only until a later start wires the merge. Each start first clears the
previous start's verdict (`resetSyncDecision`) and failure
(`clearSyncStartFailure`). A stale verdict never seeds, and an editor that
opens during a retry start waits for it instead of reporting the earlier
failure.
With no store, only `crdt:open-doc` seeds an editor's document. The handshake
opens it without a seed, and a main-process open of a closed note (a seeded
push, a search portal) goes through `openWithBody`, which merges first. With a
store none of this applies: the store holds the body.

The CRDT pull (`applyCrdtIncrementals` and `applyCrdtBatch`) seeds a note from its
vault file only when the server answered with no snapshot and no updates for
it, the pass merged cleanly, and the document is still open and empty. When
the doc cache closes a document mid-pass, the provider refuses the updates the
pass fetched, and the document still reads empty. A seed at that point would
land beside the server body and duplicate it (#5286). The pull owes the note
instead, and the retry merges the server body.

Builds before that fix pushed such seeds, and the duplicates they made stay in
the synced body. Desktop repairs them (`crdt-seed-duplicates.ts`, #5289). Once
per launch, ten minutes after a full sync that delivered its pull and left no
note body owed (nothing queued or backed off to pull, no legacy sweep pending,
online), it reads every document in the store without compacting it. A failed
sync, or one that still owes bodies, schedules nothing. When the timer fires,
the store must still be the one that sync settled and no body may be owed;
otherwise nothing is read, and the next settled sync schedules again. A document counts as
forked when its fragment holds two live top-level items that both have no left
and no right origin, which means two devices each wrote the first content into
an empty body. It counts as duplicated when one of those items' text equals or
contains the other's. A paragraph repeated inside one body never counts. Two
devices that imported the same file into a note, or created the same day's
journal from one template, before either synced also count as duplicated.

The repair changes only an exact duplicate: the fragment holds exactly two live
items, both such roots, and their block trees are equal in node names,
attributes other than the block `id`, and text with its marks. A copy that
differs by one block, carries extra text, or was edited afterwards is kept, and
so is every duplicated body that is not exact, and every document that holds
an update still waiting for one it depends on, since that update may edit the
second copy. The repair opens the document,
checks it again, and deletes the second root in fragment order as a local
transaction (origin `seed-duplicate-repair`). It is stored and pushed like any
edit, and it schedules no file write-back. The editor and the markdown
serializer show only the first root, so the note's text does not change. Yjs
orders concurrent roots the same way on every device, so two devices repairing
at once delete the same item and converge on one copy. A per-note marker in the
store meta (`seedDuplicateRepairedAt`), written only after the delete is in the
store, keeps the repair to once per note: a
copy that comes back later stays. A purge drops the marker with the note. The
repaired and kept note ids go to the local log at info level, and a warn line
with the counts only reaches the incident report and shipped logs.

The repair has one residual risk: an edit another device (iOS, which runs no
repair) makes inside the second copy at the same time as the repair is deleted
with that copy.

A main-process body edit (the agent note tool, `notes.update`, inbox filing, a
version restore, appended blocks, a template, a rename's link and embed
rewrites) reaches the note's document through `feedExternalEditToCrdt`. In
in-memory mode a closed note's document opens empty, so it does not take the
edit: a body fed into it would share no Yjs items with the server body. An open
document opened without a seed waits for its merge the same way, until a remote
update, a seed, or the editor open's merge step reaches it. An open document
that has merged takes the edit live, even when its body is empty. A note whose
document cannot take the edit is marked in the `crdt_owed_file_bodies` table
and given a full-state outbox row (#2646). The marker means the vault file is
ahead of the document. A main-process edit never writes it with a store, and
never for a large-file-class body.

The body replace behind those feeds (`replaceDocBody`) builds the new body in a
separate document and keeps the blocks it leaves unchanged at the start and the
end, with their Yjs items (`fragment-reconcile.ts`). A peer edit inside those
blocks that arrives after the feed still lands. Only the changed stretch is
replaced, so when the file and a peer both changed the same block, one side is
lost (#5319). The first open of a loaded, non-empty document in a session also
ingests a vault file edited outside Memry before the open resolves, through the
write-back's outside-edit path, so a pull waiting on the same open merges into
the fed body instead of overwriting the file.

With a store, a pull writes it for a document the store never held: an emptied
or new store, as after a store epoch reset (#3277). The pull checks the empty
document before it merges. When the note was edited since its last sync
(`modifiedAt` after `syncedAt`, or never synced), the vault file may hold text
that never reached the document or the server, and the write-back the merge
schedules would replace it with the older server body. The note owes its file
instead, and after a complete merge the pull takes it
(`takeFileAfterMerge`), keeping the server body as a version. A synced note is
left to the merge, because its file may be the item record's copy of a body the
server has since moved past.

A row that a pull writes is synced by definition, so the note and journal
record applies stamp `syncedAt` no earlier than the `modifiedAt` they write
(`pulledRowSyncedAt`). The parse that builds a journal day's file stamps
`modifiedAt` a few milliseconds after the apply time, and a sender whose clock
runs ahead sends a later one. Read as edited, a fresh device's day owed its
file, which an update record leaves empty, and the take replaced the server
body with nothing and synced the deletes to every device.

The file is taken only after a complete server merge into the live document,
and every other pass leaves the file alone while the marker stands. The
full-state flush and an editor open merge the server body first and then
apply the file over it (`CrdtProvider.takeFileAfterMerge`). Only the provider's
live document of the note takes the file, because only its updates reach the
outbox. A take into a document that was closed during the merge does nothing,
not even a seed, so the marker stays. The flush then fails and keeps its row.
So the flush holds the document from before the merge to after the read
(`CrdtProvider.holdDoc`). Neither another pass's `closeIfInactive` nor the LRU
closes a held document, and the last release closes it. The feed queues the
row only after it closes the document it opened, so a flush that starts at once
opens its own document. An editor open whose merge fails or outlasts its timeout keeps what the
document holds, or seeds it when it is empty, and leaves the take to the flush.
The write-back of a marked note or journal writes nothing, even while a merge
holds the document, and owes the note a full-state row again so the marker
has a flush to resolve it. It does not owe the row when the take would refuse
the document (see below) or when the note has no index row yet, because each
flush would then queue the next one. A later edit queues the row again, and
so does the next pull once the note has its index row and a document the take
accepts.

A complete merge walks the whole server state. In in-memory mode a document
reopened empty holds none of what an earlier pull's watermark counts, so the
single-note pull drops that watermark and downloads from the snapshot, as the
batch pull does. Without that, the merge before the take would miss peer
updates below the watermark, and the take would delete them with no version.

There is no base to merge from, so the file wins whole, tags included, and the
loser is kept as a version:

- The merged server body is saved as a version with the file's frontmatter
  whenever it differs from the file. With no base, that is every take of an
  edited note, not only one that lost a peer edit. The take is logged at info.
- The version is written before the replace. When it cannot be written, the
  document and the marker stay, an error is logged, and the next flush tries
  again.
- When the merged server body holds a node type this build cannot serialize,
  or its conversion returns nothing, the take refuses it. The document and the
  marker stay, and a warning names the reason. The write-back fails closed on
  the same document and keeps the file, so the file keeps the edit and the
  server keeps the unknown block. The take runs again once a pull brings a body
  this build can serialize, or on a build that knows the type.
- When the document refuses the file (large-file class, unparseable), the server
  body stays, so the note converges on it. The write-back that then replaces the
  file keeps the file as a version, as it does for any bytes it did not write.
- When the note has an index row but its file no longer exists, there is no
  file body to owe. The marker is cleared and a warning is logged.

A feed or a seed the document takes clears the marker, as do a take, a file
the document refuses, a missing file, and a purge.

Losing a watermark costs one extra request. Keeping a stale one costs a note
body, so every unknown — no record, an unreadable record, a store written by a
build that predates the key — resolves to "download the baseline".

### Telling the user

In-memory mode is silent by design for one launch — a store that quarantined
itself is usually healthy on the next one. It is not silent forever. Each
launch records its outcome once (the first store it opens; a vault switch does
not count again) as a consecutive-degraded-launch streak in
`memry-config.json` under `crdtStore.inMemorySessions`, reset to `0` the moment
a store opens. After **three consecutive launches with no durable store**, the
app shows one calm notice: notes are safe — vault markdown is the source of
truth and still loads and saves — but this device's edit history and merge
state are running in memory and start fresh each launch.

The renderer **pulls** this over `crdt:get-health`
(`window.api.syncCrdt.getHealth()`) rather than being pushed it: the store's
verdict lands while the window is still loading, so a broadcast would routinely
arrive before anything was listening. The streak is persisted, so the answer is
correct whenever it is asked.

The same streak is what stops the preflight itself from running forever. The
preflight's whole job is to contain a binding that takes the process down with
no catchable error, and containing it costs a crashed child — on the Windows
machines where the binding access-violates, two per launch (the store and the
empty control directory), with an identical verdict every time. So
`openCrdtPersistence` reads the streak _before_ spawning anything: at three or
more consecutive in-memory launches it skips straight to in-memory mode without
running the preflight, and reports that as
`CRDT_PERSISTENCE_UNAVAILABLE:guard` so the fleet count of degraded installs
stays honest.

Giving up is scoped to one build. The streak is stamped with the app version
that recorded it (`crdtStore.inMemoryAppVersion`), and a streak is only honoured
while that version is still running — so shipping a new binary re-arms the
preflight automatically, the same way `gpu-crash-guard.json` re-enables hardware
acceleration on a new version. A streak written by a build that predates the
field has no owning version and is re-armed once.

Giving up is also bounded in time. A launch that runs the preflight and still
ends in memory stamps `crdtStore.inMemoryPreflightFailedAt`; the gate honours a
streak only while that stamp is under 24 hours old, so an install is never kept
out of its store by the gate for more than a day, even when no new build ships.
A missing stamp (a give-up recorded before the field existed) or one in the
future (a clock that moved backwards) re-arms the preflight. A healthy launch
drops the stamp with the streak.

For the Windows access violation (issues #1583, #2217, #2519), the
`CRDT_PERSISTENCE_UNAVAILABLE` message carries what separates the remaining
hypotheses: the store operation in flight (`op=`), process arch, a CPU vendor
bucket (`cpu=intel|amd|arm|other`, which exposes an x64 build under emulation on
Windows-on-ARM), the Electron version and module ABI, the classic-level version
and the exact `.node` file it resolved (`binary=build/Release/...` for a
from-source build, `prebuilds/...` for an upstream prebuild; the child names it
before loading it), whether the store path is plain ASCII, and on a
`binding-in-use` verdict the file names LevelDB left in the empty control
directory, which shows how far its open got. The local log line also carries
the tail of LevelDB's own `LOG` from that directory, paths stripped.

There is deliberately no bounded retry of a failed preflight within a session.
The failure it guards against is a native abort in the binding, which in the
field is deterministic per machine rather than transient, and every retry costs
a multi-second child process on the launch path. The one transient-shaped cause
— a utility process that cannot boot — already gets its retry on the
Chromium-free transport inside a single open.

### A store that answers late

A probe that times out is different. The preflight passed, so the binding
loads and the store opens; the disk was only slow. A Windows user's probe timed
out twice at 15 seconds on launches where the vault watcher alone took 22
seconds, and each of those sessions then ran in memory to its end.

So a probe that times out keeps running in the background
(`LateCrdtStore` in `crdt-persistence.ts`), on the same LevelDB handle, while
the session starts in memory. No second handle opens on the directory while the
first one holds its lock. When the round trip fails in-band after the timeout,
for example on a lock another handle holds, the handle is closed and a new one
retries after 15 seconds, then 1 minute, then 4 minutes. A round trip that
never settles ends the wait ten minutes after the open, and a vault close, a
vault switch, a sign-out and a quit cancel it and close its handle before the
provider is gone. A give-up logs `CRDT store did not answer; the session stays
in memory`. A failed preflight, and a probe that fails before its timeout, are
never retried.

When the store answers, the provider switches the live session to it without a
restart (`CrdtProvider.adoptLateStore`). Every note the session holds a doc of,
open or closed since the open, takes these steps in order:

1. Its whole state is written into the store and read back. A write the read
   lacks fails the switch, since y-leveldb resolves a store call that failed.
2. The store's state is applied to the live doc. The doc then holds what an
   open with the store would have loaded, beside what the session wrote. The
   editors get the change like any update. The server is not owed it again, and
   it adds no snapshot debt, because a load from the store owes neither.
3. Once every doc took 1 and 2, the store is attached in one synchronous step.
   That step also stores what each doc took after its write, while nothing
   stored its updates.

Until step 3 the session runs in memory exactly as before, and nothing else
writes to the store. Opens and closes in flight finish before step 3, and a doc
opened or closed meanwhile takes steps 1 and 2 too, so no doc is ever attached
without its write. The log then says `CRDT store opened late; the session now
persists`, with the time since the open.

A doc this session seeded from the vault file shares no Yjs items with the
store's copy of the same body. Merging the two would show the body twice
(#2536). So when the live body is not empty, the store holds state, and no Yjs
client wrote to both, step 1 clears the store's copy first, and the session's
doc becomes the note's history. The session showed that doc and wrote it to
the file. What the cleared copy held beyond the file it was seeded from (an
edit stored right before a crash that the file never got) is lost. The note ids
are listed in the switch's log line. A doc that merged the server's body shares
that body's clients with the store, and merges.

What the in-memory session left behind takes its store-mode meaning:

- A doc closed before the switch is the last state its file was written from.
  The provider keeps it until the switch stores it, so the file's baseline
  names bytes the store holds, and the next open reads the doc from the store.
- A note purged before the switch is cleared from the store at the switch.
- A doc that still waits for its server body (`awaitingMerge`) ends its wait
  when the store held a body for it, and its editors bind (`crdt:doc-loaded`).
  A doc the store held nothing for keeps waiting. An open never seeds it,
  and the wait ends as it does with no store (`resumeWaitingEditorDocs`).
- The store's identity (`storeId`) changes from none to a new id, which drops
  the sweep's in-memory watermarks. The store epoch is reconciled before the
  switch. The compactions a detached provider owed are read at the switch when
  the sync runtime is wired, or once it is.
- The consecutive-in-memory-launch streak resets, because this launch has a
  store. `crdt:get-health` reads the live provider and reports it persistent.
- Snapshot claims (`unvouchedNotes`) keep their meaning: a doc seeded or
  created in memory still claims nothing until a whole-body pull merges.
  Owed file bodies stay in their durable table, and the store-mode pull takes
  them. Change-feed bodies the session owed as pulls stay owed.

The test hook `MEMRY_TEST_CRDT_PROBE_DELAY_MS`, honoured only under
`NODE_ENV=test`, holds every probe round trip for that long. The end-to-end
test `crdt-store-late-open.e2e.ts` uses it to reproduce the slow store.

## Why the Main Process Owns Y.Docs

- Single writer per document avoids merge complexity across renderer windows.
- Persistence via y-leveldb is a Node-side concern.
- Main can broadcast updates to multiple renderer windows (when split view exists).

## Renderer Update Delivery

Main broadcasts every CRDT update on one channel (`crdt:state-changed`), scoped to the
windows attached to that doc. Inside a window, the preload layer keeps a
`noteId → subscribers` registry behind a single channel listener, so an update is
dispatched only to the provider that owns the note. Opening ten notes still installs one
Electron listener, and a keystroke in one note does not wake the other nine providers.

Each provider subscribes with its own `noteId` before it opens the doc, so no broadcast
can land in the gap between opening a note and being wired to it. Unsubscribing the last
provider for a note drops its entry, and the channel listener is released once nothing is
listening — note close, window reload, and vault switch all take that path.

## Undo Belongs to the Doc, Not the Plugin

With a Yjs fragment bound, undo is no longer ProseMirror's `history` plugin — it is a
`Y.UndoManager` scoped to the note's fragment, created once by y-prosemirror's yUndo
plugin and shared by every surface on that doc.

That manager does not survive a plugin registration on its own. ProseMirror rebuilds
**every plugin view** whenever `state.plugins` changes identity, which
`registerPlugin` / `unregisterPlugin` both do, and the yUndo view destroys the manager on
teardown. `reconfigure` keeps plugin _state_, so the replacement view hands back the same
destroyed manager: detached from the doc's `afterTransaction` and dropped from its own
`trackedOrigins`. Nothing is captured after that, and undo is a silent no-op for the rest
of the session.

So a plugin registered after mount goes through
`content-area/register-editor-plugin.ts`, which re-arms both on the way in and on the way
out. The editor registers three that way today — CriticMarkup decorations, the `@`-date
ghost, and the hash-tag inline plugin — and any new one must take the same path.

This only became reachable once every note got a local Y.Doc: before that, a signed-out
editor fell back to ProseMirror's `history`, whose state survives a view rebuild.

## Comments Change Marks, Never the Body

A comment lives in two places: the doc's `criticMarkupMarks` array, and the file, where
the write-back serializes it inline as `{==text==}{>>…<<}`. A mark's `start` and `end` are
offsets into the note's markdown text with the CriticMarkup taken out, and its
`visibleText` is the markdown they cover: `start **bold` for a comment on "start bold".

While the editor is bound to the doc, the doc owns the marks and the editor owns the text.
The review state in the renderer (`use-critic-markup-review.ts`) follows both and saves
neither:

- `ContentArea` observes `criticMarkupMarks` and hands the review state what it holds, on
  open and after every change, whoever made it. It never writes the review state's copy
  back. That copy can be the last note's (the note page keeps one review state across
  notes), or older than a move the write-back made, so writing it put one note's comments
  into another and undid moves.
- An add, edit, resolve, delete or undo writes only that change to the array, through the
  binding `ContentArea` hands over (`ReviewDocBinding`). The write-back puts it in the file.
- The review state's copy of the text is the editor's markdown, never the file. The file
  trails the doc: by about a second after typing, and indefinitely after an outside change
  until the note is reopened. A comment action used to save the whole body from that copy,
  and main took it as an edit: a paragraph typed after an outside change was gone from
  every device (#5568). A file refetch used to replace the marks too, and dropped each
  comment the file had left out.
- Reading that copy converts the whole note, about 10 ms for 8,000 words, and only marks
  and a comment draft count in it. So the review state reads it only while the note has a
  mark or a draft: at once when the first arrives or the draft opens, then 150 ms after
  each change to the body (`ReviewDocBinding.onBodyChange`, local and remote). While the
  copy trails the body, Cmd+Z goes to the editor, because the copy cannot tell whether the
  text changed since the comment action.
- A new comment takes its range from the editor selection mapped into the editor's
  markdown, read at that moment, so a comment on words typed a moment ago lands on them.
- A new note starts the review state over from that note's text before its editor binds.

When the editor is not bound to a doc, it saves markdown itself, and a comment saves the
body with its marks as before.

### Marks follow the text at write-back

The write-back is the one place that moves marks. It sees both the text the marks were
placed in, the file it wrote last time, and the text they belong in now, the doc's, for
this device's edits and every other device's. `critic-mark-anchors.ts` diffs the two and
carries each mark through the diff before `serializeCriticMarkup` writes it:

- Text typed before a mark shifts it. Text typed inside it grows it, and text deleted
  inside it shrinks it. Text typed right at either end stays outside it.
- Two comments on the same word stay on their own copies of it.
- A comment whose words are all deleted stays as a point where they were, and the pass
  logs it.
- A comment added after the last write is not in the file yet. Its offsets count in the
  file's text when it covers its own words there, and it moves from there.

The device whose edit the pass wrote then puts the moved offsets into the doc, once the
file holds them, and only for a mark the doc still holds as the pass read it. Every other
device places the same marks in its own file from the same text and leaves the doc alone.
If two devices move one mark at once, each replaces its element and the array keeps both;
every reader takes the first in array order, so all devices show the same one, and the
next write that touches the array deletes the other. A mark the file cannot hold, because
its text is gone or another mark covers it, stays in the doc and the rail, and the
write-back logs it once.

A comment made by an older build holds the words the editor showed (`start bold`). The
renderer still draws it. The file places it only where its text appears unformatted.

## Open Doc Lifecycle

Main keeps a Y.Doc open while an editor window is attached to it. Sync pulls may also
open a Y.Doc without a window so remote updates can be applied, but those sync-only
docs are closed again after the pull if they are still inactive.

Inactive docs are capped with least-recently-used eviction. The eviction path only
targets docs with zero attached windows, so active editor docs are never evicted. The
provider metrics expose the open doc count, encoded size, and per-doc `windowCount`
so memory growth can be observed without inspecting private provider state.

That cap bounds how many notes one sync pass may hold at a time — but only the **apply**
phase of it. The apply phase opens every note it is about to fetch before it sends the
request and keeps them open until their updates are applied, so it splits into sub-chunks
of `CrdtProvider.inactiveDocCapacity`. An unsplit pass larger than the cap evicts the
notes it opened first, and their updates are then dropped as "unopened doc" — a
whole-vault pass, which is what a sign-in or the legacy sweep produces, is several times
the cap.

The **probe** phase is not bound by it, because it opens no document at all. Its only
ceiling is the server's 100-note limit on the `notes` array of
`/sync/crdt/updates/batch`, so `applyCrdtBatch` chunks at 100 and sub-chunks the apply
phase at the doc cache inside each one. Sizing the outer loop at the doc cache instead
would spend one probe request per 32 notes rather than per 100, and the probe request is
the entire cost of a warm sweep.

The legacy sweep hands its work to that same batch path rather than pulling one note
at a time, and sizes its own chunks at `CRDT_SWEEP_CHUNK_NOTES` — the probe's size.
Batching alone is not a fix for request volume: the batch endpoint batches the
**incrementals**, not the snapshot baselines, which are still fetched one note at a time
whenever a baseline is actually needed. A cold 121-note sweep goes from 242 requests to
roughly 125 — half, not a handful. What keeps it under the server's limits is the pacing
described in [Pacing the drain](#pacing-the-drain).

For the same reason, "this doc has no state" and "this doc is not open" are treated as
different answers when the pass decides whether to seed a note from local markdown. A
doc the provider closed mid-pass reports no state vector at all; seeding on that would
write this device's markdown over a body the pass never managed to apply, losing the
other device's edit rather than merely showing it late. Those notes are left for the
next pass.

Because "attached window" is what makes a doc safe from eviction, every IPC entry point
that can open a doc attributes it to the sender window — `crdt:open-doc` and the
`crdt:sync-step-1` handshake alike. The handshake matters because it can be the call that
creates the doc: `crdt:open-doc` may have been skipped or failed, or a provider reset
during a vault switch may have dropped the entry in between. A doc opened without a window
would count as inactive while an editor was typing into it, and an update that arrives
after its entry is gone is dropped rather than applied. With no store the handshake opens
the doc without a seed. The rebind's `crdt:open-doc` merges the server body first, and the
renderer's own doc reaches main through the handshake's second step.

The same rule governs the provider's own short-lived opens. The batched snapshot push, the
full-state read and vault seeding each open a doc for themselves and close it when done,
and they close it only if no window has attached in the meantime (`closeIfInactive`). An
editor can open the same note while a push holds it; an unconditional close there left
the editor typing into a doc main had destroyed, and every keystroke after it was dropped
(#2448).

Attribution is released on every path that ends a window's interest in a doc, so it never
pins a doc for the rest of the session: the renderer's `crdt:close-doc` on unmount, a
`closed` hook per window for ⌘W and renderer crashes, a broadcast-time backstop for any
window that turns out to be gone, and provider teardown on vault close or switch. Once
released, the doc is evictable and compactable again.

### Rebinding After a Provider Reset

Sign-out — and any other provider reset — drops the instance that owned every open doc,
while renderer editors stay mounted. Their providers are then bound to docs nothing
serves: main goes on applying remote updates, to the _new_ instance's docs, and
broadcasts them to a window set the editor is no longer in. Nothing about that is visible
to the user, so the note silently shows stale content until it is closed and reopened or
the app restarts.

Recovering from that takes two signals, because "the binding died" and "a binding is
possible again" are not the same moment.

`crdt:provider-reset` is the first. It goes to every window — one reset strands every open
doc at once — and a provider that hears it marks its binding **stale**: it stops reporting
itself as synced, and it sends nothing. It explicitly does not re-open. The reset is
broadcast from inside teardown, with the old instance destroyed and no replacement
initialized, so `crdt:open-doc` is rejected with `CRDT provider not initialized` at exactly
that instant. A provider that answered the reset by re-opening therefore failed every
single time, logged the failure and dropped it, and stayed unbound for the rest of the
session — the same stale note the reset exists to prevent.

`crdt:provider-ready` is the second, and it is what drives the re-open. Main broadcasts it
from the one assignment that makes `crdt:open-doc` stop rejecting: the flag
`CrdtProvider.isInitialized()` reads, set when `initPersistence()` has finished opening
(or deliberately given up on) the local store. That happens once per usable provider — at
app bootstrap, and again whenever the sync runtime brings one up on vault open or
sign-in. A provider whose binding is stale re-opens its note and redoes the sync handshake
there. Re-opening is the part that matters: that is what re-attributes the window to the
fresh doc and puts the editor back in the broadcast set.

Marking the binding stale never touches the editor. The note stays mounted and fully
editable — signed out, offline, and with no account at all — because those edits exist
only in that window's Y.Doc. The doc is merged rather than replaced on rebind, and
`crdt:sync-step-1` / `-2` are what carry them across to whatever main now holds.

A rebind that fails leaves the binding stale, so the next ready signal re-drives it. That
is the retry: there is no timer and no polling loop, which matters because a reset with no
provider ever following it — the signed-out steady state — has to settle to nothing
pending rather than to a retry that runs forever.

On a vault switch the renderer keeps the workspace it left mounted, so its editors are
stranded too, and they must not rebind to the provider that now serves the other vault.
Note ids repeat across vaults (journal ids are dates, a copied vault keeps every id), so a
rebind there could succeed and its handshake would push one vault's doc into the other
vault's store. Two checks keep it out:

- `crdt:provider-ready` carries `{ vaultPath }`, the vault the provider was opened for.
  `openVault` passes that path to `initPersistence(vaultPath)` itself, because the vault
  status does not publish the new path until later in the open; read from there, it was
  always `null` on a switch and the renderer could not tell whose editors may rebind. An
  editor rebinds only on a ready for its own vault.
- `crdt:open-doc` accepts an optional `vaultPath`, which editors inside a vault workspace
  always send. Main rejects the open with `CRDT provider serves another vault` when its
  provider was opened for a different vault. The binding stays stale and rebinds when its
  own vault is open again. An open that names no vault, or a provider whose vault is
  unknown, is served as before.

The reset also logs how many docs had an editor attached when it happened. That is the
number the rebind has to bring back to zero, and it is the only signal that this class of
failure occurred — a stale editor is otherwise indistinguishable from a quiet note.

Local compaction runs under that same condition as closing and eviction — a doc with no
windows attached — and it is asynchronous for the same reason, so the two can be in flight
at once for one note. Compaction therefore treats the entry it captured as provisional: it
does not start on a doc that is already closing, and before swapping the compacted doc in
it re-checks that the provider's map still holds the same entry. If the note was closed —
or closed and reopened onto a fresh entry — in the meantime, the compaction is abandoned
rather than written into an entry nothing reads. Remote updates that arrive during a
compaction are buffered for it rather than applied directly, so an abandoned compaction
hands its buffer to whichever doc is live at that point instead of discarding it: the sync
coordinator counts those updates as applied and will not fetch them again.

A compaction that succeeds hands its buffer over the same way, and only after the compacted
doc has taken the entry's place and had its update handler attached. That handler is the one
funnel that stores an update, broadcasts it to open editors and schedules the vault
write-back, so replaying ahead of it would leave the compaction window's remote updates in
memory alone — absent from the CRDT store after a restart and from the note's markdown file
on disk. The compacted snapshot itself is applied before the handler is attached, on purpose:
compaction has already persisted and pushed it, and routing it through the handler would
store and broadcast the whole note a second time.

Compaction rebuilds the doc by copying each root into a fresh one, so it can only carry
over root types it recognises — `Y.XmlFragment`, `Y.Map`, `Y.Array`, `Y.Text`. A root that
arrived in an update but was never requested by name is still a bare placeholder, and a
root added by a newer app version is unknown outright. Because the compaction output
replaces both the pushed snapshot and local persistence, copying only the recognised roots
would delete the rest on every device on the account. Compaction refuses instead: an
unrecognised root aborts it and the doc stays large until the root is typed. The note's
ten known roots — the ProseMirror fragment, `meta`, `tags`, `criticMarkupMarks`,
`markdownSource`, `linkReferenceDefinitions`, `linkReferenceUsages`, and the writing-tools
arrays `writingAlternatives`, `writingGhosts`, `writingOverflow` — are typed when the
doc is created, before any persisted update is applied, so the ordinary note never trips
this and an editor-less doc still compacts.

Closing is asynchronous — it flushes the doc to persistence first — so a note can be
reopened while its own close is still in flight. The reopen builds a fresh Y.Doc and takes
over the provider's entry for that note, and the close then finds that the entry no longer
belongs to it. It leaves that entry alone, because the reopened doc is the one the editor
is typing into, and destroys only the doc it superseded. Nothing can reach the superseded
doc at that point: every route into a Y.Doc looks the note id up in the provider's map,
which now resolves the replacement. That includes a write-back armed before the close —
destroying the superseded doc is not what makes it safe, since a destroyed Y.Doc can still
be read; resolving the note id when the pass runs is.

### Review marks merge by id

The `criticMarkupMarks` root holds one plain object for each suggestion or comment. Yjs
merges the array but never the keys inside an element. If two devices edit the same
comment offline, the merged array holds two elements with the same id, in the same order on
every device. `readCriticMarkupMarksFromYDoc` and the Rust readers keep the first valid
element of each id. `writeCriticMarkupMarksToYDoc` and `write_critic_marks` change only the
elements that differ, ignoring key order. They delete removed ids, invalid elements, and
later copies of an id, and they insert new ids in place. A rewritten element keeps the keys
the writer does not know, so a field added by a newer build survives an older build that
follows these rules.

The writers compare the stored mark, read as this build reads it, with the new mark and
ignore `start` and `end`. An element that differs only in its offsets stays untouched. The
window moves offsets as the user types and recomputes them from the text, so an offset-only
write would replace a comment another device edited and lose that edit. Both writers own
this rule, so the desktop editor and the Rust apply path follow it alike. As a result, the
stored offsets of an untouched element can lag behind the text.

A write coalesces adjacent deletes and adjacent replacements into runs. It never deletes and
re-inserts an element it does not change: the stale copy would come before another device's
concurrent copy of that id, so first-copy-wins would lose that device's edit or undo its
delete. This has a known performance limit. Each Yjs operation walks the array from its
start, so a write that changes `k` separate runs of an `n`-element array costs O(k·n). Only
many scattered changes in one write reach it, and the marks come from the user's own
devices.

Shipped Electron builds still rewrite the whole array. For that reason,
a new mark field is also written into the mark's `metadata` string, which every shipped
build copies unchanged (protocol §12.5.1).

## IPC Loop Prevention

Three pieces of metadata prevent feedback loops:

1. **`sourceWindowId`** on every IPC update.
2. **Y.Doc origin parameter** distinguishes local typing, IPC re-application, and network apply.
3. **The note-body outbox** keeps each note's updates in enqueue order.

## Markdown Write-Back

Every local or remote Y.Doc update schedules a write-back that re-serializes the whole
document to its vault `.md` file and re-indexes it for search.

This section describes the Electron app. The Tauri app's write-back, `crates/memry-desktop/src/vault/writeback/`,
is described in [Vault Files (Tauri)](/architecture/vault-files).

- **Debounce** — 500 ms after the last update, re-armed per update, so a fast typing run
  produces one write-back at the end rather than one per keystroke.
- **Cost-proportional cooldown** — a pass re-serializes the entire document, so it costs
  what the note is big rather than what the edit was. After a pass finishes, the next one
  waits until the note has been idle for nine times what that pass cost, capped at 5 s.
  Small notes never reach the 500 ms debounce floor and are unaffected; large notes settle
  at roughly a tenth of wall clock instead of saturating a core while the user types.
- **Nothing is deferred indefinitely** — the trailing pass always runs, and
  `flushPendingWritebacks()` forces any pending pass through before the CRDT provider is
  destroyed, which covers vault switch. The flush repeats until no pass is armed, and
  `destroy()` repeats the flush and its doc store writes until no pass is armed either.
  A keystroke that lands while a pass converts or a doc is stored therefore still
  reaches the closing vault's file, and so does the retry of a closed note whose file
  write failed (`retryWriteback`). The docs are dropped with no await after the last
  check, so no later update can arm a pass. `resetWritebackState()` cancels and logs any
  pass still armed, which guards that rule: a timer left armed would fire into whichever
  vault is open next, where a journal day has the same id.
- **A stalled store does not hold the close** — a store call that never returns, on a
  wedged disk or a stuck LevelDB queue, held that loop and the vault switch forever
  (#5698). `destroy()` waits at most `SHUTDOWN_CLOSE_VAULT_RESERVE_MS` (2 s) for each
  store call. After a stall it stops asking the store, because y-leveldb queues every
  later call behind the stalled one, and flushes the write-backs once more, so a pass
  whose debounce fired during the wait finishes before the close. A pass that takes in
  an outside edit waits for the store to hold it (`whenPersisted`); once a close has
  started, that wait gives up after 2 s, logs its note, and the pass fails, its file
  left as the outside edit made it. A quit starts the close (`beginClose()`) before it
  flushes the write-backs, so the quit's budget is never spent on a stalled store. The
  close then logs `CRDT store stalled` with the notes whose writes the store has not
  confirmed, before it asks the store to close, which is queued behind those writes,
  so they land if the store recovers. The final snapshot push of a vault switch or a
  sign-out is bounded like a quit's (`SHUTDOWN_FINAL_SNAPSHOT_PUSH_MS`), and logs the
  notes it did not push.
- **A file counts as the doc's only once the store holds it** — the write-back writes
  the live doc, which runs ahead of the store while its updates are on their way, and
  a stalled store may never hold them. A file whose hash is the baseline is never taken
  in, so the next session's first pass would write the older stored doc over it. While
  the note's updates are still storing, the write-back marks `pending_write_hash` before
  it writes (`markDocWrite`) and records the file's real hash in `content_hash` after
  (the watcher's rename match needs it). The mark is
  `unstored-file:<written hash>:<written snapshot>:<content_hash snapshot>`: every file
  version the row can point at carries the Yjs snapshot (state vector and delete set) of
  the doc state serialized into those exact bytes. The write-back takes the snapshot when
  its conversion reads the doc (`SerializedDoc`), and the conversion on main converts a
  copy of that state, so a keystroke typed during the write is never counted as in the
  file. Bytes the store holds carry the empty snapshot. A mark written over an earlier
  one keeps the earlier snapshot of the bytes under `content_hash`. The rule at open
  (`takesUnstoredFile`) is one comparison: the file is taken in, keeping the doc as a
  version first, only when the loaded doc does not cover the snapshot recorded for the
  file's hash. A file whose hash has no recorded snapshot is an outside edit and is
  taken in the same way, as is a mark this build cannot read (the bare `unstored-file`
  or the `<0|1>` flag of pre-release builds of #5698). A covered file becomes the
  baseline and the mark clears, so a file the store covers never beats a stored edit
  made after it. Size: a snapshot measured 25-32 KB of base64 on heavy docs, and a mark
  holds two, in the TEXT `pending_write_hash` column, only until the store holds the
  write. The mark also clears once a store of the doc
  instance that wrote the file lands (`whenStored`), or the ingest's own store. A doc that
  closes while its store missed an update stores its whole state again before it is
  destroyed; when that fails too, its `whenStored` callers are dropped unanswered. A pass
  whose file write fails re-reads the file: unchanged bytes give the row back the pending
  hash it had, and any other bytes keep the mark, since the write may have landed. An open
  waits for a close of the same note for up to 2 s, then logs the note and goes ahead.
  A case twin leaving a shared file records its doc-built file the same way, and a twin
  moving with its own bytes keeps its mark. Downgrade limit: a build without this rule
  reads the mark as a pending hash that never matches a file and judges the file by
  `content_hash` alone, which equals the written file. It never takes that file in, and
  its next write-back writes its stored doc over bytes the store lacked.
- **A session with no store marks every file it writes** — in in-memory mode the store
  holds none of the session's edits (`holdsDoc` answers false), so each write-back
  marks its file unstored, and nothing waits for a store that will not answer. The
  next launch with the store loads an older doc. The edits are in the file, in the
  outbox until pushed, and on the server once pushed, but not in the store. At open the
  doc first applies the note's queued outbox updates (`applyQueuedUpdates`), which the
  outbox still sends once. If the doc then lacks the file's text and the server may
  hold it as Yjs items, taking the file in now would add that text a second time on
  every device. So the file is owed (`crdt-owed-file-body`, so no write-back writes over
  it), the note owes a durable whole-body pull (`unstored_file`), and the doc waits
  (`awaitingMerge`). The editor shows its loading state, or the vault file read-only
  while offline or stuck (#5290): the stored body lacks the newest text, and an edit
  typed into it would be overwritten when the file is taken. After a complete merge,
  `takeFileAfterMerge` decides the file against the merged doc: a merged doc that
  covers the file clears the debt, and one that lacks part of it (a push that never
  landed) takes the file in once and keeps the merged doc as a version. A main-process
  body writer (`feedExternalEditToCrdt`) does not feed a waiting doc, and owes its body
  the same way. A note the server never held, a local-only note, and
  an install that does not sync take the file in at open (`waitsForRemoteBody`).
- **A quit flushes write-backs first, not last** — the provider is destroyed at the _end_
  of the shutdown chain, so relying on `destroy()` alone meant a slow teardown step could
  spend the whole shutdown budget and the forced exit would kill the process with the
  debounce timers still armed, losing up to 5 s of typing. `before-quit` therefore runs
  the window flush and `flushPendingWritebacks()` as its first two steps, and runs the
  write-back flush again — followed by `closeAllDatabases()` — on the timeout and
  cleanup-error paths before it force-exits. See
  [Shutdown Budget](/architecture/observability#shutdown-budget).
- **The file owns its `tags:` list** — a pass keeps the `tags:` of an existing note or
  journal file and writes the doc's `tags` array only into a file it creates
  (`crdt-writeback-frontmatter.ts`). Tag edits write only the file, and tags reach other
  devices in the note or journal record, so the doc's array can be stale: a journal day
  created with `[a]` and retagged `[b]` got `[a]` back on the next keystroke (#5476).
  A foreign journal entry folded into its day brings its tags through the day merge instead
  (protocol §1.9.1). The merge reads the day file's tags in the day's write-back turn
  (`addJournalTags`), so a tag edit queued behind a running pass is not written over. A
  foreign id deleted elsewhere adds none of its record's tags, and only the holder tags the
  deleting device may never have seen: none when no edit of the holder is queued, its row is
  unedited since its sync (an edit outside the app is neither ticked nor queued), and the
  tombstone's clock covers the holder row's clock, else all of them, since desktop keeps no
  snapshot of the tags last synced. The first weighing sets that list and later ones add to
  it, because the tombstone and the day take away what the first one read. Each sighting of
  the holder keeps only the listed tags its day file still holds, and the drain reads the
  owed merge back after the day takes the holder over, so a tag the user removed from the
  held day before the drain stays removed (#5694). A tag the day
  lacks merges even when the holder, deleted or live, has no body (#5699). It
  writes one spelling per tag by the tag fold, the first the file holds, as core `set_tags`
  does: a file holding `Work` and `work` is written with `Work`. The fold keeps whitespace,
  so a foreign `" Work "` is added beside `"Work"`, as core adds it. Owed merges union
  their tags the same way.
- **The doc is resolved when the pass runs, not when it is scheduled** — a note closed and
  reopened inside the debounce window gets a fresh Y.Doc, so the pass looks the note id up
  in the provider's map at fire time rather than serializing the doc it captured. Otherwise
  the file would be overwritten with the superseded doc's content, discarding whatever
  landed in the meantime. A note that is genuinely gone from the map — closed and not
  reopened, or LRU-evicted — still has its pending pass written from the captured doc, so
  no edit is dropped.
- **The conversion runs off the main thread** — turning the doc into its file body loads
  BlockNote and jsdom on first use and walks the whole document. On the main thread the
  first edit after launch blocked the event loop for 12 s and more on Windows after a
  reboot, and the window went "Not Responding" mid-typing. The converter worker
  (`converter-worker`, bridged by `converter-worker-bridge.ts`) runs the same
  `convertForWriteback` against a copy of the doc built from its state update, and calls
  back to main for the two things that need the vault: the note's current file body and
  embed lookups. The pass awaits the worker's ready signal before it reads the note row, so
  the load no longer sits between the row and the write. A note runs one pass at a time: a
  pass armed while another converts waits for it, because one that started early would read
  the row from before the first pass's write, take that write for an outside edit and feed
  it back into the doc over what the user typed since. A tags or properties update of a note
  or journal entry (the note and journal saves, the property editor, the agent's
  `journal.update`) waits in the same per-note queue, and a pass armed meanwhile waits for it.
  A pass writes back the frontmatter it read, and such an update leaves the doc as it was,
  so one that landed between a pass's read and its write was lost with nothing left to re-arm
  the pass (#5472). A folder rename takes the turn of every note under the folder, all at
  once, and holds them until the rows are at their new paths (`moveFolderHoldingWritebacks`
  in `folder-move-index.ts`). A pass takes its note's path from the row it read, so one that
  read the row before the move wrote the old path after it: the old folder came back with the
  edit in it, the note's rows moved back there, and the next vault open listed the file at the
  new path as a second note (#5671). The rename releases the turns before it rewrites the
  path links to the moved notes, because that rewrite feeds the linking notes' docs and can
  wait on the store. Folder renames hold their turns one at a time: a rename and one of the
  folder above it each held a note the other waited for, and neither finished. A quit flush
  also waits up to the held-work cap (1.5 s) for a rename still queued behind another, which
  holds no turn yet. A body update
  feeds the doc before its file outside the queue, because the feed can wait on the store and a pass queued behind it could hang the quit flush. The note command's body update
  (`updateNote`) and a link rewrite (`landSourceRewrite`) then write the file and the rows in
  the queue, at the path the row has then: a folder rename that ran during the feed moved the
  file, and the path read before the feed made the old folder again (#5690). The link rewrite
  rewrites the bytes the file holds in the queue, so a tag or property written during the
  feed is kept. An update
  that creates a journal day (a tags save or the day merge's tags, for a day with no file)
  writes the file and its index row in the queue, since a pass writes a day file that does
  not exist yet (`materialize`). The create's sync enqueue waits for the projection lane,
  outside the turn. The write-back flush waits for a create from before its file write until
  it is queued (`holdFlushUntil`), so a quit that starts during a create, in a turn or not,
  queues it while the sync runtime still runs. A stuck projection lane cannot hang a quit, a
  vault close or a journal format change: a flush waits at most 1.5 s for a held create and
  logs the day it left. The create seeds the doc after its turn (`finishJournalEntryCreate`),
  because seeding reads the store, then sends the windows the entry as its file holds it then
  and returns that entry to the caller. A tags save or a day merge that landed meanwhile is
  not undone by the older created event, nor by the creating window's next tags save, which
  sends the list the reply gave it. When that re-read fails, the create stands, the failure
  is logged, and the windows get no created event. The re-arm
  restores its body but not the tags or properties written beside it, so a body update that
  sets them (a journal save with tags, the agent's `journal.update`, `updateNote` with
  properties) then writes them again over the file's body in the queue: the tags it added and
  removed, not its whole list, so a tags save queued ahead of it keeps its tags. A file that
  already holds them is not written (#5479). A remote tags, properties, cover or aliases update
  rewrites the frontmatter inside the sync apply, which cannot wait. While a pass of the note is
  pending or running, it applies the same patch again as soon as the running turn ends, ahead of
  the turns queued behind it (`repairAfterRunningTurn`), so a local edit queued meanwhile lands
  on top of the remote record instead of under it.
  The quit flush waits for running passes too. That flush converts on main unless the worker is already up, because a worker
  starting cold would spend the shutdown budget, and a quit that runs out of it loses the
  edit. A note deleted while its pass converts is not written back. One worker serves every pass and
  every seed of a note from its file, and exits after 3 minutes
  idle. A job the worker cannot finish (a crash, a refused spawn, no answer in 2 minutes)
  converts on main instead, as every job did before, and after three worker failures the
  session stops trying it (`worker_disabled`). Custom callout types reach the worker with
  each job, because the parser reads them from a per-process registry.
- **Per-vault bookkeeping** — the app keeps the bytes it wrote or is writing to each file
  (`src/main/vault/app-writes.ts`), and write-back keeps recent inbound network updates, in
  short-TTL maps. Entries are evicted in an amortized pass (at most one sweep per TTL window)
  rather than scanned on every watcher event, and `CrdtProvider.destroy()` clears the maps
  outright, so no vault's note ids or file paths survive into the next one.
- **Only an edit moves a note's edit time** — the pass re-indexes the note with a
  `modifiedAt`, which is what Recently Edited and the modified sort read. A pass armed by a
  local edit stamps now. A remote pass keeps the note's time, moved forward only to the
  server time (`crdt_updates.created_at`) of the incremental update it merged, never
  backwards; the CRDT pull and the change feed hand that time to
  `applyRemoteUpdate`/`mergeRemoteUpdate`. A snapshot, a packed body, or an update with no
  time carries none, so a re-pull or a body re-serialized for a note nobody touched leaves
  it where it was in the list.

- **The export path cannot write** — a pass serializes from a detached copy of the Y.Doc,
  never the live one. The BlockNote/Yjs converter answers a node type its schema cannot
  build by _deleting_ that element; run against the live doc that turns a serialization
  gap into a real CRDT delete which replicates to every device. Reading from a copy keeps
  any such repair inside a throwaway document.
- **Write-back fails closed** — before serializing, the pass scans the fragment for node
  types this build's schema cannot construct. If it finds any, the `.md` file is left
  exactly as it is and the pass reports `writeback_unrepresentable_node` rather than
  writing a version with that content missing. The note resumes normal write-back as soon
  as the document no longer holds such a node; the refusal does not latch.
- **A binary note has no CRDT body** — the file at an image, PDF, audio or video note's
  path is its downloaded blob. Older builds still made a doc for one, and on Windows they
  made binary notes of pasted attachments whose docs pushed their titles to the server
  (#5607, see
  [Note rows made of attachment files](/architecture/local-storage#note-rows-made-of-attachment-files)). This build opens no doc when a binary note is created. A doc opened for one
  anyway queues no body update and pushes no snapshot at quit, at close or at compaction,
  and the note-body outbox drops the body rows an older build queued for one unsent.
  On pull, the change feed fetches and owes no body for a binary note, and a queued or
  per-note pull of one is dropped like the pull of a deleted note: it opens no doc and
  arms no write-back. The pack bootstrap opens no doc for a note this device holds as
  binary. A packed body can land before the note's record, so the settle after the pull
  purges the doc of a note the record made binary. `isBinaryNote`
  (`src/main/sync/note-body-apply.ts`) applies the check below to these push and pull gates.
- **A binary note is never written back** — when a doc exists for a binary note, the pass
  writes nothing to the note's file and leaves the row's
  `file_type` and `mime_type` alone. A binary extension on the path (`.png`, not
  `.png.md`) skips the pass too, so a row an older build saved as markdown this way is
  never written back before the next vault-open index walk retypes it from its file
  extension. The retype keeps the row's `file_size`: the file on disk may be the markdown
  that overwrote the blob (#5412). One check, `isBinaryNoteRow` (`packages/shared/src/file-types.ts`),
  decides this for the write-back, the doc-open outside-edit ingest, the seed from the file, the
  owed-file take, the snapshot push and the editor handshake.
- **Constructible is not the same as serializable** — the scan above answers "can this
  build construct this node name", which is exactly the question the converter's delete
  depends on. It is not "will this node survive serialization". A node whose spec is
  registered under a key that is not its `config.type` builds fine and serializes to
  nothing, and the scan cannot see it. That invariant is enforced where it can be, at
  schema construction in `@memry/editor-schema`: a mis-keyed spec fails the schema build
  in both processes instead of quietly dropping content on the next write-back.
- **An empty serialization of a note that is not empty is refused** — empty markdown is a
  real body, the body of a note nobody has written in, so the pass cannot simply reject
  every empty result. It uses the document's own emptiness to tell them apart: every block
  a note holds is a `blockContainer`, so a fragment that holds one and converts to no
  blocks means the converter's repair deleted the whole document on the way out. The scan
  above stays silent for that — an emptied table row is still a registered node name — so
  without this the emptied file would be written and replicated. The pass keeps the file
  instead, and reports it the way it reports a failed conversion.

- **The author's spelling outlives a stale record.** A doc seeded from a file spelled
  differently keeps that source in `markdownSource`, and the pass restores the author's
  spelling from it for every region the doc has not changed (#1915). The record is replaced
  only when a markdown body is fed in, so it can describe an older body than the doc holds,
  and then the restore cannot be proven. Before writing house style, the pass restores from
  the note's file instead, read without CriticMarkup and writing tools markers (#2615). A doc
  that says what the file says leaves the file as it is, and an edit lands in the file's
  spelling. `yDocToMarkdown` reports these as `file` and `file-merged`. A restore that throws
  (`restore-threw`) and a file that cannot be read or parsed (`file-unreadable`) resolve the
  conversion to null. The pass keeps the file as it is and fails the way a failed read does,
  with `sync:write-back-failed` and a `note_writeback` error, so the next update retries.
  The renderer turns `sync:write-back-failed` into a warning toast that names the note and
  says the file was left unchanged and the edit stays open in the app while it runs.
  Main sends it once per run of failed passes for a note, and a pass that lands ends the
  run, so a fault that repeats on every keystroke shows one notice, not one per pass.
  House style is written only when the file was read and cannot be restored either.
  The merge aligns lines on a key that erases each spelling. A rule or a setext underline
  erases to nothing, the key of a blank line, so it keeps a key of its own. Paired with a
  blank line, the underline of an untouched setext heading joined the heading to the region
  of an edit in the next paragraph, and the heading came back as an ATX heading.
  Every markdown body is given LF line endings before the parse (`prepareFragmentSeed`, and
  the file restore), because the parse reads a `\r` as a space. Seeded as it was, a CRLF note
  had a trailing space on every line of the doc, so its first edit wrote the whole note in
  house style. The pass puts the file's own line endings back when it writes.
  The renderer parses a vault body itself in the journal's On this day entries, canvas note
  cards, the embedded note editor and the agent review diff. Each passes it through
  `normalizeLoadedMarkdown` first, which gives it LF line endings too. Without that, a CRLF
  body showed its lists and code fences as literal `- item` text.
  The proof accepts a merge that re-parses to the doc's house style, or to what that house
  style itself re-parses to. Markdown drops the space or tab a paragraph ends in, so a doc
  saved mid-sentence (`last word `) fails its own re-parse, and that used to fail every
  proof and write the whole note in house style (#2753).
  The record also says how its source was parsed. Builds before #2741 dropped every HTML
  comment from the doc, and their record holds `{ source }` alone. This build writes
  `{ source, htmlComments: true }`. For a record without the flag, the pass reads the source
  and the file with comments dropped, as the doc was read, so a comment counts as an
  unchanged region and comes back from the source. Read with this build's parser, every
  comment counted as a deletion the doc made, and the first write-back of an older note
  removed them all (BBF-29).

- **A doc with no note row is never turned into a note** — the pass skips it. A body that
  arrives before its record may belong to a note this device has not seen yet, or to one
  whose tombstone it has not pulled, and the two look the same from the doc. The record is
  what creates the note and its file; the record's CRDT walk then writes the body. A
  `crdt_updated` pull for a row-less id merges nothing for the same reason, as the batch
  pull and the change feed already did, so the walk that follows the record lands the whole
  body. Packed bodies are settled after a delivered pull (see
  [Vault Packs](/architecture/vault-packs#client-bootstrap-flow)).
- **Derived reminders are pushed only from local edits** — the pass re-derives the note's
  `note_date` reminders from its date pills. A pass armed by an editor update stamps and
  queues what it derives, as before. A pass armed only by remote state leaves the derived
  row unclocked and unqueued, so the server's row for the same id, with any dismissal or
  snooze made elsewhere, applies over it instead of merging as a conflict whose push-back
  would reset that state on other devices. The initial seed skips such rows for the same
  reason while they hold no user intent (`pending` or `triggered`).
- **A file changed outside the app is ingested before it is written** — the pass compares
  the file's hash with the index row's `contentHash`. A mismatch means bytes the doc has
  never seen, so the pass does not write. The watcher ingests an edit made while the app
  is open, however soon after an app write (#5605). Every writer records the sha256 of the
  bytes it is about to write to a path and marks them landed once they are in the file
  (`src/main/vault/app-writes.ts`). The watcher reads the file an event names and drops the
  event only when it holds bytes the app wrote or is writing there. Any other bytes are an
  outside edit, and once the watcher has read them, an edit that puts the app's earlier
  bytes back is an edit too. A record expires 5 s after its write lands, which only bounds
  the map. The one record without a hash is a binary note's file moved by sync, too large
  to hash inside the apply: any bytes at its new path count as the app's for those 5 s.
  The change handler checks the bytes it read again, and compares them with the index row
  read after the file, `pending_write_hash` included, so a late event that reads a pass's
  write in progress is never fed back over typing the doc gained since.
  Builds before #5605 dropped every event on a path for 5 s after an app write, without
  reading the file. An edit made in that window waited on disk until the next pass, which
  replaced the doc's body with the file and lost what the doc had gained since, a peer's
  merged edit included. An edit made while the app was closed raises no event, and the
  launch index pass skips a path it already lists, so the pass that finds the mismatch runs
  the ingest itself (#2539). A journal day is checked at vault open instead, once locked
  files are restored: a day whose bytes differ from its baseline gets the clock tick and
  queued update an in-app edit gets, then the watcher's ingest
  (`replayMissedJournalEdits`, #5752). Without the tick its tags never synced, and a peer's
  delete in step with the old clock removed the day and the edit. A file with the same
  bytes (a touched mtime, a re-index) ticks nothing. A day the ingest refuses (a case twin
  shares its file) ticks nothing, and bytes already ticked on an earlier open that the doc
  could not take yet (a never-opened day's empty doc) tick once, not on every open (#5757).
  A pulled journal delete keeps the day file's text as an inbox copy, whatever the clocks
  say, when the file's hash is neither the index baseline nor a pending write: no clock
  moved for an edit the watcher has not taken yet (before the replay, or inside the
  debounce), so a file this device has not ingested is never deleted unseen (#5757).
  A pulled note delete follows the same rule (`holdsUningestedEdit`, #5797) for the file it
  removes. A case twin's shared file stays with the survivor, which keeps bytes neither twin
  holds as a version, so it is not checked. A binary file has no text: when its bytes are on
  no server it is copied beside itself as `<name> (kept from deleted note)<ext>`, which the
  vault takes in as a new note (`keepUnseenBinary` in `keep-unseen-text.ts`, #5803). The proof is the synced hash of
  the bytes a download landed, or of an upload whose push the tombstone's clock holds; a note
  with no synced hash recorded falls back to the watcher's mtime test against `indexedAt`.
  Before it feeds the file, the pass keeps the body it serialized
  as a version when that body differs from the file's, the rule the owed-file take follows
  (#2646). A version that cannot be saved leaves the edit waiting on disk. The pass feeds
  the file into the doc with `feedExternalEditToCrdt`, a full body replace in which the
  file wins, and moves the index row to the new bytes only once the doc holds them. Later
  passes then write as usual. If the feed cannot land (a large-file body, or a doc that
  opens empty with no store) the pass keeps skipping and the file stays as it is.
- **A pass keeps a version of bytes it did not write** — the module records, per note, the
  content hash of the file bytes its last successful pass wrote this session. Before a pass
  writes a body that differs from the file's body, it compares the file's hash with that
  record. When they differ, the bytes came from another writer (`updateNote`, an agent
  edit, an earlier session), so the pass saves them as a version whatever the word count
  (#2646). When they match, the bytes came from this doc, and the pass keeps the 10-word
  rule, so typing on this device or on a peer does not add a version per pass. Whether the
  pass was armed by a local or a remote update does not matter. The bodies compared are
  the ones in the two files, so a frontmatter-only change or the serializer's EOL and
  final-newline handling saves none. The record is dropped when the note is purged or the
  vault closes. A failed save never blocks the write. Versions are pruned to the newest 50
  per note.
- **A pass never writes a forked body** (`crdt-root-guard.ts`, #2536). A BlockNote body is
  one root `blockGroup`. A pass keeps the file and logs an error in two cases: the doc holds
  more than one live root, or the pass would write an empty body over a file with text and
  the doc's root is new. The serializer writes only the first root, so a forked doc would
  drop the other root's text. A new root is one the doc held neither when it was opened and
  ready (loaded, seeded, or merged after a wait) nor at this module's last write. An editor
  given a fresh, empty root after the note's root was deleted would otherwise empty the
  file. A user who clears a note keeps its root, and the body replace keeps it too
  (`replaceKeepingUnchangedBlocks`), so those writes go ahead. The error names the note,
  its live root count and both word counts. It is logged once per note and root state.
  Nothing is repaired: the file stays as it is until a doc with one root writes it.
  Journals follow the same rule.

While a write-back is queued or mid-write the `.md` file is knowingly behind the Y.Doc, so
markdown-as-truth readers (task checkbox reconciliation) stand down for that window. Search
results and the file on disk catch up when the pass runs.

A note's file can say `- [ ]` for a task completed from the Tasks view or on a synced peer,
because nothing rewrites the note until it is open in an editor. Reconciling from those bytes
reopened the done task, and sync spread the reopen to every device. So a line follows the
file only when it was edited (`src/main/tasks/reconcile-markdown-tasks.ts`):

- `note_cache.task_checks` holds each task line's checkbox in the bytes the app last
  acknowledged: what it wrote, indexed or reconciled. The watcher, and a note open whose
  file hash differs from `content_hash`, apply only lines whose checkbox moved away from it.
- A line with no acknowledged state, in a file the indexer or the ingest backfill reads for
  the first time or a row older than the column, follows the file only when the file's mtime
  is newer than the task's `modifiedAt`. A stale copy synced or restored into the vault
  cannot reopen tasks completed since.

## Hybrid Sync Model

Notes flow through **both** sync paths:

- **Snapshot** — periodic full encrypted state, via the `SyncItemHandler` pipeline. Used for new devices, big diffs, and recovery.
- **Incremental** — small Yjs binary updates via `/sync/crdt/updates`. Used for live collaboration during a session.

Snapshots are pushed **pre-batch** so other devices receive correct state before the sync notification reaches them.

A create for a note this device knows is deleted gets no pre-batch snapshot. Known deleted means
the note has no `note_metadata` row, or it has a recorded tombstone clock that the row's clock does
not strictly follow. Before #5367 the server stored a snapshot for a deleted note, so a snapshot
sent ahead of a create that the server then refuses as delete-wins put the deleted body back on
every device. The server now refuses a snapshot while the note is deleted, with
`409 CRDT_SNAPSHOT_NOT_COVERED` (protocol chapter 07 §7.15), and the device owes the note a pull and
pushes again later. The skip still saves that wasted upload. The manifest check skips the same notes when it re-enqueues local items
the server manifest lacks, because that manifest omits tombstoned ids.

## Local-Only Notes Keep Their Body

A note marked **Local only** never sends its body to the server. The record feed has always
honoured this — `seedUnclockedNotes` excludes `localOnly IS NOT 1`, `incrementNoteClockOffline`
returns early, `buildNotePushPayload` returns `null` — and the CRDT body path now does too.

The flag is cached on the open doc, read once from the `note_cache` row in `doOpen`.
`onDocUpdate` runs on every keystroke and cannot afford a database round-trip; opening a doc
already pays an async store read plus, usually, a file stat, read and markdown parse, so one
more primary-key lookup there is not measurable. `setNoteLocalOnlyState` corrects the cached
flag in place after it writes both databases, so toggling takes effect on the next keystroke
rather than the next time the note is closed and reopened.

Five paths send a body, and each refuses independently:

| Path                             | Guard                         |
| -------------------------------- | ----------------------------- |
| `onDocUpdate` → note-body outbox | cached flag on the doc        |
| `close()` snapshot               | cached flag on the doc        |
| `pushAllSnapshots()` at shutdown | cached flag on the doc        |
| `compactDoc()` snapshot          | cached flag on the doc        |
| `pushSnapshotForNote()`          | re-reads the `note_cache` row |

`pushSnapshotForNote` re-reads the row because it is the one push path reached for a note with
no open doc — the push coordinator's `create` and the oversized-update fallback both land there.
A full-state outbox row re-reads it too, through `isNoteSyncable`.
`CrdtSyncCoordinator` re-reads it as well, through the same `isNoteLocalOnly`, for the pull side
described below.

`pendingSnapshotBytes` keeps counting for a local-only note. It means "written locally, not yet
on the server", which stays true, and suppressing it would make three of the guards above look
redundant when they are the only thing holding the body back.

Nothing local changes. The Y.Doc, the local CRDT store, the window broadcast and the markdown
write-back all sit upstream of the single branch that sends bytes, so a local-only note edits
exactly like any other — signed out, offline, or with no account.

### Clearing the flag owes the server the whole document

Turning **Local only** off is the case that would otherwise lose data. Nothing else pushes an
existing note's body: the push coordinator's CRDT snapshot is gated on `operation === 'create'`
and clearing the flag raises an `update`, an update payload carries `content: null`, and every
pull path only pulls. The note would resume syncing its metadata with its body frozen wherever
the server last saw it.

So `CrdtProvider.setNoteLocalOnly(noteId, false)` queues a **full-state row** for the note in
the note-body outbox (see [Note-Body Outbox](#note-body-outbox)), which pushes full document
state after pulling and merging the server's state, and keeps the row until that push lands.
Setting the flag drops the note's queued rows instead, the CRDT twin of the
`removePendingNoteSyncItems` call beside it; nothing is lost, because the updates stay in the
local store and a later clear queues full state again.

Either direction also drops the doc's snapshot debt, so the next `close()` cannot fire a _blind_
snapshot ahead of the merge-first full-state push. A snapshot asserts completeness and the server prunes
every incremental below it, and a note that has just stopped being local-only is the population
most likely to have diverged from a peer.

### The pull half, and the flush window

The setting reads as "this note and the server have nothing to do with each other", so the pull
side refuses too. `CrdtSyncCoordinator.applyCrdtIncrementals` returns before it opens the doc,
and `applyCrdtBatch` filters the list before it chunks it — so the paced drain, the
`crdt_updated` pull and a full-state outbox flush all skip a local-only note, and none of them
spends `crdt_pull` budget on a note that can never push. Filtering before the chunking matters:
each paced chunk stays filled with notes that can actually sync.

A skipped note is deliberately **not** owed a retry. `owePendingPull` there would be a debt
nothing can ever settle, and the note would be re-queued in every drain for the life of the
session. Its `unmergedRemoteNotes` flag is left standing instead — free while the note cannot
push, and the conservative answer for its first push if the flag is ever cleared.

Setting the flag also drops the note's queued outbox rows. `onDocUpdate` reads the flag at
_enqueue_ time but the outbox flushes on a ~1 s window, so everything typed in the second before
the toggle is already past the guard. `NoteBodyOutbox.dropNote` deletes those rows — nothing is
lost, because the updates are also in the local CRDT store — and `CrdtProvider.setNoteLocalOnly`
calls it ahead of its `docs` lookup, so a note whose doc the LRU has already evicted is covered
too. A push already in flight cannot be recalled, but its ack deletes by row id and its failure
keeps nothing, so the rows cannot come back.

Finally, a full-state row asks `CrdtProvider.isNoteSyncable` — `validateNoteForCrdt` plus the
local-only check — rather than `validateNoteForCrdt` alone, so a row that reached the outbox
through that race is dropped instead of retained forever. The two halves stay
separate because `validateNoteForCrdt` also gates the renderer's editor handshake, where a
local-only note must still open and edit like any other.

## Note Bodies From the Change Feed

The desktop declares `note_body` in `X-Memry-Sync-Types` (#2297) on the `/sync/changes` requests
of a pull run that starts past cursor 0. Those pages carry the page's body rows in `noteBodies`, on
the same cursor as the records. A run from cursor 0 (a new device, or any reset of the cursor)
does not declare it: it keeps 500-row record pages and gets bodies from the records it applies and
from the legacy sweep.

- **Which entries.** Only a note or journal this device has, that is not local-only and whose record
  is not on the same page. A record on the page pulls that note's whole body anyway. Of several
  snapshot entries for one note, only the newest counts.
- **Fetch.** Inline updates are used as is. A larger update and every snapshot are refs, fetched
  through the CRDT GET routes before the page transaction opens (the apply loop inside it must stay
  synchronous):
  - one attempt each, four at a time, and at most 16 per page;
  - a vault close cancels a request in flight;
  - an expired session is refreshed once.

  Each body is decrypted (on the crypto worker when it runs) and decoded once before anything is
  stored. A snapshot whose revision the store already merged is skipped, and that includes the
  device's own snapshots, whose revision it records when it pushes them.

- **Per entry, never per page.**
  - **A fault in the entry itself** goes to the schema-invalid ledger, flags its note as unmerged and
    owes it a whole-body pull. That is its schema, its signer, its decryption, its decode, or a 4xx
    other than 401 and 429 on its fetch.
  - **Anything else only owes the pull:** a pruned update, a snapshot with no blob, an entry past the
    16, or a transport failure (a rate limit, a network error, a 5xx, an expired session). The first
    transport failure stops the page's fetches, and every entry not yet fetched is owed too.
  - **Every body fails to decrypt:** the account-key check the records use runs, and a mismatch or a
    key mid-swap holds the cursor.
- **Apply.** After the page is written and its note files land, the bodies land in the CRDT store. A
  note or journal this device has, whose doc holds state, is opened and merged live, so an open
  editor and the markdown write-back see the change. An update that changed the doc is also stored
  explicitly.

  Nothing else is stored: bytes the store holds unmerged would make the later whole-body merge a
  no-op, and the vault file would never be written. So:
  - a body for an id with no row is dropped;
  - a known note whose doc holds nothing is owed its whole body instead of taking a delta that could
    write a partial one.

- **Every record pulls its whole body**, with one exception. This is how a dropped body arrives. It
  holds for a record applied on its page, and for one applied by the deferred retry, the corrupt
  re-fetch, the ledger retry, the orphan repair or a socket frame. The exception (#2421,
  `NoteBodyFeed.servesRecordBody`) is a record on a page that carries `noteBodies`, while the legacy
  sweep is `done` and the debt tables are usable, for a note that already had a row, has no entry on
  that page, did not merge as a conflict, is not already owed, and whose body the feed never dropped
  as rowless (a `crdt_body_withheld` row, never a debt). The feed delivers every body row of such a
  note, so a metadata-only edit costs no whole-body pull. A record that does not apply leaves its
  skipped bodies owed and queued for the session's flush.
- **Downgrade round trip.** `noteBodyFeedCursor` shadows every `LAST_CURSOR` write. At engine
  start a `LAST_CURSOR` that differs was moved by another build, so `noteBodyLegacySweep` is
  deleted and the legacy sweep re-arms.
- **No deleted note comes back.** A note is ledgered or owed only while it still has a row. A queued
  pull (the pending pulls and the paced sweep) drops an id whose row is gone before it opens a doc,
  so a note deleted after it was owed is never merged and written back as a new file.
- **Cursor.** Landing is post-transaction work, so `LAST_CURSOR` moves only after it. Nothing is
  written ahead of it: a crash before the landing re-pulls the page, and applying a Yjs update twice
  is a no-op. A body that fails to land is refused like a bad entry, before the cursor moves. A
  vault close during the landing stops it and refuses nothing; the page is pulled again.
- **Healing.** The ledger retry pulls a refused note's whole body, at most ten per pull, and never
  pulls a note with no row or a local-only one. Refused bodies heal by themselves, so they are not
  listed as quarantined items.
- **Journals** are the same CRDT documents under the journal id, so they need nothing extra.
- **Legacy sweep.** Rows written before the server's cursor migration never enter the feed, and
  neither do rows below the device's cursor when it first negotiated bodies.
  - The first page that carries `noteBodies` marks one vault-wide sweep `pending` (sync-state key
    `noteBodyLegacySweep`).
  - A full sync whose pull reached the head of the feed forces the sweep. Only its clean drain
    records `done`, and only if the key still reads `pending`.
  - A page without `noteBodies` (a server rollback) clears the key and discards that queued sweep,
    so the sweep runs again once bodies are served again.
  - A device offline for the whole rollback cannot notice it.

## Reconnect Recovery

The feed is the body channel. Once the legacy sweep is `done`, a `crdt_updated` broadcast that
carries a `cursor` is only a wake: the same coalesced pull a `changes_available` frame schedules,
skipped when the cursor is at or below `LAST_CURSOR` (#2421). Before `done`, and for a frame
without a cursor (a server before #2420), the broadcast still pulls the named note, durably owed.
While sync is paused a broadcast pulls nothing (#3382). A frame with a cursor only sets the wake
flag below; one without queues the note's pull and its durable debt, which the full sync that ends
the pause drains.

- **Wake flag.** The note counts as unmerged until `LAST_CURSOR` reaches the frame's cursor, so
  no snapshot push prunes the write just announced.
- **Pending wake cursor.** Every wake raises one `pendingWakeCursor` (infinity for a wake without
  a cursor, or a reconnect a full sync refused). The queued wake pull takes and clears it as it
  starts; a pull a full sync refused or overlapped puts it back, and the full sync's end pulls
  again while it is above `LAST_CURSOR`.
- **Flush rule.** Every pull outside a full sync (a wake, a reconnect, the 60 s tick) flushes the
  paced drain when it ends, unless a full sync runs (its own closing flush drains it), sync is
  paused (the drain keeps its queue until the pause ends) or the engine is cancelled. A body the feed owed (past the page's GET budget, a missing
  base) is paid at once. An active-editor pull the engine refuses goes back to the pending set, and
  a 60 s floor timer flushes pulls re-queued after a rate limit.

A reconnect pulls the feed and nothing else: every body row written while the socket was down sits
above `LAST_CURSOR` and arrives with that pull.

The 15-minute, reconnect, forced ("Sync now") and manifest vault sweeps, and the per-reconnect
re-pull of open docs, are gone (#2421). A manifest check pulls what it finds missing by id, and
every note and journal record that pull applies pulls its whole body. Their `lastCrdtSweepAt`
sync-state row is left for older builds, which read it as their sweep throttle after a downgrade.

### When the server goes away but the network does not

An unreachable **server** is not an offline **device**. `NetworkMonitor` reads OS-level
connectivity, so a server that stops answering fires no `status-changed` event: the
note-body outbox is never paused and no full sync is scheduled when the server returns.
The outbox keeps retrying its rows each window, but a **peer's** body edit across that kind of
outage arrives through a wake or a reconnect pull, and both need the WebSocket back (the 60-second
tick pulls meanwhile).

Two things have to hold for that to work, and both are load-bearing:

- **The socket must keep trying.** Every exit from `connect()` re-arms the retry,
  including the one where the access token read comes back empty. That case is not
  hypothetical during an outage: `/auth/refresh` lives on the same unreachable server, so
  roughly fourteen minutes in, the access token passes its pre-expiry margin and cannot be
  renewed. An exit that did not re-arm left the device with no socket for the rest of the
  session, and with it no wake and no reconnect pull.
- **The outbound backlog must survive.** The push function rejects rather than returns
  when credentials are momentarily unavailable, so the outbox keeps the rows instead of
  acknowledging them — see [Note-Body Outbox](#note-body-outbox).

### Pacing the drain

The paced drain pays the queued pulls: durable debts and the legacy sweep. A sweep fires
against every note in the vault at once. Down the one-note-at-a-time path that was two GETs per note:
121 notes meant 242 requests in about four seconds, and the server refused most of them.

The sweep is therefore drained in **paced chunks of `CRDT_SWEEP_CHUNK_NOTES`** against
**two independent server budgets**, both keyed by device rather than by account:

| Endpoint                                                    | Bucket            | Limit      | Spent by                         |
| ----------------------------------------------------------- | ----------------- | ---------- | -------------------------------- |
| `GET /sync/crdt/snapshot/:noteId`, `GET /sync/crdt/updates` | `crdt_pull`       | 600 / 60 s | the apply phase                  |
| `POST /sync/crdt/updates/batch`                             | `crdt_batch_pull` | 30 / 60 s  | the probe, and every apply round |

The margin is **never more than 50 % of either bucket**. The other half pays for editor
traffic, the un-paced priority batch, broadcast-driven single-note pulls, and a second
sweep a flapping socket may start before the first has drained. That gives 300 GET/min and
15 POST/min, or **200 ms per snapshot GET** and **4 s per batch POST**.

**Two paces, not one.** Since the snapshot baseline became conditional, the two phases of
a chunk spend different buckets and cannot share a cadence:

- the **probe** is one `POST /sync/crdt/updates/batch` with `limit: 1` for the whole
  chunk. It opens no document and downloads no snapshot, so the doc cache does not bound
  it and it is sized at the server's 100-note cap;
- the **apply** phase opens each remaining note, fetches its baseline if the probe could
  not rule it out, and loops the batch endpoint for incrementals. It is bounded by
  `inactiveDocCapacity`.

100 notes every 4 s is the right warm pace and 1,500 GET/min if the chunk turns out to be
cold; 32 notes every 6.4 s is the right cold pace and takes a warm 1,000-note vault three
and a half minutes to confirm nothing changed. So the interval is **charged, not fixed**:
`pullCrdtForNotes` returns what the chunk actually spent per bucket, and the next chunk
waits for the slower of the two to earn it back —

```
delay = max(CRDT_SWEEP_CHUNK_INTERVAL_MS,
            batchPosts   * CRDT_SWEEP_MS_PER_BATCH_POST,
            snapshotGets * CRDT_SWEEP_MS_PER_SNAPSHOT_GET)
```

Both rates are then ≤ 50 % by construction, in every regime, without the client having to
know in advance which regime it is in — which it cannot, because that is what the probe is
for. For a 1,000-note vault:

| Regime     | Per 100-note chunk               | Charged delay | GET/min    | POST/min  | Wall clock  |
| ---------- | -------------------------------- | ------------- | ---------- | --------- | ----------- |
| Warm       | 1 probe POST, 0 GETs             | 4 s           | 0 (0 %)    | 15 (50 %) | ~40 s       |
| Cold       | 1 probe, 100 GETs, 4 apply POSTs | 20 s          | 300 (50 %) | 15 (50 %) | ~3 min 20 s |
| Old server | one wasted probe, then no probe  | 20 s          | 300 (50 %) | 12–15     | ~3 min 20 s |

Before this, at 25 notes every 15 s with an unconditional baseline, all three regimes cost
100 GET/min and 4 POST/min and took **ten minutes**. The cold row assumes every note has a
server snapshot. A cold chunk still sends the probe, because its `snapshotMeta` names the
notes with no snapshot, and each of those costs no GET (#5234). Outside a fullSync, a cold
chunk of fewer than 20 notes skips the probe: the POST is the scarce budget, and a record-page
pull of a few notes would spend one to save a few GETs.

A walk checks every page's `snapshotMeta` against the snapshot it started from: the one
the baseline GET or the probe saw, or none. A peer snapshot that lands in between prunes
the updates at or below it, so a page naming a different revision, or a higher sequence,
stops that note's walk before it records anything above the new snapshot. The note is owed
and flagged, never settled or seeded, and its re-queued pull takes the new snapshot as its
baseline (protocol chapter 07 §7.8; #5243, #5474, #5477). The single-note pull returns
`false` there, so the pending-note replay does not push a snapshot. The Rust core takes the
new baseline in the same walk instead; both end with the same body.

None of that page's updates reach the doc, and the walk requests no further page for the
note, even when the page says `hasMore`. Such an owe counts no failed pull, so a note a peer
keeps snapshotting could stay owed pass after pass with no backoff and no stuck state. The
coordinator counts these owes per note in memory. A walk that settles the note resets the
count, and so does dropping the note from the pull (no row left, or no longer synced). Each
owe after the first in a row logs
`CRDT walk owed again: a newer server snapshot replaced its baseline` with the count and
both sequences: the second at debug level, and the third and later at info, because
packaged builds drop debug lines (#5247).

The batch POST figure is a **floor rather than an exact count**, because an apply
sub-chunk loops while any of its notes still reports `hasMore`. That is precisely why the
counts are measured rather than predicted: at one round per sub-chunk the GET slice binds,
and from two rounds the POST slice binds and the sweep slows down instead of bursting
through the batch bucket. A fixed 6.4 s interval with two rounds would have been 64 POSTs
across 200 s — 64 % of the bucket, silently.

Only the _rate_ matters, not the total: cost per minute is constant in vault size and only
the duration grows, so no vault can reproduce the 242-requests-in-4-seconds storm.

The per-note snapshot GETs inside a sub-chunk are **fetched ahead in a bounded window** and
still applied one note at a time, in chunk order. `CRDT_SNAPSHOT_GET_WINDOW` (2) are in
flight, or `BOOTSTRAP_CRDT_SNAPSHOT_GET_WINDOW` (6) under a bootstrap session, whose
`crdt_pull` bucket is five times larger. The window changes how soon a chunk finishes, not
what it costs. Every GET is still charged to the next interval, so the sweep stays within
its 50 % margin, and the server counts requests per fixed 60 s window, so a burst inside
one chunk does not trip it. The un-paced record-page batch is where the width matters: 2 in
flight at ~230 ms a GET is ~520/min against the 600/min bucket. Serial GETs made an 80-note
cold batch take 18 s in a fresh-device bootstrap.

The drain is paced, never **selective**. Every note queued (a debt, or the legacy sweep's
whole vault) is still pulled; these numbers decide what a note costs, never whether it is
looked at. The legacy sweep is the only channel for body rows the feed never serves.

**Notes with a live editor skip the queue.** They are pulled in their own batch ahead of
the paced drain, because the note the user is looking at is the one whose stale body is
the bug, and a large vault's catch-up takes minutes. Their cost is bounded by the number
of open editors.

#### Sweep priority

A paced drain on a large vault takes minutes, and it is FIFO, so the order the work list
arrives in decides which stale body a user watches get repaired first. There are three
tiers:

1. **Notes with a live editor** — pulled in their own batch, outside the pace, as above.
2. **Open-but-inactive docs** — everything `crdtProvider.getOpenNoteIds()` reports minus
   the active set, spliced in at the _front_ of the paced queue. The provider's LRU is
   already a list of up to 32 recently-opened notes held in memory, so this costs nothing
   to read and names exactly the notes the user is one click away from. It is front-
   inserted rather than appended because a sweep landing mid-drain would otherwise put
   those notes behind everything the previous pass still had waiting.
3. **The rest of the vault**, `modifiedAt DESC` — `getAllCrdtNoteIds` orders by
   `note_cache.modified_at`, covered by the existing `idx_note_cache_modified`. A note
   that changed recently, by this user or by the device being caught up with, is both the
   likeliest to actually be stale and the likeliest to be opened next.

Priority is never filtering. The legacy sweep is the only channel for body rows the feed
never serves, so every markdown note still enters the queue, exactly once, and only its
position changes. A vault whose mtimes are uniform (restored from backup,
freshly cloned, bulk-imported) simply falls back to an arbitrary tail order.

Notes a chunk failed are re-added to the pending set by `owePendingPull`, so they rejoin
at the _end_ of the next drain rather than at the front: a note that just failed is the
worst candidate for an immediate retry.

Ordering changes perceived latency only. It does not change the request count, the
request rate, or how long a full catch-up takes — the budgets above are untouched.

One drain runs at a time and one timer is armed at a time. Debts landing mid-drain re-queue
into the running one instead of starting their own, which would double the request rate;
engine teardown cancels the timer and drops the queue.

Teardown also aborts the chunk already in flight. Cancelling the timer only stops the
_next_ one, and a paced sweep spans minutes, so at teardown there is almost always one
running — it would otherwise pull into a provider and a vault the engine no longer owns,
and spend request budget for a session that is over. The abort signal is rebuilt per
drain rather than reused, because an aborted controller stays aborted and the next
engine's pulls must not start cancelled.

## Snapshot Failure Handling

A snapshot is a **compaction optimization**, not the source of truth: the authoritative
server-side state is the `crdt_updates` log. A failed snapshot is therefore recoverable,
and the write path is ordered so it stays that way.

- **R2 put before D1 upsert.** A failed put writes no metadata row, so there is never a
  row pointing at an object that does not exist.
- **Prune only after a successful store.** `pruneUpdatesBeforeSnapshot` runs only once
  the snapshot is durable, so a failed snapshot never deletes the update log behind it.
- **Transient puts are retried.** The R2 key is deterministic
  (`<userId>/vaults/<vaultId>/crdt/<noteId>/snapshot`), so a retry overwrites the same
  object and is idempotent. `putBlob` retries a transient failure twice with a short
  bounded backoff; quota and permission rejections are terminal and are not retried.
- **Failures are typed.** CRDT blob access goes through `putBlob`/`getBlob`, which
  classify R2 failures into `AppError`s (`STORAGE_UPLOAD_FAILED`, and so on). A raw
  storage error would otherwise reach the error handler as `UNHANDLED_ERROR` and make
  a transient provider incident look like an application crash in telemetry.
- **Quota refunds never mask the cause.** A reservation refund is itself a D1 write and
  can fail during a D1 incident. The refund is isolated so the original error always
  propagates; a failed refund is logged and leaves the reservation charged until it is
  reconciled.

The client mirrors this. CRDT pulls run in a **serial loop over notes**, so they do not
retry `429`s inline — honouring `Retry-After` per note would stall the whole pass, and the
sync cadence is the retry instead. A single note that fails its snapshot baseline is
skipped and retried on the next pass rather than abandoning the remaining notes.

"Retried on the next pass" is a property of the code, not an assumption: a pull that does
not complete puts its notes back into the pending-pull set, which the next cycle drains.
That covers a rate-limited chunk (all of its notes), a rate-limited snapshot baseline (only
that note), a failed single-note pull, and a batch that could not obtain credentials. The
rule is deliberately not 429-specific — a transient 5xx, an unreachable server and a rate
limit all leave the same stale body, so "failed, retry next cycle" needs no taxonomy.

Without that, a rate-limited note was logged and dropped, and its body stayed stale until
the next vault-wide sweep, which no longer exists (#2421). Opening the note does not help,
because that reads the main process's Y.Doc rather than the server.

Whether a note still owes the server a snapshot is tracked per open doc as a byte count of
the local updates applied since the last successful push; closing a note and the push-all
pass both skip a note whose count is zero. A push therefore subtracts only the bytes its
payload actually covered instead of resetting the count to zero. The payload is encoded
before the push is awaited, and typing can reach the doc during that await — compaction is
the widest window, since it encodes its snapshot up front and buffers only remote updates,
not local ones. Discarding the whole count marked that edit as pushed, and the note was
then skipped until some later edit re-armed it.

## Sign-Out Keeps the Store

Signing out does **not** delete the CRDT store. The data DB rows that describe
the store stay with it: `crdtStoreEpoch`, the `crdtUnmergedDebt` flag and its
mirror marker, and the pack settle markers are in sign-out's keep-set
(`sync/device-local-state.ts`). Wiped, the epoch reads as a mismatch at the next
start and owes a body sweep of every note; keeping the epoch without the flag
would drop the debt a mismatch raised just before the sign-out (#5754).

The store used to be deleted here, and that was the
containment for the cross-vault key collision described in
[One Store Per Vault](#one-store-per-vault) — a problem the store path now makes
structurally impossible, so the wipe has nothing left to defend.

What the wipe cost was the merge history. Vault markdown survived it, but
markdown is a lossy export with no causal information in it: with no local
history left, a note edited while signed out could not _merge_ with the server's
version on sign-in. It could only be taken wholesale, or re-seeded from markdown
as an independent insertion, which duplicates the body. Sign out, edit a note,
sign back in, and the edit was silently gone.

Sign-out teardown therefore reopens the store rather than deleting it. It has to
reopen it explicitly, because stopping the sync runtime destroys the provider on
the way through, and **editing is never gated on a session** — the note stays
fully editable signed out, offline, and with no account at all. Editors bound to
the destroyed provider rebind on `crdt:provider-ready`, exactly as they do after
any other reset (see
[Rebinding After a Provider Reset](#rebinding-after-a-provider-reset)).

That is a property of teardown, not of sign-out. `teardownSession` takes a
reason, and every reason that leaves the app running reopens the store:

| Reason      | Reopens the store | Why                                                                                                                                                                                                              |
| ----------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `logout`    | yes               | The user signed out and kept working. Editing is never gated on a session.                                                                                                                                       |
| `integrity` | yes               | An involuntary sign-out, triggered when the device signing key reads back absent. The user did not ask for it and is not told the editor went read-only, so leaving the provider dead here is worse, not better. |
| `shutdown`  | no                | The app is quitting: no editor is left to serve, and the vault uuid the store is scoped to is read from a data DB that `closeVault()` is about to close.                                                         |

The store path resolves through `getOrCreateVaultUuid` against the open data DB,
which is why `shutdown` is the exception rather than a harmless no-op — a reopen
racing the close would leave a freshly opened LevelDB store behind on the way
out. Nothing routes an app quit through `teardownSession` today; `before-quit`
calls `stopSyncRuntime()` directly and then `closeVault()`.

The editor keeps the same Y.Doc across that whole cycle. A reset marks the
binding stale, which is a statement about main, not about the doc: unbinding the
fragment would tear the editor's collaboration extension off a document it can
never re-attach to and re-arm the renderer's own markdown save against a body
main is about to merge. Signed-out keystrokes land in that doc, `crdt:apply-update`
carries them to main, and main persists them to this vault's store and writes the
markdown back — no server involved at any step.

Nothing about that reaches a push, and nothing needs pausing: `CrdtProvider.destroy()` clears
the outbox reference and `resetCrdtProvider()` replaces the instance outright, so a signed-out
session never retries a push and never reads the keychain for a token that is not there. Queued
note-body rows are **kept** across sign-out — teardown deletes every other `sync_queue` row — so
an edit made before sign-out still reaches the server on the next sign-in.

### Recording what the server is owed

Having no outbox is not the same as owing nothing. A signed-out (or unpaid) edit is durable
locally and would otherwise be unknown to sync forever. So `onDocUpdate`, with no outbox,
writes one **full-state row** for the note straight into this vault's `sync_queue`, deduped per
note for the queue-less stretch: one small synchronous write per note touched, not per
keystroke. Full state rather than one row per update, because an install that never syncs would
otherwise grow `sync_queue` by every keystroke it makes. `CrdtProvider.init()` clears the dedupe
set, so the next queue-less stretch starts fresh.

The next `startSyncRuntime` — which is what signing in runs — starts the outbox, and the rows
flush with no further user input. Builds before #2298 kept these ids in
`crdt-pending-notes.json` in userData; `startSyncRuntime` imports that file once into
full-state rows (salvaging the complete ids of a torn write) and deletes it.

### Full-state rows merge first, one at a time

A full-state row is pushed as `Y.encodeStateAsUpdate(doc)` to `POST /sync/crdt/updates`, which
prunes nothing. The notes behind these rows are still the ones most likely to have diverged from
a peer, so the runtime's reader pulls and merges the server's state
(`SyncEngine.mergeRemoteCrdtForNote` → `CrdtSyncCoordinator.pullCrdtForNote`) **immediately
before** that note's push, and only after `engine.start()` has awaited the first full sync. A
merge that does not complete (missing token or vault key, an abort, a rate-limited or failed
fetch) keeps the row. State too large for the update route falls back to the snapshot endpoint,
which the merge just made safe.

The outbox runs one full-state flush at a time, as the retired replay did, so an upgrade that
imports a long list does not fire every merge at once. Notes that no longer exist, are
local-only, or never sync via CRDT (binaries) have their rows dropped instead of retried.

### A flush stops when the runtime that started it does

Nothing awaits a flush, and `stopSyncRuntime` does not wait for one, so a full-state flush can
still be merging while the session that owns its `SyncEngine` and `CrdtProvider` is torn down.
The merge reaches `crdtProvider.open(noteId)`, and on a destroyed provider (persistence `null`)
that builds a doc from markdown, applies the server's updates and saves none of it — possibly
into a vault the session no longer owns.

So the runtime owns a liveness signal. One `AbortController` per session covers both pieces of
work started and not awaited — the initial CRDT seed and a full-state flush. `stopSyncRuntime`
trips it **before** it destroys the provider, and the start-failure path trips it too. The
full-state reader checks it before the merge and again before reading state, and throws, so the
row stays queued for the next session. The signal lives in the runtime's closure, not in module
state, so the next session's outbox runs in full.

### Unmerged server state routes the push away from the snapshot endpoint

Failing closed covers the one caller that reads a merge's return value — a
full-state outbox flush. Nothing else does. The 30 s snapshot scheduler, `close()`,
`pushAllSnapshots`, `compactDoc` and the push coordinator never see it, so a
snapshot push can still assert a completeness this device does not have.

The condition that makes a push destructive is **known-unmerged server state**,
not any one cause of it. `CrdtSyncCoordinator` keeps a per-note set,
`unmergedRemoteNotes`, read through `hasUnmergedRemoteState` and surfaced as
`SyncEngine.hasUnmergedRemoteCrdtState`. A note is in it when:

- a merge pass skipped a payload whose signer `resolveDeviceKey` could not
  resolve;
- a merge pass failed — a rate-limited or failed snapshot baseline, failed or
  dead-lettered incrementals, an aborted pass, a missing token or vault key, a
  doc that would not open;
- the server named the note in a `crdt_updated` broadcast that still takes the
  per-note pull, or the legacy sweep queued it, and its pull has not run yet.

Every one of those is destructive at the same moment, and the moment is
**before a note's first snapshot**. `storeSnapshot` computes
`sequenceNum = existingSnapshot?.sequence_num ?? currentSeq`, so the watermark
freezes at the first snapshot: the first prune deletes every row the note has,
and every later one deletes nothing new. Until its first snapshot lands, every
note is in that window.

Failing closed is not available for any of them. A peer that is offline or
rate-limited may not merge for a long time, so a note held until the signer
resolves can be held indefinitely. (`GET /auth/devices` lists revoked devices
too, with `revokedAt` set, so a revoked peer's key still resolves; servers
before that change omitted them, which made such a hold permanent.) Holding the note back
strands this device's own edits to protect a peer's — a certain loss traded for
a possible one. The client also cannot tell transient from permanent:
`getDeviceSigningKey` already refetches the device list on a cache miss, so a
surviving `null` carries no signal.

Nor is a skipped payload dead bytes. The signer key is only ever a signature
check; the payload itself is sealed with a file key wrapped by the vault key, so
what a prune deletes is still-decryptable user content.

The endpoint resolves it. `pruneUpdatesBeforeSnapshot` has exactly one caller,
`POST /sync/crdt/snapshot`. `POST /sync/crdt/updates` appends, prunes nothing,
and wakes peers the same way. So the snapshot push fn sends a flagged note's
full doc state through `pushCrdtFullUpdate` — the same encrypted bytes, on the
update endpoint — instead of `pushCrdtSnapshot`. Every push path inherits this,
because they all funnel through that one function.

The flag is deliberately **not** `pendingPulls`. That set is emptied by
`drainPendingPulls()` at the top of a cycle and refilled only on failure, so a
note is in it for neither the minutes it waits in the paced sweep queue (25
notes / 15 s) nor the seconds it is actually being pulled — which is exactly the
window the bug loses data in. `unmergedRemoteNotes` is instead raised whenever a
note enters `pendingPulls` and cleared only by a pass that walked the note end
to end. A pass settles its own debt up front, so an entry still standing at the
end was raised _while_ the pass ran — a broadcast, a concurrent failure — and
its payload is by definition not in the doc that pass walked, so the flag
survives.

Cost. Routing does not change the request count: both endpoints share the
`crdt_push` bucket (300 / 60 s per device), one request either way. It changes
what the server stores — a flagged push writes one full-state `crdt_updates` row
instead of upserting one R2 blob, at most one per note per 30 s quiet period,
and only for notes edited while flagged. For a note with no snapshot yet, every
such row is reclaimed by the first unflagged snapshot push, which prunes at
`currentSeq`. Pull cost rises by at most one 100-row page.

One narrow failure mode: `pushCrdtFullUpdate` throws above
`MAX_CRDT_UPDATE_PAYLOAD_CHARS`, because the update endpoint stores each payload
in a D1 row rather than an R2 object. A flagged note over that ceiling stays
pending and retried rather than snapshotted — a stall, not a loss, its content
already durable in the local CRDT store — and it ends as soon as the note merges
and the snapshot route reopens.

### Snapshot pushes claim `coversThrough`

A snapshot push can say which change-feed rows its state holds: `coversThrough`,
the feed cursor through which every body row of the note has been merged, plus
`baseRevision`, the server snapshot the doc last merged or pushed (protocol 07
§7.7.1). A server that understands it prunes only rows at or below that cursor,
moves the watermark over exactly what it pruned, and records the claim on the
snapshot row. From then on the pruned rows exist only inside that snapshot, so
the server refuses (`409 CRDT_SNAPSHOT_NOT_COVERED`, with the refusing
snapshot's cursor) any write that does not cover it: an unclaimed push onto a
claimed snapshot, and a claimed push onto a snapshot whose cursor its feed has
not passed unless `baseRevision` names it. The signing device does not matter:
a restored or cloned data dir signs with the same id. The check is part of the
upsert, every write has its own R2 object, and the prune runs in the same D1
batch only when the upsert applied. Claims stay dormant until the server's
`CRDT_CLAIM_MIN_DESKTOP_VERSION` is set and the desktop write floor has reached
it, so no desktop that predates them meets the refusal.

Desktop claims `coversThrough = LAST_CURSOR` only when the legacy body sweep is
`done`, the cursor is above 0, the note is not flagged (a `crdt_updated` wake the
cursor has not reached counts), the debt tables are usable, the feed never dropped
a body of the id as rowless, and no refusal of the note is outstanding. `encodeForPush` in the provider is the only way to produce
push bytes: it reads the base revision first, then the claim and the encode in
one synchronous step, because a feed page can land bodies and move
`LAST_CURSOR` during any await. A refused note takes the update route until the
feed passes the refusing snapshot's cursor or a pull merged a newer snapshot. A
note leaving local-only, a note with a queued full-state row at runtime start,
a body landed while its doc compacted, and every note after the CRDT store's
epoch fails to match the data DB's (fresh, quarantined, or either side restored
apart), claims nothing until a pull or the legacy sweep has merged it; that
sweep takes its note set from the data DB as well as the index cache. A doc that
cannot vouch for itself (in-memory store, seeded from markdown or created this
session, or an id the feed dropped as rowless) pushes unclaimed until a
whole-body pull merges it.

The routing above stays: a server that predates `coversThrough` ignores it and
prunes by watermark, and a flagged note claims nothing. The server change must
deploy to every Worker at once: an older Worker running beside it could
overwrite a claimed snapshot.

### Unmerged notes are durable debts

The in-memory set is backed by the data-DB table `crdt_body_debts` (migration
`0060`, #2297). A row means this device knows the server holds body state for
the note that its doc has not merged; `crdt-body-debts.ts` owns it.

- **Written before the cursor moves past the evidence.** An applied note or
  journal record (`record`), a refused or owed feed entry, a note whose feed
  entries were skipped because its record is on the page (owed even if that
  record fails to apply), a failed landing or a missing base, a snapshot
  refusal, a note leaving local-only, and a compaction that dropped buffered
  remote updates. Record-page and feed debts are written inside the page
  transaction, so a rolled-back page takes them with it; a skipped note is
  owed in the slice that applied its record, before that slice's CRDT batch.
  Feed debts keep the lowest cursor of the note's entries on the page; every
  other debt is NULL, meaning the whole body. The coordinator is the only
  writer.
- **Session-only:** the full-state flag at runtime start, and a pull of a note with no
  debt that was rate limited, aborted, offline, timed out, credential-less, or
  failed on a request the whole chunk shared. A session-only flag takes a
  generation, so a walk that started before it does not clear it. Only
  evidence about the note itself (its own request failing on the server, its
  own payload not decrypting, an unverifiable signer) writes a row, counts one
  failure per pass, and defers the note at once.
- **Cleared only by a clean walk or a lost row.** A pull that walked the whole
  server body with nothing unverified deletes the row, guarded on a generation
  captured when it started, so a debt raised during the walk stands; the
  counter is per database and never goes back. A queued id with no note row is
  settled without a pull. A local-only note is never drained.
- **A watermark ahead of the doc is dropped** (a compaction that lost applied
  updates, an update skipped for its signer or dropped by a closing doc), so
  the batch probe cannot settle the note without a walk. The row records it
  too (`needs_walk`, `compaction`, or a counted failure), so a watermark a
  crash left in the store cannot settle it after a restart either.
- **Backoff.** A failing note is deferred until `2^(n-1)` minutes (capped at 32)
  after its last failure, counted from now if that failure is dated in the
  future; other debts do not extend it. A deferred note does not hold up the
  legacy `done`, any clean walk settles it, and a timer
  (never set past 32 minutes) drains it at the earliest expiry.
- **Engine start** hydrates every row into the pending pulls and the flags
  before the first full sync, whose drain pays or defers them. A crash between
  a record page and its CRDT batch therefore does not leave a stale body. A
  missing table, a table missing columns
  it cannot add, or an unreadable index cache degrades with a logged error; it
  never stops sync, and a failed mirror conversion does not stop the rows
  already in the table from loading. A table an unreleased build created
  without the later columns gains them on first use.
- **Rowless drops are not debts.** A body the feed dropped because the id had no row yet is
  remembered in `crdt_body_withheld` (migration `0062`, #2421), apart from the debts, so nothing
  pulls it. `NoteBodyFeed.dropRowlessBody` writes it with the provider's claim hold at every drop
  site, including a body skipped for a record that did not apply. The id reports unmerged, so its
  pushes never prune, and a later record of it pulls the whole body. The walk that settles the
  note, or an applied delete tombstone for the id, clears it; a missing table falls back to a
  session set. Both tables are probed once per handle for `durable()`.
- **A compaction with no sync runtime** owes its debt to the data DB handle and vault the store
  was opened with, while that handle is still the open one; otherwise the store keeps the id and
  the next runtime owes it. The store marker's writes and its drain run one at a time, and the
  marker clears only after durable owes.
- **Teardown** disposes the full-sync runner: timers cleared, re-queue and deferral hooks
  unwired, and no flush, pump or floor timer until a later full sync, so a chunk the teardown
  aborts pulls nothing afterwards.

`sync_state.crdtUnmergedDebt` is no longer written on owe or settle (#2421 part c); earlier
builds mirrored the table into it for builds before the table, which the `minWriteVersion` gate
has retired. At engine start a `'1'` whose row time differs from `crdtBodyDebtMirrorAt` came from
an older build or from a CRDT store whose epoch did not match the data DB, and is converted once
into a `legacy` debt for every syncable note and journal of the data DB and the index cache; the
marker then records that row time. The vault-wide blanket (`crdtUnmergedStateUnknown`) is gone.

#2421 removed the reconnect and vault sweeps, made `crdt_updated` a wake once the legacy sweep is
`done`, and made the per-page CRDT batch the payer of the run's debts. The legacy sweep stays: its
`done` is the only licence for coverage claims, and a new device, a run from cursor 0 or a store
epoch reset needs it again. The batch probe and the watermark sequence stay with it.

## Sign-Out / Sign-In Ordering

A sign out → sign in cycle has a sharp ordering rule:

```
engine.start()       # pull from server FIRST
  └─ seedExistingCrdtDocs()   # fire-and-forget; only fills truly orphaned notes
```

Reversing this order causes split-brain: stale markdown seeds Y.Docs with new client IDs, server pull then sees non-trivial state vectors and skips bootstrap, and the device diverges.

## Note-Body Outbox

Body updates ride the same durable `sync_queue` as records, as `note_body` rows (#2298).
`CrdtProvider.onDocUpdate` appends one row per local Yjs update — base64 in the existing
`payload` column, no schema change — before it returns, so a crash, a quit while offline or a
401 pause loses nothing. The rows are **append-only**: the record queue's `enqueue` coalesces into
the pending row for the same item and overwrites its payload, which for updates would keep only
the last unflushed one. Every record method of `SyncQueueManager` skips `note_body` rows, so the
record push never sees them.

`NoteBodyOutbox` (`note-body-outbox.ts`) flushes them through the runtime's CRDT update push:

- **Order and size.** A note's rows are read in enqueue order, packed into `Y.mergeUpdates` runs
  of at most 256 KiB, up to 512 KiB per flush, and posted to `POST /sync/crdt/updates`.
- **Ack.** Exactly the rows a push carried are deleted once it succeeds; rows enqueued while it
  was in flight stay queued. A push whose ack is lost to a crash is sent again, which Yjs applies
  as a no-op.
- **Pacing.** A note's first update after a quiet second flushes at once; later ones wait for
  one trailing flush per second. A 429 holds **every** note until `Retry-After`, because the
  server's `crdt_push` bucket is per device.
- **Failures.** A 401 or a storage-quota 413 pauses the outbox until a token refresh or reconnect
  resumes it; network errors and 5xx keep the rows for the next window; any other 4xx drops the
  rows it sent. A missing access token, vault key or signing key also pauses it, with one warning:
  the push function rejects with `NoteBodyCredentialsMissingError` rather than returns, because
  returning would ack the rows. A token refresh, a reconnect, or a sign-in that reuses the running
  runtime resumes it.
- **User pause.** The user's sync pause holds note bodies as well as records (#3382). The outbox
  reads the engine's `syncPaused` flag before every flush, so its rows stay queued through
  reconnects and token refreshes, and ending the pause flushes every note that has rows. Snapshot
  pushes (`close()`, `pushAllSnapshots` and so the final snapshots at quit, `compactDoc`, and the
  scheduler's batches) take the provider's no-push branch while paused. A snapshot is only a
  compaction point, so nothing is lost: each note the outbox sends after the pause requests one
  again. One read still runs while paused: a provider running without its store opens a note by
  merging the server's body before it seeds (#2544), because a seed that shares no Yjs items with
  that body would fork the note.

## BlockNote Compatibility

BlockNote uses Yjs natively. The renderer's BlockNote editor binds to the renderer-side Y.Doc proxy provided by the IPC provider; edits flow through main and back to disk.

Markdown cannot represent arbitrary nested BlockNote paragraphs. Note markdown export and CRDT writeback preserve those unsupported child blocks with hidden nesting markers, then restore them when a note reloads. The level a marker sets holds across the whole run, so a callout, task, file, embed or bookmark nested under a list item reloads under that item even though a different parser claims it than the list item above it, and the renderer writes each nested block with the same per-type serializer it uses at the top level. Inbox note reload also reads BlockNote's saved `data-nesting-level` HTML metadata so captured note indentation round-trips through the editor.
Marker parsing trims imported markdown with a linear scan so malformed or very large note bodies cannot trigger regex backtracking during reload.

### The schema is a cross-process contract

The custom node types memrynote adds to BlockNote — wiki links, hash tags, link and date
mentions, and the custom blocks — live in the `@memry/editor-schema` workspace package so
both processes can build from one definition. This matters more than a shared-code tidy-up:
the main process converts the shared Y.Doc through y-prosemirror, which deletes any element
whose node name its schema does not know. A spec registered on only one side is data loss,
not a missing style — the same class of cross-process contract that [IPC](/architecture/ipc)
gates with `ipc:check`.

The same heuristic punishes a wrong _shape_, not just a wrong node name, and that trap is
worth naming because nothing reports it. A note's fragment is
`prosemirror > blockGroup > blockContainer > block > text` — exactly one `blockGroup` at
the top, because that is the node BlockNote builds the fragment's root from. A writer that
appends a `blockContainer` beside that group produces a document the schema cannot
construct, and y-prosemirror answers a non-constructible node by removing it. Every check
a naive writer can run still passes: the update applies, the document encodes, extracting
the text may even return the new words. The block is simply gone the next time the note is
opened. Any client writing into a body has to find the existing `blockGroup` and append
inside it, and refuse a top-level layout it does not recognise rather than guess.

### Two conformance classes make that a red build

The trap above used to be documented and unenforced, so a second client reading or writing
a body could diverge and nothing would say so. Two vector classes under
`packages/contracts/test-vectors/` now hold every port to the same document.

`note-blocks.json` is the **read** direction: document bytes in, the block list a shell
renders out. Its corpus is authored through BlockNote's own `blocksToYXmlFragment` — the
path main already calls — so the bytes are the bytes a real note carries rather than a
hand-built approximation. Coverage is asserted against `registry-manifest.json`, so a node
type added to the schema with no case is a failing test. That gap was not theoretical: a
`divider` was being dropped before it left the core, and inline colour values never crossed
at all. Both passed the only test that existed, which compared the block walk against the
text walk of the _same_ port — two readings that agree with each other whether or not
either is right.

`block-edit.json` is the **write** direction: a base document, one operation, and the
document the operation must leave behind, both authored through BlockNote. The assertion is
therefore "the writer produces the document BlockNote would have produced", which is the
only form of the rule above that a test can actually check.

Neither class compares Yjs update bytes, and that is deliberate. An update encodes
`clientID` and per-client clocks, and struct ordering, origin ids and run-length packing are
free choices an implementation may make differently while still converging — two different
updates that converge are both correct. So the classes compare the resulting **document**,
through a canonical textual rendering of the fragment (node names, nesting, attributes
sorted, text) that every port emits identically.

The package owns each node's config, `parse` and `toExternalHTML` — the half that decides
what reaches the vault file — and each process supplies its own presentation. The renderer
gives the editor chip; the main process gives an implementation that emits the node's plain
markdown form.

**Main's implementations are not decoration.** BlockNote serializes inline content inside a
**table** through the spec's `render`, not through `toExternalHTML`, so for that one block
type main's rendering is what lands on disk. A `render` that throws makes the whole note's
conversion fail — it stops writing back rather than losing a cell — and a `render` carrying
the editor's rich markup rewrites the cell: a link mention's `((mention:…))` token becomes a
plain markdown link and its domain, title, favicon and site name are gone. Every server-side
`render` therefore emits exactly what `toExternalHTML` emits. No spec is shared whole.

Whatever still cannot be represented is caught by the fail-closed guard in
[Markdown Write-Back](#markdown-write-back).

The custom **blocks** — `callout`, `youtubeEmbed`, `bookmark`, `file`, `taskBlock` and
`diagram` — work the same way. `file` is worth calling out: the renderer overrides
BlockNote's default `file` spec, so before the config was shared the main process built the
_default_ one and wrote `[name.pdf](url)` where the vault file held `<!-- file:{…} -->`,
dropping size, MIME type and any width/height/alignment.

`diagram` is the one block whose renderer spec is a third party's. Desktop registers
`createReactDiagramBlockSpec()` from `@blocknote/diagram-block`, which brings the source
popup, the live Mermaid preview and the fence parse rule. The main process cannot register the
same thing, because the package's entry point pulls React and ~3 MB of mermaid. It builds the
node from `diagramConfig` in `@memry/editor-schema` instead, and the renderer and main parity
gate compares every block's config field by field so the restatement cannot drift from the
package's.

Its markdown form is a plain ` ```mermaid ` fence, so there is no marker to recognise: a
Memry build without the block reads a diagram back as a code block tagged `mermaid` and
writes the same bytes out again, and a fence written by Obsidian or GitHub opens as a
diagram. What the parse rule adds is priority — it runs before `codeBlock`'s, which would
otherwise claim every `<pre><code>`.

The **view block** (a live list of notes in a note) goes one step further and adds no node at
all. It is a `codeBlock` whose `language` is `memry-view`, holding its definition as JSON
(`@memry/shared/view-block`). The renderer passes `codeBlockViews` to `createMemrySchema`, which
routes that one language to a React render and leaves the node, its parse rule and its fence to
the code block. So there is nothing for y-prosemirror to delete on a client that predates it,
nothing for main to register, and the round trip is the code block's.

The **portal block** (a live window onto another note, one block of it, or a search's results)
is the same shape: a `codeBlock` whose `language` is `memry-portal`, holding JSON
(`@memry/shared/portal-block`). `{"note": "<id>"}` shows a whole note, and
`{"note": "<id>", "block": "<anchor>", "hidden": ["<anchor>"]}` shows one block and its children.
An anchor is plain text at the end of the source block, ` ^chl-7f2a`, written by an ordinary
edit when the block is first portaled, so there is no node, no converter change and no write
floor. `resolvePortal` (`@memry/shared/portal-resolve`) picks the first block whose text ends
with the anchor, takes it and its deeper followers, and drops hidden descendants; the root
cannot be hidden. Whether the note exists, is locked, has synced, or would nest the portal
inside itself is decided before resolving, and the Rust core resolves with the same
`portal-resolve.json` vectors. Chapter 12 §12.6.3 is the normative text.

`whiteboard` is a pointer, not a drawing: its one prop is `canvasId`, the drawing stays in
the canvas's own `.excalidraw` file, and the note holds one
`![whiteboard](memry://canvas/<id>)` line. Main writes that line through the server spec's
`<img>` like `bookmark`; a whiteboard with no `canvasId` writes nothing rather than a marker
that would re-open as a plain image.

Main is also the parser. A note's Y.Doc is seeded from its vault file by the main process
(`crdt-provider.ts`), and the renderer does not parse markdown when a Yjs fragment is
present — so the `<!-- file:… -->`, `![embed](…)`, `![bookmark](…)` and
`![whiteboard](memry://canvas/…)` marker lines are recognised there, using the same rules
the renderer uses on its own save path. Markers
inside a code fence are the author's text and stay text; the fence tracker follows
CommonMark, so a longer fence quoting a shorter one is not mistaken for a closing one.

The parse itself runs on the converter worker, not on main's event loop, because the first
one of a launch loads BlockNote and jsdom: an unseeded note opened after a reboot froze the
window for seconds. The worker seeds a copy of the doc and returns only what the seed
added, as an update main applies over the same state, so the source record and the marks
the seed replaces are replaced on the live doc too. A fragment that filled while the worker
parsed (a remote body, another open) keeps what it has, and the seed is dropped rather than
put in beside it.

A YouTube embed is claimed from any whole `![alt](url)` line whose URL is a YouTube video,
not only Memry's own `![embed](…)`. Obsidian embeds a video from an image line with any alt
text (`![](…)` is common), and an older build read those lines as image blocks pointing at a
web page, which rendered as broken images. The alt text is stored in the block's `alt` prop
(default `embed`) and written back unchanged, so the file still opens the same way in the
app that wrote it. Image blocks an older build already stored in a shared doc are turned
into embeds when the note opens (`normalizeYoutubeImages`, called from `use-editor-sync.ts`).
This is byte-neutral: the embed writes the same line the image did.

Some inline nodes have no `parse` rule that could recognise their markdown form, because
that form is ordinary text: `[[wiki link]]` and a table cell's `[ ]` both reach the shared
doc as plain text runs. Hash tags are the exception that
stays text, because they need the note's tag list and colour map, which only the editor has.
The renderer promotes the rest back into nodes when the note opens (`use-editor-sync.ts`).
Every promoter has to be idempotent: the promoted node serialises back to the exact token
it was built from, so the second open writes no CRDT update at all.

A link mention's `((mention:…))` and a date pill's `((date:…))` are promoted by main
instead, when it builds the doc from markdown (`prepareFragmentSeed` in
`blocknote-converter.ts`, which both the first seed and every external edit, restore and
file-watcher feed go through). Promoting in each editor is not merge-safe. Two devices that
open the same seeded note before they sync each replace the same text with their own node,
and Yjs keeps both: every mention and every date shows up twice (#3871). Promoting at the
seed also puts the node in the doc a client without desktop's editor reads, so a date shows
as a date there instead of its base64 payload. Main promotes every token the parser accepts,
including link mentions an older build wrote with `_ * ! ~ '` raw (#4478) and dates in the
base64url alphabet or salvageable from a pre-`remind` payload (#1845). The node writes those
in today's spelling, so the source record is what keeps the file's bytes: they stay until
the paragraph holding the token is edited, or until the doc has no record. A token in code,
emphasis or a colour stays text, because the node carries no styles and would drop the
delimiters on write-back (#4652). The renderer still promotes tokens in a doc an older build
seeded, with the same functions (`normalizeLinkMentions` and `normalizeDateMentions` in
`@memry/editor-schema/inline`).

The Rust core's markdown seed, which builds the doc for a journal day or note made from a
template, a filed inbox article and a paste on iOS, promotes the same tokens by the same rule
(`crates/memry-core/src/crdt/markdown_seed/mentions.rs`). Where its port cannot tell what
desktop would build, it keeps the line as literal text instead: a link whose host it does not
normalize (an IPv4 shorthand, a punycode or non-ASCII host, a `file` URL), a salvaged date that
is not in ISO format, and a token inside a link address or an image. A note it keeps entirely as
text, such as one holding CriticMarkup, keeps its tokens as text too. iOS also promotes the
tokens a body already holds as text after each completed pull of a note's or journal day's body, as the renderer does on
open (`promote_mention_tokens` in `crates/memry-core/src/domain/body_write.rs`), and asks for a
sync when that changed the body. A body with nothing to promote is not written. So the #3871
race remains for a body an older build seeded and for the tokens the core keeps as text, and it
can now happen between desktop and iOS as well as between two desktops.

The token carries only the URL, so a mention built from it has a domain and no title or
favicon. The editor fills those in from a link preview, on open and on every change, and
asks once per URL (`hydrateLinkMentions` in `use-editor-sync.ts`). It writes them as the
node's attributes, off the undo stack, so the write merges with the same write from another
device instead of adding a node, and Cmd+Z does not strip a chip.

That in turn constrains the token: its payload alphabet is closed to `[A-Za-z0-9.%-]`, so
nothing in it can be reinterpreted as markdown. `encodeURIComponent` alone is not enough —
it leaves `_ ! ~ * ' ( )` raw, and two mentions on one line whose URLs each hold a `*` are
read back as a single emphasis run spanning both tokens, destroying both. The parser is
correspondingly tolerant: a token written by an older build can carry a stray space or
escape, and it is repaired on open rather than left broken.

Callouts are parsed back **only in the exact shape Memry itself writes**: a marker that is
one of the `CALLOUT_TYPE_VALUES` (lowercase; the common Markdown callout names past the original four) with
nothing after the `]`, followed by one `> ` per body line. The claim is proven per note — the
body is re-serialized and must reproduce the file byte-for-byte, or the run is declined.
Everything else — `> [!danger]`, `> [!NOTE]`, a title after the marker, a blank `>` line, a
list in the body — stays a quote block and its bytes
stay untouched, which is what keeps an Obsidian-authored vault byte-identical through Memry.
Both processes share the claim rules (`readCalloutRun` / `resolveCalloutRun` in
`@memry/editor-schema/blocks`), so a callout survives create → sync → main-process
write-back → reopen on the collaborative and non-collaborative paths alike. A note already
damaged into a bare `[!info]` line with its body directly below heals into a callout on
parse (only the original four types heal; a bare `[!note]` line is text someone typed); a lone marker, a marker mid-paragraph, or a body the schema could not reproduce stays
the author's text.

## The Tauri editor

The Tauri app (`apps/desktop-tauri`) has no JavaScript in its backend, so the Rust core owns the documents editor windows type into. The pieces:

- `crates/memry-core/src/api/editor.rs` (`Editor`): opens a note's or journal day's document for a window, stores each window edit, and hands every committed update to the document's listeners.
- `crates/memry-core/src/crdt/editor_resident.rs` (`Resident`): which documents are in memory and which windows hold each one.
- `crates/memry-desktop/src/editor/`: `EditorHost` serves the editor to windows over Tauri channels (`host.rs`), holds typing while an outside edit lands (`typing.rs`), compacts logs on a timer (`compaction.rs`), and lists, restores and keeps versions (`versions.rs`).
- `crates/memry-desktop/src/vault/`: the consumer that feeds outside edits into documents, the write-back that writes bodies out to files, and the late-write watch. [Vault Files (Tauri)](/architecture/vault-files) covers the consumer and the write-back.
- `crates/memry-desktop/src/locks/`: read-only locks on disk.

There is no separate y-leveldb store. A document is the replay of its update log in the vault's `data.db`, so the documents in memory are a cache that can always be rebuilt from the log.

### Documents in memory

A window opens a document and receives its whole state in one frame (`crdt_open_doc`). Each window that opens a document is a named holder, so a window that opens a note twice holds it once, and a closed window lets go of everything it held (`EditorHost::forget_window`).

Up to 32 documents stay in memory. A document no window holds leaves 30 seconds after its last holder let go, and the host sweeps for those every 15 seconds. A held document is never evicted, so more than 32 open notes stay in memory. Electron kept up to 32 unheld documents with no timer. Here, coming back to a note replays its log from SQLite, which costs a read instead of memory.

A log that does not replay leaves the document `Unreadable`. The window gets an error, never a half-built document, and the core does not try the same log again on every request.

### A window edit

`Editor::apply_update` takes one Yjs update from a window:

1. It applies the update to the resident document first. An update `yrs` refuses writes nothing. An update that changes nothing, such as a resend, is not stored, queued or sent on.
2. It writes the update row and its outbox row in one transaction. A local-only note gets the update row and no outbox row. The bytes are stored exactly as the window sent them (protocol chapter 12 §12.5.0).
3. Only after the commit does it hand the update to the listeners. When the rows or the commit fail, it drops the resident document, and the next access replays it from the log. A document in memory therefore never holds an edit the log does not.

The host then schedules the note's write-back, which writes the file once the note is quiet.

**Read-only notes take no window edit.** The open's answer says why a document is read-only: the note or a folder above it is locked, the file is large-file class, the file is in an excluded folder, or the vault's database opened read-only. `apply_update` checks again under the writer and refuses before it applies, stores, queues or sends anything.

### Fan-out and origins

Every update reaches each listener with its origin (`crates/memry-core/src/crdt/body_writes.rs`):

| Origin     | Byte | Written by                                        |
| ---------- | ---- | ------------------------------------------------- |
| `Local`    | 0    | a window's edit; it names the window that sent it |
| `Remote`   | 1    | a merge from the server                           |
| `External` | 2    | an edit to the vault file made outside the app    |
| `System`   | 3    | the app itself: a command, a repair, a restore    |

`EditorHost` sends each update to every window that has the document open, except the window that sent it. A channel message is the origin byte followed by the update bytes (`editor/mod.rs`). The renderer applies every origin as `'remote'`, so its provider never sends an update back. Byte 4 alone means the document was purged by a delete; the window drops its copy and opens the document again. Bytes 5 and 6 are the typing barrier, described in [Vault Files (Tauri)](/architecture/vault-files#the-consumer).

Every other writer of a body log reaches the open documents too: a sync merge, an outside edit fed from the file, a note or journal command, a version restore. The editor observes its vault's database. After any write that touched the log of a document in memory, it reads back the rows that write committed, applies them, and passes each one that added something to the listeners with the writer's origin (`api/editor/catch_up.rs`). A write that rolled back adds nothing.

A window subscribes before the core opens the document for it. An update committed while the open runs then arrives either in the state the window receives or on its channel. Yjs ignores the copy it gets twice. The renderer's sync step 1 after the open closes the same gap a second way.

### Offsets count UTF-8 bytes

Every index a core document takes or returns counts text in UTF-8 bytes (`OFFSET_KIND` in `crates/memry-core/src/crdt/registry.rs`, #3601). Block edits, the tag rename and the writing-tools sentinel removal all count bytes, as does the iOS `BlockEdit` range. #4194 made every index write agree on this for non-ASCII text, with the cases in `crates/memry-core/tests/offset_kind.rs`.

The offset kind never reaches the wire: an update encodes item clocks in UTF-16 whatever the document counts in, so Electron and the Rust core exchange the same updates. `StickyIndex` mixes the two units on non-ASCII text, so writing-tools anchors resolve on a UTF-16 copy of the text instead.

### Seeding, compaction and quit

The vault consumer seeds a new note's body from its file. The open's answer carries `needsSeed` when a document's body is still empty and no server body is owed. A note that is owed its server body is never seeded from the file, because a seed shares no Yjs items with that body and the merge would hold both (#2536). The renderer does not bind an editor to such a document. It keeps the editor on the note's markdown, and the first save seeds the document.

The host compacts logs every 60 seconds (`editor/compaction.rs`). A document whose log grew by 512 KiB since its last compaction is folded. The fold rewrites the log, never a window's copy, so an open window keeps typing through it and receives nothing.

On quit, `flush-writebacks` writes every waiting note to its file, and `close-snapshots` then keeps the file of every note a window still holds as a `close` version. See [Quit and Shutdown](/architecture/shutdown).

### Versions

A version is a whole note file kept in the `note_snapshots` table of `data.db`. Versions never sync. One function writes them, `keep` in `crates/memry-core/src/domain/note_snapshots.rs`, with these rules:

- **Deduplicated by hash.** A text the note already holds as a version is not kept twice. The existing version is moved up to the newest instead, so a text that comes back is not the next one pruned. Electron left it where it was.
- **5 minutes between automatic versions.** An `auto` or `timer` version is skipped when the note's last version is less than 5 minutes old.
- **Significant means 10 words or bytes the app did not write.** A replaced body that the app wrote is kept when the word count moved by 10 or more (`is_significant`). Bytes the app did not write, such as an outside edit or a peer's merge the file never held, are always kept.
- **50 per note.** Each kept version prunes the note to 50, oldest first, never the version just kept. A version kept because the app wrote over outside bytes (`OutsideWrite`, stored as `significant`) prunes only `significant` versions (#4195). A tool that rewrites a locked note's file in a loop therefore rotates the significant versions and never pushes out a `close`, `manual`, `auto` or `timer` one, even when that leaves the note at 51. Electron pruned the oldest of any reason.
- **Dated never behind the newest.** A version is dated now, or just after the note's newest version when the clock is behind it, so the version just kept is always the newest.

The callers decide when a version is kept:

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

The `auto`, `timer` and `manual` reasons are kept for files written by other builds; the Tauri app writes none of them.

**Restore** (`notes_restore_version`) replaces the note's body with the version's body in the note's write turn. It keeps the file it replaces as the newest version first, and the feed keeps the document's body when that body is ahead of the file, so the text the user had can be restored in turn. Windows receive the restored body as a `System` update. The note's frontmatter stays as it is, because it carries the note's id, tags and properties, which change only through their own edits. Electron wrote the version's whole file, frontmatter included. A locked note refuses the restore.

### Outside writers in the middle of a save

An editor that saves in place truncates the file, then writes it. Two guards keep its text when the app's own write lands in between.

**An emptied file waits 2 seconds.** A note file that reads empty over a row that names other bytes, and that the app did not write, is not taken as the note's new body until it has stayed empty for 2 seconds (`EMPTIED_SETTLE` in `vault/consumer/body.rs`). A writer's truncate and its write are moments apart, so the refilled file arrives first and is fed as one outside edit. A save that meets the empty file in the meantime goes into the document, but its file write is refused, so the app never renames over the writer's file (#4281).

**Late writes are kept as versions.** A writer that stalled longer still holds the file the app's atomic rename took off its path, and on Unix its writes land in that file, which no path names any more. When a write replaces a file the app did not write, and that file was modified within the last 10 seconds, the app keeps the replaced file open for 10 seconds and keeps each text the writer puts in it as a version (`vault/late_writes.rs`). The app's text stays on disk. At most 32 files are watched at once.

The replaced file is held open only on local volumes whose type is known to keep an open file across a rename: APFS, HFS+, exFAT and FAT on macOS, and ext2/3/4, btrfs, XFS, tmpfs, F2FS, ZFS, bcachefs and overlayfs on Linux. Windows and network volumes are never held, because a rename over an open file can fail there (Windows, SMB) or leave a `.nfs*` file in the vault (NFS). Text a writer adds after its vault closed is not kept, and the close logs it.

### Locks

A lock is a row in the `vault_locks` table of `data.db` (migration 24, `crates/memry-core/src/domain/vault_locks.rs`). A note lock is keyed by note id, so it follows the note through a rename. A folder lock is keyed by the folder's vault-relative path and covers everything under it. Two device-local tables sit beside it and never sync: `vault_lock_baselines` (the locked text of each locked markdown note) and `vault_lock_file_modes` (each locked file's permission bits before the lock). Lock rows get no outbox row yet; the Tauri app keeps locks on the device.

The core refuses body and record edits to a locked note, such as a window's update and the note commands, and the app edit refuses a restore. `crates/memry-desktop/src/locks/` refuses what moves, creates or removes files, before anything is written, with the fixed texts "The owner made this note read-only." and "The owner made this folder read-only.".

On disk, locking records a file's permission bits and clears its write bits; on Windows it sets the read-only attribute (`locks/mode.rs`). The record names one file by its identity: the inode on Unix or the file index on Windows, plus the birth time. A file replaced from outside therefore gets its own bits back on unlock, never more than it had. Every vault open brings the disk in line with the locks (`locks/reconcile.rs`).

**An outside edit to a locked note is reverted and kept.** The consumer asks `Locks::restore` (`locks/restore.rs`) before it feeds an outside edit of a note or deletes the note of a removed file. For a locked note whose file no longer holds its baseline:

1. The changed text is kept as an `OutsideWrite` version.
2. The baseline is written back over exactly the bytes just kept, or into the path while it is free when the file was removed. A newer outside edit is the watcher's next report, and is kept before it is written over.
3. The window shows a toast, "“{title}” is locked, so its outside edit was undone", from the `VaultLocksExternalEditRestored` event.

Nothing reaches the document, the record or other devices. When the version cannot be kept, the file is left as it is, nothing is fed, and the consumer tries again later; Electron fed the change in that case. Changes made while the app was closed take the same path: the watcher's first rescan reports removals, and the open walk reports edits. The app's own writes to a locked file go through `Locks::write_through`, which records what it wrote as the new baseline, so they are never reverted.

## The Rust markdown converter

The Electron app converts markdown with BlockNote on a server-side DOM. The Tauri desktop app has no JavaScript in its backend, so `crates/memry-core/src/markdown/` ports that converter to Rust behind the cargo feature `markdown`. Desktop turns the feature on; the iOS build keeps it off and links none of it. The TypeScript converter stays in `apps/desktop` until the Electron app is removed, and it is the oracle the port is measured against.

The port is proven, not trusted. The `markdown-convert` vector class in `packages/contracts/test-vectors/markdown-convert/` is generated by running the Electron converter in place (`apps/desktop/scripts/markdown-oracle`), and the Rust tests in `crates/memry-core/tests/markdown_*_vectors.rs` must reproduce every case byte for byte. A change to the converter in either language that moves an output fails one side until the vectors and the other side follow.

What the port covers today:

- **Frontmatter** (`markdown::frontmatter`): the byte-exact split of a note into its frontmatter block and body, reading and writing notes, and the YAML bytes of an edited block. The edited path matches gray-matter 4.0.3 over js-yaml 3.15.1 for every value a vault produces: plain, single-quoted, double-quoted and folded scalars at 80 columns, dates written as ISO timestamps, keys in JavaScript object order (integer-like keys first), and shared nodes written as `&ref_0` and `*ref_0`. An unedited block is always re-emitted verbatim, so only an edit can respell it.
- **Large-file class** (`markdown::shared::markdown_class`): a file above 1 MB, or with a blank-line-free run above 128 KB, is not an editable note.
- **ProseMirror model** (`markdown::pm`): `Node`, `Fragment` and `Mark` with the checked constructors of `prosemirror-model`, the 36 node types and 8 mark types of the memry schema as a static table (`pm/specs.rs`, held equal to the TypeScript schema by the `pm-schema` vectors), and content expressions compiled to the same automaton, so `fillBefore` and `findWrapping` pick the same nodes.
- **Fragment conversion** (`markdown::yxml`): a Yjs fragment read into a ProseMirror document and written back with y-prosemirror 1.3.7 behavior. An element the schema cannot build is dropped with everything under it, and a parent left with invalid content is dropped in turn, exactly as y-prosemirror would delete them. The read only reports the removals and never changes the document, so callers keep reading from a detached copy.

- **BlockNote parse path** (`markdown::bn`): `markdownToHtml` (BlockNote's hand-written markdown parser, one scanner per JavaScript regular expression), an arena DOM filled by html5ever (the TypeScript path uses jsdom, also a WHATWG parser), `nestedListsToBlockNoteStructure` and whitespace normalisation, ProseMirror's `DOMParser` with the memry schema's 69 tag rules and 6 style rules, and `nodeToBlock`. The proof is `md-to-html.json`, `html-to-blocks.json` and `parse.json`.
- **Memry layers** (`markdown::shared`, `markdown::schema`, `markdown::convert`): the text layers (blank-line gaps, HTML comment tokens, hard breaks, nesting markers, link references, token, destination and cell-code masks), the marker layers (sidecar markers, block and table colors, inline color spans, task and plain checkboxes, Obsidian task fields, link cards), the block layers (callout types, math, toggles, columns, file, YouTube, bookmark and whiteboard markers, structured quotes), CriticMarkup and writing tools markers, and `prepare_fragment_seed`, which composes them over BlockNote's parse exactly as `prepareFragmentSeed` does. Offsets in CriticMarkup marks stay UTF-16 code units, as in the TypeScript. Claiming a callout or a structured quote re-serializes the parsed body, so every `memry-parse.json` case runs through the block serializer and is compared. The proof is `memry-parse.json` and the `layer-*.json` files.
- **Block serializer** (`markdown::bn::export`, `markdown::bn::html_to_md`, `markdown::schema::{emphasis_runs, html_comment}`, `markdown::convert::serialize`): `serialize_blocks` is `serializeBlocks` of the Electron converter: plain-checkbox and inline color tokens, HTML comment and emphasis tokens, BlockNote's external HTML exporter over the memry server specs, `htmlToMarkdown` over the arena DOM, `normalizeSerializedMarkdown`. The exporter builds only the structure and attributes `htmlToMarkdown` reads, and the HTML string is parsed again with html5ever as in the TypeScript. A table cell goes through ProseMirror's `serializeFragment`, which keeps a mark open across neighbours. A block the schema lacks, a table without rows and a date mention that `btoa` cannot encode return an error, as the TypeScript throws (the caller keeps the file). The proof is `serialize.json`.

- **Y.Doc half** (`markdown::convert::{api, apply, canonical, preserve, restore, roots, writing, writing_seed, note_body}`, `markdown::shared::markdown_source`, `markdown::bn::block_to_node`): `Converter` seeds a document from markdown (`seed_body`, `replace_body`), reads it back as markdown (`doc_to_markdown`, `doc_to_canonical_markdown`, `serialize_note_body`), as blocks, and reports the nodes the schema cannot build. A write-back restores the user's source spelling by a three-way merge against the preserved source record (Myers diff, 2000 edit budget), then the file's own spelling, and falls back to house style when neither is provable. Every entry catches panics and answers `None`, so the caller keeps the file; serialization reads a detached copy of the document, never the live one. Writing tools anchors resolve on a UTF-16 copy, because `StickyIndex` mixes bytes and UTF-16 units on a non-ASCII run in a document that counts bytes. The proof is `seed-doc.json`, `roundtrip.json`, `blocks.json`, `serialize-doc.json` and `replace-body.json`.

Beyond the vectors, the converter is checked on inputs nobody wrote:

- `markdown_proptest.rs` generates markdown from the grammar on every test run and asserts that nothing panics, that output stays within eight times its input, and that house style is a fixed point (after one pass, reading it back writes it unchanged). The TypeScript is not a fixed point for a quote or a math fence inside a list item, so the generator keeps those at the top level; the differential run covers them against the oracle.
- `markdown_differential.rs` (ignored, nightly in `markdown-fuzz.yml`) mutates the vector inputs, 20000 per run, runs both converters and compares them as `roundtrip.json` does. A mismatch is minimised and written to `crates/target/markdown-fuzz/`; the fix adds the input to `cases-parse.ts` and regenerates the class.
- `markdown_corpus.rs` (ignored) compares hashes of the converted bodies of whole vaults against the oracle (`corpus.oracle.ts`): the synthetic vault built from the repo's seed builders, the sandbox vault, and, with Kaan's consent, a real one. Failures print the path hash and the field, never note text.
- `markdown_fail_closed.rs` pins what the write path does with a document the converter cannot represent. `crates/memry-core/fuzz` holds two cargo-fuzz targets (`convert_roundtrip`, `frontmatter_split`; nightly toolchain, run by the same workflow).
- `markdown_perf.rs` (ignored, release build) prints p50 and p95 of `doc_to_markdown` and `prepare_seed` against the budget of the issue.

## Files Worth Knowing

```
apps/desktop/src/main/sync/
├─ crdt-store-path.ts       # per-vault store path + legacy-store migration
├─ crdt-legacy-partition.ts # sets aside inherited docs no vault can claim
├─ note-body-outbox.ts      # durable CRDT body outbox (note_body rows)
├─ note-body-apply.ts       # lands change-feed bodies in the CRDT store
├─ engine/note-body-feed.ts # fetches and verifies a page's noteBodies
├─ crdt-snapshot-push.ts    # snapshot vs update route, coversThrough, 409 handling
├─ crdt-store-epoch.ts      # withholds claims for a store whose epoch differs from the data DB's
└─ engine.ts                # ordering: pull → seed → per-batch push

apps/desktop/src/renderer/src/sync/
├─ yjs-ipc-provider.ts      # renderer-side Y.Doc proxy
└─ use-yjs-collaboration.ts # editor hook
```

## Writing-tools side data

Alternatives, ghosted ranges and the overflow list live in three top-level `Y.Array`s on the
note doc (`writingAlternatives`, `writingGhosts`, `writingOverflow`), not as editor marks.
The main process builds its own ProseMirror schema, and y-prosemirror deletes marks a schema
cannot build, so a new mark would be lost the first time main or an older build wrote the
fragment. Side arrays sync through the normal CRDT pipeline and older builds ignore them.

Ranges are stored as `Y.RelativePosition` pairs against the fragment: the start on the first
character, the end on the last character with `assoc: -1`. Deleting the whole range collapses
it and the record stops resolving instead of attaching to neighbouring text. Records are
normalized on read, and a rewrite overlays known fields onto the stored object, so fields
added by a newer build survive.

The arrays are the live copy; the markdown file is the source of truth. The write-back
puts each range into the body as a pair of comments around its text, and the rest into the
`writing` frontmatter key:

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

The text between the markers is always the version on show, so the file reads as plain
prose anywhere. Markers never reach the markdown parser: `prepareFragmentSeed` swaps each
pair for private-use sentinel characters, which ride the parse into the fragment's text,
where `applyWritingSeed` reads them off as anchors and deletes them. The write-back does the
reverse on a detached snapshot (`insertWritingSentinels`), so a range lands on whatever
markdown character its anchor became. Format and codec: `packages/shared/src/writing-tools/
markdown.ts`; Yjs side: `apps/desktop/src/main/sync/writing-markdown.ts`.

- Every markdown → fragment door re-seeds the records: first open, an external edit, a
  version restore, a rename rewrite. Callers that read the whole file pass its `writing`
  frontmatter; one with only a body (template apply, an agent edit) keeps the versions and
  overflow the doc already has.
- A marker with no partner is dropped and its text kept. A range that cuts into a
  CriticMarkup range is widened to cover it, so no comment ends up inside `{++…++}`.
- A doc with alternatives or ghosts writes house style, as one with CriticMarkup does.
- The file holds overflow items as plain text. An item whose text is unchanged keeps the
  formatted copy (`html`) the doc has for it; one edited in the file comes back as text.
