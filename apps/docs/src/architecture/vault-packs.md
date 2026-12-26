# Vault Packs

A pack is an immutable byte container holding many already-encrypted blobs plus a trailing index.
It exists for one reason: a fresh device establishing every note body used to spend two
`crdt_pull` GETs per note — one baseline, one incrementals page — against a 600/min bucket, so a
cold vault's first sync was dominated by small-object round trips rather than by bytes. A
`crdt_snapshot` pack carries hundreds of those baselines in one transfer, and the CRDT sweep that
follows finds those notes already seeded and issues zero `GET /sync/crdt/snapshot/:noteId` for
them.

Packs are written by the sync server (`apps/sync-server/src/services/pack-compaction.ts`) and read
by the Rust core (`crates/memry-core/src/sync/pack_bootstrap/`), which the Tauri app and the iPhone
app run. The server writes the layout in `packages/contracts/src/pack-format.ts`. The Rust reader
parses it in `crates/memry-core/src/protocol/pack.rs`, as `docs/protocol/08-pack-container.md`
specifies, and `packages/contracts/test-vectors/pack-container.json` pins both sides to the same
bytes.

## Packs Are a Derived Cache

This is the load-bearing property of the whole pipeline, and every other rule below follows from
it: **individual blobs remain the source of truth.** Compaction deletes nothing, invalidates
nothing, rewrites nothing, and is never charged against quota. A pack that is corrupt, missing,
stale, unreachable or simply never built costs a client one fallback branch — the item-granular
endpoints it would have used anyway.

The server never decrypts anything it packs. Payload bytes are copied verbatim from their source
R2 objects: for `crdt_snapshot`, the exact encrypted body a snapshot push stored. The server can
concatenate ciphertext and hash it; it cannot read a byte of it.

Replaced and deleted items are simply dead bytes inside old packs. A pack is written once and
never modified. The one exception is deleting a note or journal: the server then drops the whole
set of `crdt_snapshot` packs for the vault and rebuilds it (see below).

## `MPAK` v1 Layout

All integers are big-endian. Header 8 bytes, footer `PACK_FOOTER_SIZE` = 53 bytes.

| Region             | Bytes                | Contents                                                                              |
| ------------------ | -------------------- | ------------------------------------------------------------------------------------- |
| **Header**         | 8                    | magic `MPAK` (4) · version uint8 · reserved (0) · flags uint16 (0 today)              |
| **Payload region** | sum of entry lengths | Opaque ciphertext, concatenated in index order, no padding or separators              |
| **Index block**    | `entryCount` records | One record per written entry, in the order their payloads appear                      |
| **Footer**         | 53                   | payload sha256 (32) · entryCount uint64 · indexOffset uint64 · `MPAK` · version uint8 |

One index record:

| Field          | Width          | Meaning                                                                               |
| -------------- | -------------- | ------------------------------------------------------------------------------------- |
| `kind`         | uint8          | `PackKindCode` — `record` 0, `crdt_snapshot` 1, `crdt_update` 2                       |
| `idLen`+id     | uint16 + bytes | UTF-8 identity a client matches on: `type:id` for records, the note id for CRDT kinds |
| `keyLen`+key   | uint16 + bytes | The source R2 key — provenance, and the per-item fallback address                     |
| `sortKey`      | int64          | `server_cursor` for records and updates; `created_at` epoch seconds for snapshots     |
| `metaLen`+meta | uint16 + bytes | UTF-8 JSON, or empty. Per kind: see [entry meta](#entry-meta-per-kind)                |
| `offset`       | uint64         | Entry start **within the payload region** (add the 8-byte header for a file offset)   |
| `length`       | uint64         | Entry byte length                                                                     |
| `sha256`       | 32             | Digest of this entry's payload bytes                                                  |

Two digests, at two granularities, on purpose. The footer's covers the whole payload region and is
the cheap "is this file intact" check; each entry's covers only that entry's slice, so a streaming
reader can verify one item at a time without holding the file, and a single bad entry can be
discarded without discarding the pack.

The footer is at a fixed offset from the end, so a reader probes the tail first — magic and version
before any hashing — and rejects a foreign or future format outright. The header magic is checked
too: both ends carry it so a truncated-then-appended file cannot pass as valid.

### Reader memory bounds are in the format, not in a comment

A streaming reader sizes two allocations from fields it read out of the pack itself: the index
block from the footer's `indexOffset`, and one entry's slice from that entry's `length`. Both are
corruption- or attacker-controlled — a single flipped byte in an 8-byte `indexOffset` still points
inside the file, which would turn "read the index block" into "read the whole pack into one
buffer", the exact property the streaming reader exists to guarantee it never does.

`PACK_MAX_ENTRIES` (4096), `PACK_MAX_INDEX_ENTRY_BYTES` (4096) and the derived
`PACK_MAX_INDEX_BYTES` are therefore part of the contract rather than a deployment tuning knob.
They are sized against the format: a realistic index record (a `type:uuid` identity, an R2 key and
a freshness token) is roughly 230 bytes, and the server packs at most 256 items per pack.

## Compaction

Compaction is triggered two ways, both of which converge on the same idempotent core:

- **Queue nudge.** `POST /sync/push` and `POST /sync/crdt/snapshot` enqueue one message per
  request (not per item) onto `PACK_QUEUE` after their own commit has settled, through
  `waitUntil`. A failed enqueue can therefore never fail an already-committed push. The consumer
  runs one message per invocation (`max_batch_size = 1`, `max_concurrency = 1`, `max_retries = 3`).
- **Queue backpressure.** Queues answers a burst with `Too Many Requests`. The producer retries the
  send twice with full jitter (`ENQUEUE_RETRY_DELAYS_MS`, 200 ms upper bound), then gives up with a
  typed `PACK_ENQUEUE_RATE_LIMITED` 429. That is an expected condition, not a defect: the vault's
  rows still sit above its watermark, so the cron backfill re-drives it. Telemetry records it as a
  handled warning rather than an unhandled 500, so it stays visible without reading as an outage.
  Any enqueue failure that is not backpressure still surfaces as a genuine unhandled error.
- **Cron backfill.** The 6-hourly sweep builds nothing itself (#5278). It enqueues one backfill
  message per vault and kind with work on its own queue (`PACK_BACKFILL_QUEUE`,
  `memry-pack-backfill-<env>`), so nudges and the purge's delayed retry never wait behind it. Each
  source (the kinds above their bound, and each kind's build backlog, oldest first) gets at most
  `BACKFILL_MESSAGES_PER_SOURCE` = 25 messages, 100 per tick, so no kind starves another. Each
  message runs in its own consumer invocation, rolls up and builds within 900 subrequests (3 builds
  or 12 rollups), and re-enqueues itself `BACKFILL_HOP_DELAY_SECONDS` = 10 s later, at most
  `BACKFILL_MAX_HOPS` = 64 messages per chain. Only a build that cannot list now ends the chain
  (`PackBuildResult.reason` below the fill, at the listing cap, or held on a collision); a window
  of holes or a lost race does not. A vault's backlog drains minutes after a tick instead of 3
  packs per tick across all vaults, and a dropped or bounded chain resumes on the next tick from
  the watermark. The two consumers may run one message each for a vault at once; the build's
  watermark compare-and-swap and the rollup's guarded swap keep them from listing a range twice.

An absent `PACK_QUEUE` binding makes `enqueuePackCompaction` a no-op, which is how local dev
without Queues keeps working: compaction is an optimisation, never a correctness requirement.

### Selection and the watermark

`pack_watermarks` holds one composite marker per `(user, vault, kind)`: everything strictly below
`(last_sort_value, last_sort_tiebreak)` is packed or deliberately skipped. The comparison is a
row-value comparison, not a bare `>` on the sort value, because `crdt_snapshot` orders on
`created_at` **seconds**, which tie heavily; the tiebreak (`note_id`) is what makes progress exact
instead of skipping or looping on a tie group.

Selection takes up to `PACK_MAX_ITEMS` = 256 rows ascending and stops before the projected payload
crosses `PACK_TARGET_BYTES` = 24 MB. The target is set by the Workers isolate's 128 MB memory cap:
assembly holds one contiguous buffer for the whole file plus one transient source blob while it is
copied in, so 24 MB keeps peak at roughly 24 MB + ≤8 MB + baseline. `PACK_HARD_MAX_BYTES` = 32 MB
remains as a documented guard so the target cannot be raised back into isolate-unsafe territory
without confronting it.

Selection leaves out the snapshot of a note id whose `note` and `journal` rows in `sync_items` are
all tombstones. A delete purges the note's `crdt_snapshots` row (#2986), but tombstones from before
that purge, and pushes whose purge failed, keep the row until the cleanup sweep. A fresh device applies packs
before the pull that delivers the tombstone, so a packed body of a deleted note reaches the device
as if it were live. A note id with any live `note` or `journal` row still packs, and so does one
with no row yet, because a snapshot can land before its record. Dead rows stay in the scan and are
skipped like oversized rows, so the watermark moves past a tail of them. If the filter ran in SQL,
such a vault would scan nothing, stay first in the oldest-first backfill list, and take a message
of each tick's fan-out. The filter only covers packs built after the delete.

A pack built before the delete is immutable and still carries the body. A deleted id can come back:
a journal day is always `j<date>`. If that pack survived, a fresh device would apply the deleted
body to the re-created day. So when the server purges a deleted note's body
(`services/document-body-purge.ts`, protocol chapter 07 §7.15 and chapter 08 §8.13), it takes
every snapshot and update pack that holds the note out of the listing and rewrites each without it
(`services/pack-purge-rewrite.ts`). Every body pack row records the note and journal ids it holds
in `pack_index.documents` (migration 0024), and the purge reads that column, so it finds the
note's older revisions in any pack built before its last snapshot write and leaves every other
pack alone. A body kind that still lists a pack built before migration 0024, whose `documents` is
NULL, is dropped whole and its watermark reset instead, as every purge did before; the rebuild
records `documents`, so the next purge is scoped. A rewrite that loses its commit twice resets the
kind the same way. So does one that cannot read its pack, unless another pass has already finished
that rewrite, which leaves nothing to redo. Until a rewrite commits, a fresh device fetches the
other bodies of that pack item by item. A compaction run that selected the old snapshot before the
purge cannot publish it: it inserts the `pack_index` row and advances the watermark in one batch,
guarded on every packed snapshot row still existing with the packed blob and its note not dead.
If the guard fails, it deletes the pack object and the next run reselects.

A journal day re-created on a build before #5351 (core) or #5358 (desktop) shows the other side
of the purge. That build wrote the new text on top of the deleted body, so after the purge the
server holds only the new updates, and a fresh device holds them pending and shows the day empty.
The author device still has the deleted body, so it repairs the day once
(`apps/desktop/src/main/sync/revive-heal.ts`, `crates/memry-core/src/sync/revive_heal.rs`). For
each live note or journal day it once deleted, it reads the server body into a scratch document.
When that body is pending and the device's own state completes it, the device pushes its full
state as one update. The day then reads on every device, and the deleted text comes back beside
the new text. That is a known limitation: the alternative loses the new text.

Rows larger than `MAX_PACKED_ITEM_BYTES` = 8 MB are excluded from packs permanently and stay on the
item-granular tail. The largest legal record payload is roughly 7 MB of JSON text (a 5 MB decoded
payload inflated by base64 and the envelope) and snapshots cap at 5 MB, so this excludes anything
near the bound: one item can never dominate a pack, and memory during the bounded-concurrency fetch
stays predictable.

### Retry safety

At-least-once queue delivery means every step has to tolerate re-running:

1. Selection reads the watermark, so a crash re-selects the same range.
2. The pack object key is unique per build: it ends in the build's `pack_index` id, so no build
   writes a key another build wrote, and a purge that deletes a dropped pack's object can never
   delete a rebuild of the same range.
3. `pack_index` carries `UNIQUE (user_id, vault_id, item_kind, min_cursor)`, so only one listed
   pack can start at a given `min_cursor`. A snapshot range whose first row shares the second of a
   listed pack (a tie group larger than one build) rolls that pack and its new rows into one pack,
   taking only the new rows that fit beside it (`readCollidingPack` in `services/pack-rollup.ts`).
   When none fit or the listed pack cannot be read, a record or update build lists nothing, holds
   the watermark and logs at error level, because those kinds sort on the unique `server_cursor` and
   only a foreign row collides (#5229). A snapshot build lists the rest of that second in a pack of
   its own at the highest free `min_cursor` below it (`snapshotSlot`), logged at warning level, so a
   tie group of any size is packed and the colliding pack is not downloaded again (#5310). Readers
   never read `minCursor`, and a snapshot pack is a cache, so its range only has to bound its
   entries. Such a pack holds that one second, and a rollup never ends a run at a pack that a later
   pack starts inside, because the swap guard would refuse it.
4. The order is **object → one D1 batch**: `storage.put(packKey, built.bytes)`, then one batch that
   inserts the `pack_index` row and moves the watermark only if that row was inserted. A crash
   between the PUT and the batch leaves an orphan pack object — harmless invisible bytes, since only
   a `pack_index` row makes a pack listable. When the batch does not list the row (a lost watermark,
   a purge, the listing cap), the same batch records the object in `pack_replaced_objects`, due at
   once, and the build deletes it. A failed delete is retried by the next deletion pass instead of
   waiting for the orphan sweep. A rollup that loses its index swap does the same. When the batch
   throws, the writer records the object the same way, best effort, and does not delete it: a batch
   can commit and lose its response, and that commit can land after any read the writer makes. The
   deletion pass deletes it later, only while no row lists its key (`listingBatch` in
   `services/pack-replaced-objects.ts`). The pass reads `pack_index` again right before the R2
   delete, so a late commit that lands after its first read keeps its object. A commit that lands
   after that second read, before or after the delete, still loses it: the row stays listed with
   no object, a reader meets a 404 and takes that range from the item routes as a gap, and a rollup
   cannot read the pack, so it skips it and leaves it listed (protocol 08 §8.12, §8.14).

A build that crashed in the PUT-to-row window leaves an object no row points at, and the retry
writes a new key, so that object is never listed. The 6-hourly cleanup cron deletes it
(`cleanupOrphanedPackObjects` in `services/cleanup.ts`): it lists the `packs/` prefix of every vault
that has a `pack_index` or `pack_watermarks` row, and deletes an object only when it is older than
an hour and no `pack_index` or `pack_replaced_objects` row has its key, rechecked in D1 right
before the delete. The hour keeps
it clear of a build still committing. It reads five list pages of 90 objects per tick and resumes
from `pack_orphan_sweep` (migration 0022) on the next. The key is
`<userId>/vaults/<vaultId>/packs/<kind>/<minSortValue>_<maxSortValue>_<packId>.pack`, `packId`
being the build's `pack_index` id. The vault prefix is deliberate, so vault deletion's prefix purge
reaches these objects too.

### Holes

A slot in the selection whose bytes cannot be used is a **hole**: it is skipped, and it produces no
index record at all. Four conditions make a hole. What a hole means to a client depends on the
kind. A record row the writer cannot pack is omitted, the record range still spans it, and the
cursor-exact manifest reconcile (chapter 08 §8.10) pulls it. A lost snapshot ends a body range
only while its row still points at the key that 404'd; a row replaced since then sits at a higher
cursor.

| Condition                     | Why it is a hole rather than a failure                                                                                                                                                                                                                                                                                                           |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Source blob returns null      | Replaced or deleted between selection and fetch, or a dangling row. Not an error — the pack is a cache of a moving target.                                                                                                                                                                                                                       |
| Zero-length blob              | Real ciphertext is never empty (XChaCha20 always carries a MAC), but an aborted write can leave a 0-byte object, and a row declaring `size_bytes` 0 slips past the drift check below (`0 === 0`). The writer rejects an empty entry, and that throw would escape before the watermark moved — so the range would re-select and re-throw forever. |
| Declared-vs-actual size drift | The blob was replaced under a stable key after selection sized the buffer. Copying it would overrun or misalign the layout.                                                                                                                                                                                                                      |
| Record payload hash mismatch  | A record's bytes do not hash to the `content_hash` of the row its meta came from, so meta and payload would be two versions. A push that replaced the row moved it to a higher cursor, where the tail serves it.                                                                                                                                 |

Holes are skipped through `skipEntry`, never a bare `continue`: the writer claims slots in strict
plan order, so an unclaimed slot makes the next `writeEntry` throw and abort the whole range before
the watermark moves. A window where _every_ candidate turned out to be a hole writes no pack and
still advances the watermark, so it cannot loop.

### `PACKED_KINDS` is `['crdt_snapshot', 'record', 'crdt_update']`

A record entry carries the pull item's signature, signer device id, operation, `deletedAt` and
clock as its meta, so a client verifies it exactly as an item from `POST /sync/pull`. The meta
comes from `recordMetaFromColumns` in `services/sync.ts`, the function the pull builds its items
from, and the selection query reads it in the same row read as `blob_key` and `content_hash`.
Tombstones are packed while their payload exists.

The writer leaves out a row that the pull would not serve as an item, or that no reader accepts: a
purged tombstone (`blob_key` empty), an unknown type, a row without signer metadata or with a
corrupt clock, and a row whose index record would exceed `PACK_MAX_INDEX_ENTRY_BYTES`. The
watermark still moves past them.

Each queue message builds one pack per kind, about 542 subrequests together, and a large vault
builds across invocations from its watermarks. The Rust core reads packs on first sync (#5320,
`crates/memry-core/src/sync/pack_bootstrap/`).

An update entry is one `crdt_updates` row: the document id as identity, empty `keyBytes`,
`server_cursor` as sort key and watermark, and `{sequenceNum, signerDeviceId, createdAt}` as meta.
Its payload is `update_data`, read from D1 in windows of about 4 MB, so an update build makes no R2
GET per entry and takes up to `PACK_MAX_ENTRIES` = 4096 rows instead of 256. Rows pruned behind a
snapshot (#2299) or purged with their document no longer exist and are never selected, and a row
with a NULL `server_cursor` (written before migration 0011) stays on the update routes. The commit
is guarded like the snapshot one: every packed update row must still exist and its document must
not be dead, or the pack is discarded and the next run reselects.

Both update routes answer a per-document `floor`, the highest purged sequence number, read in the
same D1 batch as the updates. A reader applies a packed update only above it, so a pack downloaded
before a purge never brings the deleted incarnation back. The purge batch takes every update pack
whose `documents` names the purged document out of the listing for its rewrite, whether or not its
update rows still exist: a snapshot that pruned the packed update rows leaves them only in the
packs. While the vault still lists an update pack built before migration 0024 and the document
has any body row, update or snapshot, the batch drops every update pack and resets the watermark.

A push nudge builds no update pack. A backfill message the cron enqueues builds one under the
minimum fill below.

### Minimum fill, rollup and the pack bound

Each push used to build one pack from whatever sat past the watermark, and nothing merged packs
afterwards. The staging vault `sandboxmobile` listed 230 snapshot packs holding 9,754 entries for
6,484 live snapshots, so at least a third of its packed bytes were dead.

**Minimum fill.** A build of any kind cuts a pack only when the kind holds 256 unpacked rows, its
rows reach 24 MB, or its oldest unpacked row is 24 hours old (`PACK_MIN_FILL_ROWS`,
`PACK_SETTLE_SECONDS`, `services/pack-sizing.ts`). Younger rows stay on the item routes and the
feed. `findBacklogVaults` skips a vault below that fill, so the tick enqueues no message for it.

**The bound.** A vault lists at most `2 * (ceil(entries / 4096) + ceil(bytes / 24 MB)) + 2` packs
of one kind, where `entries` and `bytes` are what its listed packs of that kind hold
(`packCountBound`). For `sandboxmobile`'s snapshots that is `2 * (3 + 1) + 2 = 10`.

**Rollup** (`services/pack-rollup.ts`). While a kind lists more packs than its bound, a rollup takes
the longest run of adjacent packs (ascending `min_cursor`) that fit one pack together: at most 4096
entries, 24 MB and 64 packs. It downloads and verifies them, keeps every entry that is still
current, and writes one new pack under a new key. It drops:

- a record entry whose row moved to a higher cursor or was shed to a marker,
- a snapshot entry whose row now has another blob key or was purged,
- an update entry whose row was pruned or purged.

A deleted document's body rows stay in packs until the purge removes them and rewrites those packs.
An input pack it cannot download or verify is logged by id, left out, and the rollup planned again
over every listed pack of the kind without it, downloading at most 64 packs in all. A run never
spans an unreadable pack, and each one can split a run in two, so a kind lists at most its bound,
plus twice its unreadable listed packs, plus the transient one. An unreadable pack stays listed and
readers treat it as absent and take its range item by item. While the kind is above its bound,
every backfill message's rollup reads it and logs it at error level with its id and kind
(`rollup input pack unreadable`). Within the bound no rollup reads it, so nothing reports it;
detecting and rebuilding it there is #5272.

One D1 batch then records the old objects in `pack_replaced_objects`, deletes the old
`pack_index` rows and inserts the new one. The batch applies only while every old row is still
listed and every kept entry is still current, so a purge, shed or push that landed meanwhile wins
and the rollup records and deletes its own object. The watermark does not move. A record rollup's coverage is
the union of its inputs'; body packs carry no coverage yet.

**Grace period.** An old object stays readable for 600 seconds after its row leaves the listing,
twice the presigned URL lifetime, so a client that listed it before the rollup still downloads it.
`deleteReplacedPackObjects` deletes it after that, at the start and the end of every compaction
message for that vault, so a failing build cannot block it, at the start and the end of every backfill message, and at the start of every backfill tick. The record lives in D1, so a Worker restart does not
lose it, and the orphan sweep leaves every key in that table alone.

**Purge deadline.** A body purge skips the grace for objects that may hold the purged body: its
batch makes the replaced objects of each body kind the note has rows of due at once, and records
each pack it takes out of the listing as a pending rewrite. It then runs up to four rewrites, each
of which makes its old object due, and a deletion pass. Within 900 seconds of the purge the note's
ciphertext is gone from every pack object:

- With at most four rewrites and R2 answering, the purge deletes the old objects before it
  returns.
- Otherwise the purge's caller enqueues a compaction message 660 seconds later. Every compaction
  or backfill message runs four rewrites before its first deletion pass (`withReplacedObjectPasses`
  in `services/pack-message-passes.ts`). A deletion pass that meets a rewrite
  still pending past the 600-second grace resets that kind (drops its packs and sets its watermark
  to 0, so compaction rebuilds it) and deletes the object, so the delayed message finishes the
  rest. A rollup never merges across the range of a pending rewrite.
- That message fails while objects stay due or rewrites pending, so Queues redelivers it up to
  three times with no delay, inside the 240 seconds left.

The deadline is missed when the delayed message is never enqueued or when all four deliveries
fail. A purge that throws after its batch commits still enqueues the delayed message, from a push
or the cleanup; a purge whose batch never commits has not started the deadline, and the cleanup
retries it. The message logs `replaced pack objects still due after the compaction message;
redelivered` (or `backfill message`) at error level. The fallback is the deletion pass at the start of
every 6-hourly backfill tick, which covers every vault, and any later compaction or backfill message
for the vault.

**Record packs** (#5247). A record pack row also records its entries' `type:id` in
`pack_index.documents`. The body purge takes every record pack that names the deleted note or journal
out of the listing and rewrites it the same way. The rewrite keeps only the entries that are still current,
so the tombstone stays and the older versions of the record go. A pack that keeps an entry is listed again
under its old range and coverage (migration 0027 keeps the coverage on the `pack_replaced_objects` row). A
pack that keeps nothing is not listed again: its coverage moves to the neighbouring listed record pack in the
same batch, so the coverage chain never keeps a hole. Its neighbour may itself wait for a rewrite, as when
the first two packs of the chain both held only the deleted note. The pass then runs the first pack's rewrite
again after the others: the second has by then handed its coverage to the third, which takes the first's too.
When no rewrite of the pass can give it a neighbour, the record kind is reset, unless the pass settled a rewrite
and left more for the next pass, which may list that neighbour. Every replaced record object of the
vault is made due at once, so the same 900-second deadline holds. The tombstone shed
(`cleanupExpiredTombstones`) does the same before it turns a tombstone into a marker. It takes the record
packs holding the item out of the listing and enqueues a compaction message to rewrite them, and that
rewrite also drops the entries of tombstones past retention. It sheds the row in a later tick, once its vault
has no pending record rewrite, no due record object left and no record object replaced within the grace.
A vault that still lists a record pack built before this change (`documents` NULL) resets the record kind
instead, and compaction rebuilds it from rows.

The 6-hourly cleanup purges at most five vaults per tick, about 41 subrequests.

**Where it runs.** Every compaction message rolls up each kind once before building, which is what
makes room in a vault at the 999-pack cap, and once more after a build that listed a pack, so the
message ends at or under the bound. Builds take the watermark with a compare-and-swap, so the nudge consumer and
the backfill consumer never both list one window. Every backfill tick enqueues each kind above
its bound, and a backfill message rolls the kind up before each build, so a vault that stopped
pushing still drains. A message that spends its budget on its last build has none left to roll up,
so a kind may list one pack above its bound until the chain's next message or the next tick.

**Observability.** Each rollup logs `pack rollup` with `packsBefore`, `packsAfter`, `bound`,
`inputs`, `entriesIn`, `entriesKept` and `deadRatio`. For one vault, this D1 query gives packs and
entries per kind:

```sql
SELECT item_kind, COUNT(*) AS packs, SUM(item_count) AS entries, SUM(byte_size) AS bytes
FROM pack_index WHERE vault_id = ? GROUP BY item_kind;
```

### Entry meta per kind

Chapter 08 §8.4 of `docs/protocol` is normative; this is the summary.

| Kind            | `metaBytes`                                                                                                                  |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `record`        | `RecordPackEntryMetaSchema`: the `/sync/pull` item without `id`, `type` and `blob`. Meta plus payload rebuild the pull item. |
| `crdt_snapshot` | `{sequenceNum, revision}`                                                                                                    |
| `crdt_update`   | `CrdtUpdatePackEntryMetaSchema`: `{sequenceNum, signerDeviceId, createdAt}`. The payload is the stored packed envelope.      |

A record entry with no meta, which is what a record pack built before this contract holds, is
unusable on its own and the item stays on `POST /sync/pull`. Released desktop and iOS builds skip
`record` and `crdt_update` packs at listing time, so a server can list them without breaking those
builds. A client advances a document's update cursor across packed updates only while their
sequence numbers are consecutive, and pulls the rest from the server at the first gap.

**Body reader.** The Rust reader holds every `crdt_snapshot` and `crdt_update` pack, then reads the
body checks, then applies only what they confirm (`pack_bootstrap/bodies.rs`,
`pack_bootstrap/body_plan.rs`). A snapshot applies only when its `sequenceNum` and `revision` are
the server's. Updates apply only when the server has no snapshot or this device holds the
server's revision, each one above the `floor` and exactly the cursor plus one. Two entries for one
sequence number with different digests disable that document's packed updates, and an answer with
no `floor` disables them too. An update verifies against its `signerDeviceId` key only. The walk
stops at the first gap or failed verify, and the item routes fill the rest. When the server answers
the body manifest 404, or the read stops short, the checks come from the batch route instead; an
old batch answer without `snapshotMeta` confirms no packed body. See
[Body packs](#body-packs). Record packs apply through the pull before the first cursor: see
[Record packs](#record-packs).

## Coverage Semantics a Client Must Respect

A pack advertises a range on its kind's ordering axis. Three rules govern what that range does and
does not promise.

**Membership is verified against the index block, never inferred from the range.** An item whose
sort key falls inside `[minCursor, maxCursor]` may have been a hole, or may be dead bytes from
before it was replaced. The client looks the identity up in the file's own index and falls back to
the item GET when it is not there.

**Snapshot rows below the watermark are healed.** The watermark is composite
`(created_at, note_id)`. A note written in the same second as an already-packed tie group but with
a _smaller_ `note_id` sorts below the watermark, and a build before #5310 passed the rest of a tie
group it could not roll in. Each such row is in no pack, which costs every fresh device one
`GET /sync/crdt/snapshot/:id`. The cron finds vaults holding a snapshot row at or below the
watermark that no pack's `documents` holds, and that vault's snapshot backfill chain packs those
rows once nothing is left above the watermark (`services/pack-snapshot-heal.ts`). A message that
healed and runs out of budget sends the next hop, so a remainder of several packs drains in one
chain rather than one pack per tick. The pack starts
at the row's second, or at the free `min_cursor` below it, and the watermark does not move. Its
commit holds only while no listed pack holds any of its documents, so two runs never pack a row
twice, and only while the watermark is the one it read, so a kind reset in between leaves the rows
to the rebuild. A pack waiting for its purge rewrite is out of the listing, so its documents look
unpacked: the heal does nothing while any snapshot rewrite is pending, and a free `min_cursor` is
never one a pending rewrite lists its pack back at. A vault that still lists a snapshot pack from before migration 0024 is not healed, since D1
does not know what that pack holds. A row whose blob is gone stays unpacked, and the cron sends its
vault one message per tick that lists nothing.

**Items over 8 MB are never packed**, per `MAX_PACKED_ITEM_BYTES` above.

Two packs can also share a `maxCursor`: a same-second group larger than the byte target is split
across packs. Any client bookkeeping keyed on `maxCursor` has to treat such a tie group as a unit —
see the watermark rule below.

### The coverage contract

Chapter 08 §8.10 to §8.14 define the contract steps 04 to 07 of #5221 build. Since step 07
(#5230) the listing sends each pack's `coverFrom` and `coverThrough`, and the first page, in both
`GET /sync/packs` and the `POST /sync/bootstrap` open response, states `record` coverage from the
record watermark's anchor (`COVERED_KINDS` in `pack-list.ts`). Body kinds state none yet: their
packs carry no range, and a body reader trusts the body manifest. A record chain built before
migration 0023 has no anchor; the next record build re-anchors it (`recordChainReanchor`): its
packs leave the listing, their objects wait out the grace period, and the kind is rebuilt from
cursor 0 with ranges that tile.

**Bootstrap.** The open response carries the first pack page and its coverage, so a client needs
no listing request to start. After the response it logs one line per open with each kind's
coverage, its uncovered row count (counted up to 256) and the reason (`cache_only`,
`never_packed`, `unanchored`, `tail`), and starts a backfill chain for each kind a build can extend,
on the backfill queue, so a push nudge or a purge retry never waits behind it. A vault's kind gets
at most one chain start per 15 minutes, held in `pack_bootstrap_enqueues` (migration 0025), so
repeated opens start one chain, and a failed send gives the start back to the next open
(`pack-coverage.ts`). A rollup reads the pending purge rewrites before the listing and plans around
them. Its swap fails when another rewrite became pending or another pack of the kind now starts
inside its range, so a rollup and a purge rewrite never list the same range twice. A client never
waits for that work: it takes whatever is not covered item by item.

- **One axis.** Every pack gets a coverage range `(coverFrom, coverThrough]` on `server_cursor`,
  for every kind. The first `GET /sync/packs` page states, per kind, `packedThrough` and
  `coveredThrough`. A body pack holds every needed row whose cursor is in its range, and no needed
  row sits in `(packedThrough, coveredThrough]`. A record row the writer cannot pack (a lost blob,
  an oversize entry) is left out while the range still spans it, so record ranges tile. Selecting snapshots by `server_cursor` removes the
  same-second under-coverage above. `minCursor` and `maxCursor` keep their old meaning for
  released readers.
- **Tail start.** A reader chains its usable packs of each kind from 0. If the chain reaches
  `packedThrough`, that kind is covered through `coveredThrough`. Otherwise it is covered only to
  the end of the chain. The tail starts at the lowest kind. A 404, a bad pack, a pack that a
  rollup took out of the listing, or a lost snapshot only lowers the start, and a reader should
  read the feed across such a gap instead (one page for a lost snapshot). Record packs can miss
  rows, so the reader reads the manifest after the pack bytes. The check is cursor-exact: it
  pulls every listed item it lacks or holds at another `server_cursor` (a record entry's sort
  key), pulls every item when the manifest has no cursors, and does not apply a packed live record the manifest leaves out. Packed snapshots and updates are confirmed through the batch route, read after
  the pack bytes.
- **Rollup.** Built: see [Minimum fill, rollup and the pack bound](#minimum-fill-rollup-and-the-pack-bound).
  A record rollup's range is the union of its inputs', which the listing sends.
- **Scoped purge.** Built for body packs: see [Minimum fill, rollup and the pack
  bound](#minimum-fill-rollup-and-the-pack-bound). Rewriting record packs and the
  purged-tombstone marker rule are not built (#5247).
- **Sizing.** A pack holds at most 4096 entries and 24 MiB. A vault lists at most 999 packs, so
  a released reader's 1,000-pack walk never truncates. Compaction checks the cap before a build
  and again in the batch that inserts the row, against the rows before it. A build deletes its
  object only when its own `pack_index` row is absent after that batch (a guard refused it or a
  concurrent build won), so a listed row always has its object. The cron backfill skips capped
  vaults.

## Client Bootstrap Flow

This section traces the Rust reader, `PackBootstrap` (`crates/memry-core/src/sync/pack_bootstrap.rs`).
The first sync (`crates/memry-core/src/sync/first_sync.rs`) runs it in two phases. Record packs run
first, so the note list fills before any body. Body packs run after the record manifest reconcile,
so a document whose record is a tombstone or absent takes no packed body. Every pack failure falls
back to the item-granular passes. Only a local storage failure fails the first sync.

A first sync runs these passes in order, inside the bootstrap session it opens:

1. **Record packs** (`first_sync/record_packs.rs`), only while the device holds no record cursor.
2. **Refs**: `GET /sync/changes` from the cursor the record packs left.
3. **Reconcile** (`first_sync/reconcile.rs`), only when record packs were used.
4. **Metadata**: the rows the refs pass recorded.
5. **Body packs** (`first_sync/body_pass.rs`).
6. **Bodies**: the owed documents in the recent window. The shell drains the rest afterwards
   (`crates/memry-core/src/sync/body_drain.rs`).

Each pack phase records its outcome in a `meta` key when it ends, `first_sync.record_packs` and
`first_sync.body_packs`, so a resumed first sync never runs a finished phase again.

### Listing

Each phase walks `GET /sync/packs` newest first (`pack_bootstrap/listing.rs`), at
`PACK_LIST_PAGE_LIMIT` = 50 per page and for at most `MAX_PACK_LIST_PAGES` = 20 pages. It keeps a
pack only when the pack has a known `itemKind`, an `id`, a `maxCursor`, a `url` and an `expiresAt`,
and the expiry is more than `PRESIGN_EXPIRY_SAFETY_SECONDS` = 30 seconds away. It keeps the first
page's `coverage` statement, entry by entry. A walk that reaches the page cap with a `nextCursor`
still pending is marked truncated. A non-2xx answer (an old server's 404, a 501, a 5xx) or a body
with no `packs` array means no pack is used in that phase.

### Downloads

Both phases download through `Downloads` (`pack_bootstrap/download.rs`), `RECORD_DOWNLOAD_WIDTH` = 3
packs at a time, in listing order. A pack GET goes to the presigned URL with no session auth, and
the whole body is held in memory. A pack holds at most 24 MiB of payload, so three packs bound the
memory.

A pack GET gets its own deadline, `pack_deadline_ms`, because the ordinary 60-second ceiling
(`DEFAULT_REQUEST_TIMEOUT_MS`) includes the response body and fails an 8 MiB pack on any line
slower than about 1.1 Mbit/s. The deadline is 60 seconds plus the listed `byteSize` at a third of
`MIN_BYTES_PER_SECOND` = 31,250 bytes/second (0.25 Mbit/s shared by three packs). It is capped at
`PACK_DEADLINE_CAP_MS` = 3,300,000 ms, which is also the deadline when the listing has no
`byteSize`. The idle timeout still ends a transfer that stalls. `RetryPolicy::pack` does not retry
a GET whose deadline ran out, so a slow transfer is never restarted from byte 0.

A network drop pauses the whole phase (protocol 08 §8.12). A pack is lost to the network when its
GET fails offline, on a dropped connection, on a timeout short of its deadline, on a 500, 502, 503
or 504, on a 429, or on a 403 for a URL that expired meanwhile. No new GET starts, the running ones
finish, and the phase waits `PACK_RETRY_FIRST_PAUSE_MS` = 30 seconds, doubling for each later
pause, for at most `PACK_RETRY_PAUSES` = 4 pauses (30, 60, 120 and 240 seconds). A 429's
`Retry-After` lengthens a pause up to 240 seconds. After the pause every lost pack downloads again.
A URL that expires before its GET starts is re-signed from one re-list per pause. A pack that the
re-list does not return, because a rollup replaced it, is skipped. Any other failure skips the
pack: a 404, a 401, a spent deadline, or a loss after the fourth pause. URL expiry is judged on the phase's own
clock, the caller's start time plus the monotonic time since, or the wall clock when that is
later. The wall clock covers an Apple device that slept with the phase running.

### Record packs

The record phase runs once, on a device that holds no record cursor (`record_packs_pass`,
`first_sync/record_packs.rs`; `run_records`, `pack_bootstrap/records.rs`). The packs a killed run
finished are listed in the `meta` key `pack_bootstrap.record_packs_done`, with each pack's cover
range, and are not downloaded again.

1. **Parse.** `parse_pack` (`crates/memry-core/src/protocol/pack.rs`) checks the length, header
   and footer magic and version, and the entry-count ceiling first, then hashes the payload and
   every entry. A pack that fails is skipped, and its range becomes a gap.
2. **Rebuild.** Each `record` entry becomes the `POST /sync/pull` item it was cut from:
   `{...meta, id, type, blob}`, with its `sortKey` as `serverCursor`. An entry whose type the pull
   does not declare is skipped.
3. **Apply.** The items go through the pull's own decode and apply (`PullLoop::apply_pack_items`),
   so signature, `cryptoVersion`, delete-wins and clocks decide exactly as for a pulled item. Each
   transaction applies at most `RECORD_CHUNK_ENTRIES` = 250 entries or `RECORD_CHUNK_BYTES` =
   4 MiB of payload. The row keeps the entry's cursor, which the reconcile compares.
4. **Bound.** An unusable entry (no meta, a bad `type:id`, a payload that is not a JSON object, or
   an item the apply refused) lowers `pack_bootstrap.record_unusable_below` to its `sortKey - 1`.
   After each pack, the done list and that bound are written.

When every pack is done, `tail_start` (`pack_bootstrap/listing.rs`) walks the done packs' cover
ranges from 0 in ascending order. When the walk reaches the coverage statement's `packedThrough`,
the tail start rises to `coveredThrough`. A gap stops the walk below it, and no coverage statement
gives 0. The unusable bound lowers the result. The record cursor moves to the tail start in the
transaction that writes `first_sync.record_packs`. A run killed before that transaction repeats the
phase without downloading a finished pack again. A run killed after it reads the feed from the
tail start.

**Reconcile.** A pack is a cache: it can miss rows, hold an old write of a row, or hold a row
deleted since. When any record pack is held, one unpaged `GET /sync/manifest`, read after the feed,
decides every item (`first_sync/reconcile.rs`, protocol 08 §8.10, Closing checks):

1. A listed item is held only when the device holds it live at exactly the manifest's
   `serverCursor`. Anything else is pulled by id. An item with no `serverCursor` matches nothing,
   so it is pulled too.
2. A live row taken from a pack that the manifest does not list may have been deleted on the
   server. It is pulled by id with `purged_tombstones` declared. A tombstone the server still holds
   arrives signed with its clock. A shed one arrives as a marker, which deletes the row only when
   it names a row asked about, its cursor is past the row's, and its attestation verifies. A row
   the server answers with nothing is kept and logged, because an omission is no evidence of a
   delete. A row this device changed is kept.
3. Packed tombstones already applied as pulled ones would.

While a reconcile is still due, the refs pass leaves the feed's `deleted` ids to it.

### Body packs

The body phase runs once, after the reconcile and the metadata pass (`body_packs_pass`,
`first_sync/body_pass.rs`; `run_bodies`, `pack_bootstrap/bodies.rs`). Before it fetches anything,
it reads each document's body epoch, so a body that a delete or a revive purges later takes nothing
the packs hold (#5356).

1. **Hold.** The phase keeps the `crdt_snapshot` and `crdt_update` packs of the listing and
   downloads each one not already held. `parse_pack` verifies it, and it is written to the spill
   directory, `pack-spill` beside the vault's `data.db` (`crates/memry-core/src/api/sync/mod.rs`,
   `crates/memry-core/src/api/vault/sync_driver.rs`), as `<sha256 of the pack id>.mpak`. The pack
   id is server input and never a path. The file is written as `.part` and renamed, so a file
   under the final name is always a whole pack, and a resumed run reads it instead of downloading
   it again. Only a compact index stays in memory: document, sequence number, revision or signer,
   offset, length and digest (`pack_bootstrap/spill.rs`). A spill directory that cannot be created,
   or a pack that cannot be written, uses no body pack.
2. **Check.** After every pack is held: one body manifest read (`GET /sync/crdt/manifest`), or the
   batch route when the server answers 404 or the read stops short.
3. **Snapshots.** A packed snapshot applies only when its `sequenceNum` and `revision` are the
   checked ones. Payloads are read off the spill a chunk at a time and checked against their index
   digest. `BodyPull::seed_pack_chunk` (`crates/memry-core/src/sync/body_pull/pack_seed.rs`) then
   makes one freshness read per chunk (a cursor at or past the `sequenceNum`, or the same
   revision, is stale), verifies on the blocking pool, and stores every verified baseline with its
   `crdt:<docId>` cursor and revision in one transaction. A seeded document then looks exactly like
   one whose snapshot GET already ran. A document whose record is a tombstone or absent takes
   nothing, checked again in each store transaction.
4. **Updates.** Per document, `plan_packed_updates` picks the updates to apply (see
   [Entry meta per kind](#entry-meta-per-kind)). `BodyPull::seed_pack_updates` verifies each one
   against its `signerDeviceId` and stores each document's consecutive run with its cursor. A run
   stops at the first update that does not open, or whose payload no longer matches its digest.
5. **Settle.** `settle_pack_bodies` (`crates/memry-core/src/sync/first_sync_store.rs`) runs in one
   transaction with `first_sync.body_packs` = `1`. With a body manifest, a live note or journal
   document at the manifest's `maxSequenceNum`, with the server's snapshot held, is settled. Every
   other live document is owed a route pull, including one the manifest does not list. The batch
   fallback answers no head, so it proves no document current and every document is owed. The
   phase tells its observers, including the desktop write-back, of the settled documents only
   after this transaction commits.

Snapshot and update applies are cut at `BODY_CHUNK_ENTRIES` = 250 entries or `BODY_CHUNK_BYTES` =
4 MiB of payload, whichever comes first. A first sync resumed after the settle re-ran the refs
pass, which may have moved past body writes made since, so every held document is owed again and
the bodies pass checks the window (#5344).

The spill is removed whenever the phase ends without an error, including when it used no pack. A
SQLite failure keeps it: the first sync is retried with the phase marker unset and downloads no held pack again.
When a run was killed after the marker was written, the next first sync run removes the spill
(`remove_spill`).

### Signer identity

The index block carries a snapshot's freshness token but not its signer device id — that column
never made it into the format. A packed snapshot is therefore opened against every signing key the
account has registered (`open_all`, `body_pull/pack_seed.rs`), and the first key that verifies is
the signer.

This is not weaker than the item path. There the server names the signer and the client verifies
that one claim; both paths prove exactly "signed by a key this account registered", and forging
either still requires a device secret key the server never sees. A snapshot that verifies under no
known key is refused, and that document keeps `GET /sync/crdt/snapshot/:noteId`, which does carry
the signer id. A packed update names its signer in its meta and verifies against that key only.

### Failure modes

Every one of these leaves the affected items to the item-granular passes and surfaces nothing to
the user. A bad pack is never fatal.

| Failure                                                                         | Scope      | Result                                                             |
| ------------------------------------------------------------------------------- | ---------- | ------------------------------------------------------------------ |
| `GET /sync/packs` 404 (old server), any other non-2xx, or no `packs` array      | Phase      | No pack used                                                       |
| No pack of the phase's kinds                                                    | Phase      | No pack used                                                       |
| Pack has no `url`, an unknown `itemKind`, or a URL within 30 s of expiry        | That pack  | Filtered out at listing time                                       |
| URL expired and the re-list could not re-sign it                                | That pack  | Skipped                                                            |
| Transfer lost to the network (offline, idle timeout, 5xx, 429, expired-URL 403) | Phase      | Pause 30/60/120/240 s, then downloaded again; a gap after the last |
| Transfer fails any other way (404, 401, spent deadline)                         | That pack  | Skipped                                                            |
| `parse_pack` rejects the bytes (magic, version, truncation, digest)             | That pack  | Skipped; a record pack's range is a gap                            |
| Record entry unusable, or refused by the apply                                  | That entry | The tail starts at or below its `sortKey - 1`; the feed serves it  |
| Spill directory cannot be created, or a pack cannot be written                  | Body phase | No body pack used                                                  |
| Body entry meta missing or malformed                                            | That entry | Counted unusable; item routes                                      |
| Packed snapshot is not the checked sequence number and revision                 | That entry | Counted unconfirmed; item routes                                   |
| Spilled payload no longer matches its digest                                    | That entry | Snapshot unconfirmed; a document's update run stops there          |
| No registered key verifies a snapshot, or an update does not open               | That entry | Item routes                                                        |
| Body manifest 404 or a short read                                               | Body phase | Batch route checks; every document owed                            |
| SQLite failure                                                                  | First sync | Fails; the retry downloads no finished pack again                  |

## Presigned URLs Are Credentials

A pack `url` is a presigned R2 GET whose signature _is_ the authorization. It is a bearer
credential and must never reach a log file. `fetch` failures routinely quote the request URL in
their message, and those messages are logged verbatim by the bootstrap caller, so the URL is
stripped where the error message is built rather than at every log site.

## Related

- [`GET /sync/packs`](/architecture/sync-protocol#pack-discovery) — auth, gating,
  pagination and response shape.
- [Bootstrap sessions](/architecture/sync-protocol#bootstrap-sessions) — the elevated window the
  pack path runs inside.
- [Presigned R2 transfers](/architecture/sync-protocol#presigned-r2-transfers) — how `url` is
  issued and what happens without it.
- [CRDT & Notes Sync](/architecture/crdt) — the snapshot watermark packs write into.
