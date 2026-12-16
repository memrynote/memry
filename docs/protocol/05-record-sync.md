# 05 — Record sync

**Status**: normative. Every normative sentence carries a `path:line` citation
(chapter 00 §0.1).

The record feed carries **metadata** for every syncable item. Note and journal
**bodies** travel as CRDT updates (chapter 07). A client that declares
`note_body` (§5.3) also receives body rows in `GET /sync/changes`, on the same
cursor (§5.11.1, chapter 07 §7.17).

## 5.1 Routes

**Normative.** Every route below is served under both `/sync/*`
(`apps/sync-server/src/routes/sync.ts:560-566`) and `/sync/records/*`
(`apps/sync-server/src/routes/sync.ts:558`). **A new client uses the unprefixed
form** (chapter 00 §0.3.1).

| Method              | Path                                    | Query / body                                                                                                                                                                          |
| ------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET                 | `/sync/status`                          | none; returns `SyncStatusSchema` including `clientPolicy` (`packages/contracts/src/sync-api.ts:473-478`)                                                                              |
| GET                 | `/sync/manifest`                        | optional `limit` and `cursor`; **a cursor without a limit is a 400** (`apps/sync-server/src/routes/sync.ts:328-332`)                                                                  |
| GET                 | `/sync/changes`                         | optional `cursor`, optional `limit`, optional `inline=1` (§5.11.2) (`apps/sync-server/src/routes/sync.ts:345-398`)                                                                    |
| POST                | `/sync/push`                            | `RecordPushRequestSchema`, 1 to 100 items                                                                                                                                             |
| POST                | `/sync/pull`                            | `PullRequestSchema`, 1 to 100 item ids                                                                                                                                                |
| GET                 | `/sync/items/:id`                       | one item                                                                                                                                                                              |
| GET                 | `/sync/packs`                           | keyset `cursor` (chapter 08)                                                                                                                                                          |
| GET / POST / DELETE | `/sync/vaults`, `/sync/vaults/:vaultId` | the vault registry (`apps/sync-server/src/routes/sync.ts:97`, `:133`, `:157`)                                                                                                         |
| PUT                 | `/sync/vaults/:vaultId/icon`            | the vault icon, last writer wins (§5.11.1, `apps/sync-server/src/routes/sync.ts:201`)                                                                                                 |
| GET                 | `/sync/storage`                         | account-wide quota; above the vault middleware, so it takes no `X-Memry-Vault-Id` and never creates a vault; `402` without an active plan (`apps/sync-server/src/routes/sync.ts:216`) |

## 5.2 Headers on every request

**Normative** (`packages/sync-client/src/pull/http.ts:70-77`):

| Header               | Value                                                    | Note                                              |
| -------------------- | -------------------------------------------------------- | ------------------------------------------------- |
| `Authorization`      | `Bearer <accessToken>`                                   |                                                   |
| `Content-Type`       | `application/json`                                       |                                                   |
| `Accept`             | `application/json`                                       |                                                   |
| `X-Memry-Sync-Types` | comma-separated, **no spaces**                           | `packages/sync-client/src/pull/http.ts:18`, `:74` |
| `x-memry-client`     | `<platform>/<semver>[+build]`, **lowercase header name** | chapter 11                                        |
| `X-Memry-Vault-Id`   | the vault uuid, when one is selected                     | `packages/sync-client/src/pull/http.ts:19`, `:77` |

`X-Memry-Bootstrap-Token` is added only during a bootstrap session (chapter 10).

Note the casing asymmetry: `X-Memry-Sync-Types` and `X-Memry-Vault-Id` are
TitleCase constants; `x-memry-client` is lowercase
(`apps/sync-server/src/lib/client-identity.ts:8`). HTTP header names are
case-insensitive, so this is cosmetic, but a client that string-matches its own
constants must match the right spelling.

**Normative.** A vault-scoped request with no `X-Memry-Vault-Id` never creates
a second vault. It resolves to `default` when the account has no vaults or
already holds `default`, to the only vault when it has one, and to
`400 VALIDATION_ERROR` when it has several
(`apps/sync-server/src/middleware/paid-sync.ts:38`). Only a header-less write
creates `default`, on an account with no vaults, because a build that predates
the header needs it on its first push; a write inserts the resolved vault when
the account does not hold it yet
(`apps/sync-server/src/services/entitlements.ts:237`). A header-less read, as
classified in §11.4 (`apps/sync-server/src/middleware/client-gate.ts:77`),
creates no vault and answers from an empty one
(`apps/sync-server/src/middleware/paid-sync.ts:92`). The vault id a device
registered with plays no part: iOS registers with none, which the server stores
as `default` (`apps/sync-server/src/middleware/paid-sync.ts:71`).

**Normative.** The core sends `X-Memry-Vault-Id` on every `/sync/*` route
below `paidSyncMiddleware` (`apps/sync-server/src/routes/sync.ts:260`),
`/sync/status` included (`crates/memry-core/src/sync/policy.rs:355`,
`crates/memry-core/src/sync/engine.rs:474`). A header-less status poll that
reaches the server before the vault's registration would create `default` next
to the bound vault.

## 5.3 Type negotiation

**Normative.** Negotiation is a **header, not a query parameter**. Server
resolution (`apps/sync-server/src/lib/sync-types.ts:54-68`):

| Header state                           | Resolved set                                                      |
| -------------------------------------- | ----------------------------------------------------------------- |
| **absent**                             | `LEGACY_RECORD_SYNC_ITEM_TYPES`, the frozen 15, no bodies (`:55`) |
| present, at least one entry recognised | the recognised entries, deduplicated, first-seen order (`:57-68`) |
| present, **nothing** recognised        | **the empty set**, serving zero rows                              |

The server resolves the header into a subscription of two parts: the record
types, and whether `note_body` was declared
(`apps/sync-server/src/lib/sync-types.ts:20-24`).

**`note_body` and `purged_tombstones` are the feed-only tokens**
(`FEED_ONLY_SYNC_TYPES`, chapter 00 §0.7). `purged_tombstones` (#2302) says the
client applies purged-tombstone markers; §5.12.3 has its rules. The rest of
this paragraph is about `note_body` (#2295). Declaring it adds note and journal body rows to
`GET /sync/changes` (§5.11.1) and nothing else: it is never a record type, so it
never reaches the manifest, `POST /sync/pull`, bootstrap, or the record rows of
`/sync/changes`. A header of only `note_body` is recognised and resolves to zero
record types plus bodies. Declaring it does not replay body rows below the
client's cursor, and body rows written before migration `0011` carry no cursor
and are never in the feed (chapter 07 §7.17). The Electron desktop declares
`purged_tombstones` (#2302) on every authenticated request, and `note_body`
(#2297) only on the `GET /sync/changes` of a pull run that starts past cursor 0,
so a bootstrap keeps 500-row pages (chapter 07 §7.17.5).
`packages/sync-client` still sends `RECORD_SYNC_ITEM_TYPES`,
which contains neither. The Rust core's desktop declaration sends
`purged_tombstones` as the Electron desktop does
(`crates/memry-core/src/protocol/types.rs:190-197`, §5.12.3). The Rust core
appends `note_body` to its record declaration on the `GET /sync/changes` of its
feed pull only, and records the declaration it restarts on without it, so
declaring bodies does not re-read the record feed (chapter 07 §7.17.4, #2304).
A server older than #2295 ignores the unrecognised entry.

**Otherwise "recognised" means a member of the twenty-seven record types**, being
the twenty-one the iOS client subscribes to plus the six only desktop
declares, both enumerated in chapter 13 §13.1. `attachment` is in `SYNC_ITEM_TYPES` but is
**not** a record type (§13.8) and is therefore not recognised in this header:
declaring it is indistinguishable from declaring a typo. Anything outside those
twenty-seven is dropped from the resolved set, silently and individually — an
unrecognised entry never fails the request and never invalidates the entries
beside it. This only bites a client that declares something outside the
twenty-seven; a conforming client's header is recognised in full by
construction.

The empty-set rule is deliberate: falling back to legacy would hand a
negotiating client 15 types it never asked for, which is the convergence loss
the feature exists to prevent
(`apps/sync-server/src/lib/sync-types.ts:21-26`). Entries are trimmed and
deduplicated because the header is unbounded client input (`:28-32`).

The iOS client declares **twenty-one** types and the Rust desktop client
**twenty-seven** (chapter 13 §13.1); the shipped TypeScript client declares
all 25 (`packages/sync-client/src/pull/http.ts:74`).

### 5.3.1 The subset path — Q05.1

**Normative.** The server serves **only** the resolved set. `getChanges` takes
the resolved subscription (`apps/sync-server/src/routes/sync.ts:373-376`) and
filters on it, so **a subscribed-out type is never served in `items`**, and
body rows are served only when `note_body` was declared.

A client that receives a type it did not declare MUST treat it as a corrupt item
and record it, not apply it, and MUST NOT advance its cursor on that basis
alone; the page's cursor still advances (§5.14). This is a defensive rule about
a case the record feed cannot produce today, not a live path.

**FR-032's real risk is therefore not an unknown type; it is an unknown _field_
inside a known type.** That is chapter 13 §13.2, verbatim payload preservation,
and it is live on every type.

**Disposition of Q05.1: answered** (this section).

## 5.4 Push request

**Normative.** The request allows **1 to 100** items. Every type in
`RECORD_CLOCK_REQUIRED_ITEM_TYPES` MUST carry a `clock`, enforced by a
`superRefine` on `RecordPushItemSchema` (`packages/contracts/src/sync-api.ts`).
**`settings` is the only record type exempt** (chapter 00 §0.7).

`RecordPushItemSchema` omits `stateVector` (chapter 04 §4.6).

An attestable delete (a clock-required type with a clock and a `deletedAt`)
also carries `deleteAttestation` (chapter 04 §4.8.4, #2408). The server
verifies it per item like the record signature; a server that predates #2408
strips the unknown key, so the delete lands unattested.

**Those item requirements are enforced PER ITEM, never as a request.** The route
parses `RecordPushEnvelopeSchema` — the same 1..100 bound with the items left
unvalidated — and then runs `RecordPushItemSchema` on each item. Only the
envelope can fail the request with a 400; a bad item costs one `rejected[]`
entry with reason `SYNC_INVALID_ITEM` (§5.5) and the rest of the batch commits.

A push item whose `type` is not a record type cannot be named in `rejected[]`:
it is dropped unanswered while its neighbours commit, and the request is still
a 200. **`note_body` takes exactly this path** (#2295): it is negotiable on the
feed but never a push type, so it never reaches `sync_items`. The client marks
an id that got no verdict as failed.

A server that answers a bad item with a request-level 400 is **non-conforming**.
That verdict names no item, so a client cannot learn which queued row to retire:
it marks nothing, re-sends the identical batch every cycle, and the vault never
syncs again. One clock-less note did exactly that to a paid vault (#2320).

## 5.5 Push response

**Normative.** `{ accepted: string[], rejected: [{id, reason}], serverTime,
maxCursor }` (`packages/contracts/src/sync-api.ts:402-412`).

**`maxCursor` MUST NOT be used to advance the pull cursor.** It is the cursor
of this device's own highest accepted row. Peer rows at lower cursors may still
be unpulled, and every read is `server_cursor > ?`, so advancing to `maxCursor`
skips them for good (#2283). The pull cursor moves only as §5.11 says.

**The server assigns cursors inside the transaction that commits the rows**
(`apps/sync-server/src/services/cursor.ts`, #2282). A reader can therefore
never observe a cursor above a range whose rows have not committed yet, which is
what makes paging by `server_cursor > ?` lossless.

**A device that paged before that fix may hold a skipped range, and re-reads
the feed once** (#2382). The state has three values: absent (not started),
`pending:<cursor>` (the record cursor was reset from `<cursor>` and no pull has
delivered since) and `done`. A pending repair resumes from the stored cursor
and never resets again, so a page refused on every run cannot restart it
forever. A device with no cursor goes straight to `done`. `done` is recorded
only after a pull that delivered. The Electron desktop keeps it in
`cursorSkipRepair`. The Rust core keeps
it in the `meta` row `sync.cursor_skip_repair`, writes the reset and `pending`
in one transaction, and records `done` after a run that was not refused and
reached `hasMore: false` (`crates/memry-core/src/sync/feed_restart.rs`,
#2304). A first sync runs both feed-restart rules before its refs pass, so a
fresh device records its declaration and `done` and its next pass keeps the
cursor the first sync stored (`crates/memry-core/src/sync/first_sync.rs:368-374`).
When its metadata pass leaves rows `metadata-only` that are not held corrupt or
refused, it removes the repair marker again, so the next pass reads the feed from
the start once and fills them (`first_sync.rs:401-408`, `feed_restart.rs`).

**Acks are per item id.** Two queued rows sharing an id cannot be told apart in a
mixed response, so **a client MUST collapse to one push item per id before
sending** (`crates/memry-core/src/sync/outbox/collapse.rs:38-67`, rationale at `:7-11`).

Rejection reasons a client MUST handle:

| Reason                            | Meaning                                                                                                                                               |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SYNC_REPLAY_DETECTED`            | §5.7; drop the queued row, the server is ahead                                                                                                        |
| `SYNC_DELETE_WINS`                | §5.8; the id is tombstoned and this write did not see the delete                                                                                      |
| `SYNC_INVALID_ITEM`               | §5.4; the item cannot satisfy the schema — permanent, retire it                                                                                       |
| `SYNC_INVALID_DELETE_ATTESTATION` | chapter 04 §4.8.4; this delete's attestation did not verify. Refuses this item only: the item signature verified, so it is never a device-key failure |

`SYNC_INVALID_ITEM` carries the failing issue after the code, so a client MAY
log the reason verbatim. The verdict is permanent — resending the same bytes
cannot change it — so a client SHOULD retire the row rather than spend its
retry budget on it.

An item too malformed to yield both an `id` and a known `type` appears in
neither `accepted` nor `rejected`. **A client MUST treat an id it sent and got
no verdict for as failed**, which is what retires such a row.

A delete, being last, correctly wins over a preceding update when rows collapse,
because collapse sends the newest row and the older rows ride its verdict
(`crates/memry-core/src/sync/outbox/collapse.rs:56-57`, pinned at
`crates/memry-core/src/sync/outbox/tests.rs:18-31`).

## 5.6 The push wave

**Normative** (`crates/memry-core/src/sync/push.rs:72-76`):

| Constant                                | Value | Line  |
| --------------------------------------- | ----- | ----- |
| `PUSH_BATCH_SIZE`                       | 100   | `:72` |
| `MIN_PUSH_BATCH_SIZE`                   | 1     | `:73` |
| `PUSH_CEILING_RAISE_AFTER_CLEAN_PUSHES` | 3     | `:76` |
| `MAX_PUSH_ITERATIONS`                   | 50    | `:74` |

**A 5xx on a batch that can still be split is answered by halving it, not by
resending the same one.** The batch is halved from the size sent, not from the
ceiling, so the next request is strictly smaller than the refused one, and the
halved size becomes the ceiling
(`crates/memry-core/src/sync/push.rs:366-376`,
`crates/memry-core/src/sync/push/ceiling.rs:50-59`). Any status of 500 or
above halves it, not only §0.5's `INTERNAL_ERROR` statuses
(`crates/memry-core/src/sync/push/answer.rs:9-14`). `retryOn5xx` is therefore
`false` for any batch larger than `MIN_PUSH_BATCH_SIZE`
(`RetryPolicy::push`, `crates/memry-core/src/protocol/http/retry.rs:80-87`).

The reason is on record: Cloudflare terminates an oversized `/sync/push` at the
edge with an empty 503 body before any handler runs, so there is **no per-item
verdict** and an identical resend fails identically
(`crates/memry-core/src/sync/push.rs:13-17`). Without
halving, the run ends there and the same rows return next cycle forever — one
vault sat at 2914 pending rows for five days.

**A batch at `MIN_PUSH_BATCH_SIZE` is retried with backoff** (chapter 00
§0.6.1, `retryOn5xx: true`). A push sets `maxRetries: 5` and
`baseDelayMs: 1000`, so the ladder waits 1, 2, 4, 8 and 16 s, about 31 s in
all (`crates/memry-core/src/protocol/http/retry.rs:80-87`, the Electron
desktop's `packages/sync-client/src/retry.ts:40-45`). It has no smaller
shape, so halving cannot answer its 5xx, and a one-item request is not the
oversized-batch case the rule above guards against; the 5xx is a transient
server fault and the backoff ladder is the only move left. Before #2293 the
run ended on it instead. The ladder takes the statuses §0.6.1 retries, a
`504` and Cloudflare's `520` to `527` included; a `501` is not retried and
ends the wave at once. A 5xx that outlasts the ladder ends the wave and
leaves the ceiling where it was
(`crates/memry-core/src/sync/push.rs:366-377`).

**The ceiling is not permanent.** After `PUSH_CEILING_RAISE_AFTER_CLEAN_PUSHES`
consecutive full-size pushes that got a response, it doubles, up to
`PUSH_BATCH_SIZE`, where it is cleared. A halving starts the count over. A
vault that is still too big at the doubled size pays one refused request per
raise and halves again. Before #2293 one transient 5xx pinned the ceiling for
the life of the process (`crates/memry-core/src/sync/push.rs:379`,
`crates/memry-core/src/sync/push/ceiling.rs:61-74`).

**A per-item `STORAGE_QUOTA_EXCEEDED` refuses that item only.** The client
marks it failed and acks the rest of the response, and the run keeps
dequeuing: the server refuses only items that grow storage, so a delete or a
shrinking update still commits and is the way out of the quota.

## 5.7 Replay detection is a clock dominance rule, not a timestamp window

**Normative** (`apps/sync-server/src/services/sync.ts:189-200`). An incoming push
is a **replay** when a row already exists **and**:

- the incoming item carries no clock at all (`:180`), **or**
- no device key in the incoming clock exceeds the stored value for that key
  (`:183-187`).

Replays are rejected **per item** with reason `SYNC_REPLAY_DETECTED`; they do not
fail the batch (`apps/sync-server/src/services/sync.ts:552`).

**The check is skipped entirely for types outside
`RECORD_CLOCK_REQUIRED_ITEM_TYPES`**
(`apps/sync-server/src/services/sync.ts:225-231`), so a `settings` push is never
a replay.

## 5.8 Delete wins over a concurrent write

**Normative** (`apps/sync-server/src/services/sync.ts:244-255`). A non-`delete`
push against an id whose stored row has `deleted_at` set is rejected with
`SYNC_DELETE_WINS` **unless the incoming clock happens strictly after the stored
one** — dominating every component and exceeding at least one
(`apps/sync-server/src/services/sync.ts:203-212`).

The reason is on record
(`apps/sync-server/src/services/sync.ts:234-243`): `detectReplay` passes as soon
as **one** component is ahead, which a device that edited the item before it saw
the delete always satisfies, so without this rule the next write clears the
tombstone and the item returns to every device's manifest. Types without a
required clock, and legacy tombstones stored without one, keep the permissive
behaviour (`:242-243`).

**A conforming client MUST treat `SYNC_DELETE_WINS` as terminal for that queued
row** and MUST NOT retry it; the correct recovery is to pull the tombstone and
apply the delete locally.

**The rule does not expire.** A tombstone past `version_history_days` loses its
payload but keeps its row as a marker (§5.12.3), and the marker keeps
`deleted_at` and `clock`, so this check and §5.7 refuse a stale push from a
device that was offline past retention exactly as they refuse one against a
fresh tombstone (#2302). Before #2302 the cleanup hard-deleted the row, push
found no row, and the stale write came back as a create. Tombstones that cleanup
already hard-deleted are gone; nothing identifies them, so they stay
unprotected. The one exception is a `create` over a marker for a
recreatable type, which re-creates the item (§5.12.3).

### Client-side rule (same predicate, other direction)

**A conforming client MUST apply a pulled tombstone unless its local clock
happens strictly after that tombstone** — the mirror of the server predicate
above (`packages/sync-client/src/item-handlers/base-handler.ts`,
`resolveDeleteClock`). A local clock merely _concurrent_ with the tombstone MUST
NOT keep the item.

A client that also skipped the delete on a concurrent clock never converged: its
upsert is rejected with `SYNC_DELETE_WINS` on every push and its pull left the
item alive, so that one device kept a ghost copy of an item deleted on every
other device. The local edit is dropped; delete-wins is the protocol's
resolution for that conflict on both sides.

A purged tombstone (§5.12.3) is applied under this same rule, through the same
delete path.

**A delete-wins answer applies only a verified delete (Rust core, #5406).**
The Electron desktop acks `SYNC_DELETE_WINS` and leaves the delete to its next
pull. The answer is a
bare server string, so the core deletes nothing on it alone: it pulls the id
with `purged_tombstones` declared (§5.12.3) and deletes the live row only on a
signed tombstone (applied by that pull), an attested marker, or a marker the
first-sync reconcile remembered for the row, each through the pulled-tombstone
path with its clock (`crates/memry-core/src/sync/delete_wins.rs`,
`apply_delete_wins`). The clock is recorded, so a re-create whose clock happens
after it is kept. With none of the three the row stays live and the edit is
acked, as on desktop. The answer names an id and no type, so when two sent
items share that id neither is deleted. A failed pull or apply defers the item
and deletes nothing.

**An edit over a kept unattested marker is not sent (Rust core, #5406).** The
server refuses no update over a marker stored without a clock (the permissive
case above), so a device that kept such a row and pushed an edit would reverse
the delete on every device. The reconcile remembers each unattested marker
past the row it kept (one `meta` row per item, key
`sync.unattested_marker\0{type}\0{id}`, value `{deletedAt, serverCursor,
clock}`; no migration); the push wave applies that delete locally instead of
sending an upsert of the row (`apply_kept_marker`). A clocked marker the row's clock happens strictly after
keeps the row, and the edit is sent. The marker is forgotten when the item is
deleted, locally or by a pull, or when the server wrote the row after it.

The server keeps the permissive rule for clockless rows. Refusing an `update`
over a clockless marker would break shipped clients: the core sends every
upsert as `update` (`crates/memry-core/src/sync/push.rs`, `operation_of`),
so a shipped iOS build that re-creates a name-keyed id (a journal day, a
folder path) over a pre-clock marker would get `SYNC_DELETE_WINS`, ack it, and
lose the re-create silently. Nothing in the request tells such a re-create from
an edit of a stale copy.

**Client behavior, not a wire rule (#3029).** Before a client applies a `note`
or `journal` delete under this rule, it keeps local text the deleting device
cannot have seen as a new inbox capture (`type: 'note'`, a fresh id, title
`<note title> (kept from deleted note)` or
`Journal <date> (kept from deleted day)`), then applies the delete unchanged.
The deleted id stays deleted and the copy is an ordinary inbox create, so
neither peers nor the server see anything new. The text is kept when the body
is not blank and the local clock is not strictly after the tombstone, and any
of these holds: a local change to the item still waits for the server; the
local clock is concurrent with the tombstone; or this device's latest own
body text reached the server (desktop: the last confirmed body push) or was
written (the core, which pulls before it pushes) no earlier than `deletedAt`
minus 60 s; or the tombstone carries `bodyStateVector` and this device's body
state holds a Yjs item that vector does not cover. A body edit never moves the
record clock, so the clock alone cannot answer this. The rule is `keepsUnseenText`
(`packages/sync-client/src/delete-keep.ts`) and `keeps_unseen_text`
(`crates/memry-core/src/sync/delete_keep.rs`), pinned by `delete-keep.json`.
The copy commits in the delete's own transaction, so a redelivered delete
finds no live row and makes no second copy. `deletedAt` is read as whole
seconds when it is below `10^11`
(`crates/memry-core/src/sync/delete_keep.rs:100`): the Electron desktop has
always pushed seconds, while chapter 04 and the core use ms.

**The delete carries what it covered (#3037).** `deletedAt` is when the
deleter pushed the delete, not what it had seen: a device offline from 9:00
that deletes at 10:00 and pushes at 11:00 stamps 11:00, so text a peer pushed
at 9:30 looks seen under the 60 s rule. A `note` or `journal` delete therefore
puts an optional `bodyStateVector` inside its encrypted payload: the standard
base64 of the Yjs v1 state vector of the deleter's body doc at delete time
(the Electron desktop: the loaded doc, `ContentSyncService.bodyStateVector`;
the core: its whole update log, `body_state_vector`,
`crates/memry-core/src/domain/notes/mod.rs:419-420`). A delete the Electron
desktop sends later, one deferred while sync was off or one the CLI queued
(which reads no doc), takes the vector into its pending row before the doc is
purged; one the CLI queued while the Electron desktop was closed takes it at
the next sync start, before the first pull. It is no text, travels end to end
encrypted, and needs no server, D1 or envelope change. The receiver compares it
with its own body state: the Electron desktop with the merged state vector of every body
update the server confirmed from it (`note_body_sync.pushed_state_vector`, data
migration `0074`), the core with its whole update log. A vector that does not
decode counts as not covering.

The clause only adds keeps, and compatibility rests on that:

- An older build never decodes a delete payload, so it ignores the field and
  keeps its old rule.
- A delete without the field (an older build's, one raised while the desktop
  sync runtime was down, a doc that would not load, an empty doc, or a purged
  marker whose payload was shed, §5.12.3) is decided by the other clauses
  exactly as before. A receiver that cannot open the payload does the same.
- A receiver with no recorded body state (desktop before its first confirmed
  push after the upgrade) is decided by the other clauses too.

The limits that remain: a desktop receiver records body pushes only from its
body outbox, so text that reached the server only in a scheduled snapshot is
decided by the 60 s clause; the 60 s clause still assumes clock skew under
60 s; a desktop file-read error skips the copy with a log line; and a core
body-read failure fails the pull page, which retries with the cursor unmoved.

### A re-create seeds its clock from the tombstone (#2409)

**Normative (client).** When a client writes an id it holds no clock for (a
`create`, or the first write to a clockless row, whatever operation it is sent
as) and it knows a tombstone clock `T` for that id, the new clock MUST be
`increment(merge(local, T), device)`. An `update` of a row that already has a
clock MUST NOT absorb `T`: that row survived the delete, and merging would turn
a concurrent edit into one that dominates it. The rule is
`recreateBaseClock` (`packages/sync-core/src/record-sync.ts`) and
`recreate_base` (`crates/memry-core/src/sync/clock.rs`); chapter 06 §6.1.1
pins both with `recreate-clock.json`.

The re-create then happens strictly after the delete and passes this section
and §5.7 unchanged, inside retention and over a marker alike. A stale device's
unchanged pre-delete version is refused as `SYNC_REPLAY_DETECTED`; an edited one
is concurrent with the re-create, and every client resolves it as a merge,
never as a dominating apply. A client's own late tombstone no longer deletes its
re-create, because the re-create's clock is strictly after it.

`T` is the pointwise max of every delete clock the client has made or applied
for the id, including a delete it applied to no local row and one it skipped.
Notes and journals share one tombstone family. The Electron desktop keeps `T` in
`sync_tombstone_clocks` (data migration `0061`) and mints every first clock of
a `RECREATABLE_AFTER_PURGE_ITEM_TYPES` type through `nextLocalClock`
(`packages/sync-client/src/tombstone-clocks.ts`); the Rust core keeps it in
`sync_tombstone_clocks` (core migration `0005`) and seeds journal and folder
re-creates, and a task restored under its own id (`tasks::restore`, the undo of
a task delete), in `crates/memry-core/src/domain/recreate.rs`. The core also skips a
clocked tombstone its live row strictly dominates (the client rule above); a
tombstone without a clock still applies unconditionally. A client with no `T`
for the id (a delete made before this rule, or one it never saw) mints exactly
the clock it minted before.

## 5.9 Content hash and the stored blob — Q05.3

**The same four fields are canonicalised twice, differently, and a client may
assume neither.**

### A. The R2 object and `contentHash` — JSON, server-side

**Normative.** `serializePayload` builds `{dataNonce, encryptedData,
encryptedKey, keyNonce}` and applies
`JSON.stringify(payload, Object.keys(payload).sort())`
(`apps/sync-server/src/services/sync.ts:271-279`). Plain JavaScript string sort
gives

```
dataNonce, encryptedData, encryptedKey, keyNonce
```

The bytes are
`{"dataNonce":"…","encryptedData":"…","encryptedKey":"…","keyNonce":"…"}` — no
whitespace, UTF-8. That exact string is the R2 object, and
`contentHash = lowercase hex SHA-256` of those same bytes
(`apps/sync-server/src/services/sync.ts:257-269`).

The server re-parses the object on pull and returns the four fields as `blob`, so
**a client never sees the canonical JSON** — only the four fields.

### B. The signature — canonical CBOR, client-side

**Normative.** `encodeCbor(signaturePayload, CBOR_FIELD_ORDER.SYNC_ITEM)`
(chapter 04 §4.7). Restricted to the four blob fields, the **encoded** order is

```
keyNonce(8), dataNonce(9), encryptedKey(12), encryptedData(13)
```

— length-first then bytewise, which is a **different order from A**.

**Core obligation.** B is mandatory for every push and every verify. A is needed
only by a client that computes a `contentHash` or a blob key, which no client
does today; it is stated so a future pack or manifest consumer is not surprised.
Use a CBOR encoder with RFC 8949 **§4.2.3** length-first ordering; an
insertion-order default (for example `ciborium`'s) is wrong. All current keys are
under 24 bytes, so §4.2.1 happens to agree on this set, but the rule is §4.2.3
because that is what the code implements.

**Disposition of Q05.3: answered** (this section).

## 5.10 Server-side size and page limits

**Normative** (`apps/sync-server/src/services/sync.ts:34-43`):

| Constant                      | Value  | Line   |
| ----------------------------- | ------ | ------ |
| `MAX_ENCRYPTED_DATA_BYTES`    | 5 MiB  | `:34`  |
| `DEFAULT_CHANGES_LIMIT`       | 100    | `:35`  |
| `MAX_CHANGES_LIMIT`           | 500    | `:36`  |
| `MAX_NOTE_BODY_CHANGES_LIMIT` | 100    | `:39`  |
| `D1_MAX_BIND_PARAMS`          | 95     | `:42`  |
| `MAX_MANIFEST_PAGE_LIMIT`     | 1000   | `:43`  |
| `MAX_INLINE_CHANGES_LIMIT`    | 100    | `:971` |
| `INLINE_MAX_BLOB_BYTES`       | 64 KiB | `:973` |

The last two apply only to `GET /sync/changes?inline=1` (§5.11.2).

`POST /sync/pull` takes at most **100** ids
(`packages/contracts/src/sync-api.ts:414-416`).

### 5.10.1 `limit` above the ceiling — Q05.4

**Normative: clamped, never rejected.**
`effectiveLimit = Math.min(limit ?? DEFAULT_CHANGES_LIMIT, MAX_CHANGES_LIMIT)`,
and to 100 when the request asked `inline=1` (`MAX_INLINE_CHANGES_LIMIT`,
§5.11.2) or declared `note_body` (`MAX_NOTE_BODY_CHANGES_LIMIT`), because such
a page carries payload bytes (`apps/sync-server/src/services/sync.ts:1131-1139`).
The manifest clamps the same way against `MAX_MANIFEST_PAGE_LIMIT`
(`apps/sync-server/src/services/sync.ts:919`).

A `limit` that is **not a positive integer** is a different case and is rejected
`400 VALIDATION_ERROR` (`apps/sync-server/src/routes/sync.ts:320-322`, `:353-355`);
a `cursor` that is not a non-negative integer is `400 SYNC_INVALID_CURSOR`
(`:323-325`, `:348-350`). `logQueryValidationFailure` throws — its return type is
`never` (`apps/sync-server/src/routes/sync.ts:174-182`) — so none of these is a
silently ignored parameter.

**A client MUST NOT infer its page size from what it asked for.** It MUST read
the returned page and `nextCursor`.

**Disposition of Q05.4: answered** (this section).

### 5.10.2 Which `PULL_PAGE_LIMIT` — Q05.6

The Rust core requests 500 (`PULL_PAGE_LIMIT`,
`crates/memry-core/src/sync/pull.rs:73`), as the Electron desktop does;
the platform-free engine requests 100
(`packages/sync-client/src/pull/engine.ts:60`).

**Normative: a new client SHOULD request `limit=500`**, the server's ceiling
(§5.10). Both values are conforming — the limit is clamped, not validated against
a client class — but 500 is five times fewer round trips against the same
rate-limit budget, and the first-sync arithmetic in chapter 10 §10.6 assumes it.
The platform-free engine's 100 is a conservative default, not a requirement.

**Disposition of Q05.6: answered** (this section).

## 5.11 Cursors

**Normative.** There is **one global record cursor per device**, a decimal string
of the server's `server_cursor`, advanced to `nextCursor` **only after the page's
items were applied** (`packages/sync-client/src/pull/engine.ts:25-26`, `:358`).

A client MUST NOT advance the cursor before applying, and MUST NOT keep a
per-type cursor: the feed is one ordered stream.

**A ref's own `serverCursor` (§5.11.1) MUST NOT advance the cursor either**
(`packages/contracts/src/sync-api.ts:491-493`). It names the row for the
latency trace (#2280); a client that advanced to it mid-page would claim the
rest of the page as applied. Only the page's `nextCursor`, after the page is
applied, moves the cursor, in the transaction that applies the page
(`crates/memry-core/src/sync/pull.rs:457`,
`crates/memry-core/src/sync/pull/apply_step.rs:26-29`).

**The cursor commits with the page's last rows when nothing runs after them**
(#2294). "After apply" includes every step that has to finish for the page to
count as applied, not only the row writes. The Electron desktop applies a page of up to 500
refs in slices of at most 100 ids (§5.10), one transaction per slice, and the
cursor never moves before the last slice:

- When no slice of the page left post-commit work, the last slice writes
  `nextCursor` as the last statement of its own transaction, so the cursor and
  the page's last rows commit together or not at all.
- Post-commit work is any of: a crypto or parse failure awaiting its by-id
  re-fetch, a note or journal whose CRDT body is fetched after the commit, a
  `noteBodies` entry that still has to land in the CRDT store (#2297, chapter 07
  §7.17.5), an item deferred for an end-of-run retry, or a page transaction that
  could not be opened (the connection was already inside another transaction). Then the
  cursor is written after the page, once that work has run, as a separate
  statement.
- Either way the cursor is not written when an abort stopped the item loop.

Before any cursor write, the last slice's transaction flags the page's notes as
holding unmerged remote CRDT state and persists that debt, so a crash can never
leave a note looking merged with the cursor past it (a snapshot push from a
merged-looking note prunes peer updates; chapter 07).

A crash at any point before the cursor commits leaves it on the previous page,
so the whole page is pulled again on restart. Re-pulling is idempotent: the
rows that already committed arrive with an equal clock and an identical payload
and are skipped (chapter 06 §6.5.2 P4). A crash after an in-transaction cursor
commit can only lose the note files (healed by the bulk-apply journal) and the
index rows of that slice (healed by the vault re-index on the next open). A page
with no refs has no transaction to join and stores its cursor alone.

**Rust core** (#2304). Each record applies in its own transaction, so the
cursor cannot join the page's last row. It is written after the page applied,
in the one transaction that lands the page's note bodies and records their
debts (chapter 07 §7.17.4), so no body is left behind a cursor. The
post-apply work a re-pull would not redo is the body pull of the page's notes
and journals: a skipped identical row is not re-applied, so it no longer marks
the note as touched. The page therefore records a durable body debt, one
`meta` row `sync.body_owed:<docId>` per note or journal record, **before** it
applies the page, and takes back only the debts it created for records it then
skipped. A debt is cleared only after a per-note pull of that document that
reached the server's head and stored everything, or when the document is
tombstoned (`crates/memry-core/src/sync/body_debt.rs`). A snapshot push refuses
a document that is still owed one (chapter 07 §7.13.2, §7.17.4). The body step
that works the debts off never blocks the push.

Because cursors are assigned in commit order (§5.5) and the cursor moves only
after apply, a client MAY drop a realtime wake whose `cursor` is at or below its
applied cursor (chapter 09 §9.11). The wake's cursor is only compared, never
stored as the device cursor. Socket items (chapter 09 §9.13) never move the
cursor either: they may be applied ahead of the feed, and the feed still
delivers them.

**The same cursor covers note bodies** (#2295). A `noteBodies` entry's `cursor`
is on the same per-user sequence as a record's `serverCursor` and follows the
same rule: it orders the entry, it never advances the client cursor. A page is
one consistent read of every source it covers, and every item, tombstone and
body entry in it lies in `(cursor, nextCursor]`
(`apps/sync-server/src/services/change-feed.ts:57-79`). A client that declared
`note_body` MUST apply the page's bodies together with its records before
storing `nextCursor`.

**After a pack bootstrap the tail starts where the packs end.** A reader that
applied record packs, and body packs when it declared `note_body`, starts
`GET /sync/changes` at the cursor chapter 08 §8.10 gives it, never above it,
and reconciles its packed records against the manifest as chapter 08 §8.10
requires: cursor-exact, so every manifest item whose `serverCursor` differs
from the cursor of the row it holds goes to `POST /sync/pull`, and against a
manifest without `serverCursor` every item does. Without `coverage` in the pack
listing (`packages/contracts/src/sync-api.ts:805-820`), that cursor is 0.

## 5.11.1 The response shapes

**Normative.** The chapters describe these routes' _behaviour_ at length and
never wrote down what comes back, so a port had to read the TypeScript to
deserialise a single page. Written out here; `?` marks optional, meaning
absent, never `null`.

**A ref row** — the unit `items[]` carries on every record route:

| Field          | Type                                |
| -------------- | ----------------------------------- |
| `id`           | string                              |
| `type`         | `SyncItemType`                      |
| `version`      | non-negative integer                |
| `modifiedAt`   | non-negative integer, epoch seconds |
| `size`         | non-negative integer, bytes         |
| `stateVector?` | string                              |

A ref row is metadata only. It carries **no ciphertext**.

`modifiedAt` is **epoch seconds**, not milliseconds: it is the row's
`updated_at`, written as `Math.floor(Date.now() / 1000)`
(`apps/sync-server/src/services/sync.ts:644`, read back at `:944` and `:1013`).
This table said epoch ms until #2280 needed a millisecond commit time and found
the column could not supply one.

**A `/sync/changes` ref adds two optional fields** (#2280,
`RecordChangesItemRefSchema` in `packages/contracts/src/sync-api.ts:514`). The
manifest ref carries only `serverCursor` (see `GET /sync/manifest` below).

| Field            | Type                                                           |
| ---------------- | -------------------------------------------------------------- |
| `serverCursor?`  | non-negative integer, the row's `server_cursor`                |
| `committedAtMs?` | non-negative integer, epoch ms of the push batch that wrote it |

Both are absent against a server that predates them. `committedAtMs` is also
absent for a row last written before migration `0010`, which has no commit time
and is not backfilled (`apps/sync-server/src/services/sync.ts:1092-1094`).
`serverCursor` is a trace key, never a pull cursor (§5.11). A client that does
not know the fields ignores them; one that does MUST treat either as optional.

**`POST /sync/pull`** — request `{ itemIds: string[] }`, **1 to 100**. The
field is `itemIds`, not `ids`.

Its response is `{ items: [...], purgedTombstones?: [...], blobMissing?: [...] }`,
and **the item is not the §4.8 push shape.** This asymmetry is the single costliest thing this chapter failed to
say: a port that assumes one envelope reads five hundred items in a row as
malformed, which is exactly what happened on the first staging run.

|                                                          | write (`POST /sync/push`)  | read (`POST /sync/pull`) |
| -------------------------------------------------------- | -------------------------- | ------------------------ |
| `encryptedKey`, `keyNonce`, `encryptedData`, `dataNonce` | **flat**, at the top level | **nested** under `blob`  |
| `id`, `type`, `operation`, `signature`, `signerDeviceId` | top level                  | top level                |
| `clock`, `deletedAt`, `cryptoVersion`                    | top level, optional        | top level, optional      |
| `stateVector`                                            | omitted (§4.6)             | omitted                  |

So a read item is
`{ id, type, operation, signature, signerDeviceId, cryptoVersion?, clock?, deletedAt?, blob: { encryptedKey, keyNonce, encryptedData, dataNonce } }`.
The four ciphertext fields are identical in both spellings; only their nesting
differs. A conforming reader accepts the nested form, and `record-envelope.json`
pins the flat one because the vectors are written from the writer's side.

A `record` pack entry carries this same item: `idBytes` holds `type:id`, the
payload holds `blob`, and `metaBytes` holds the rest
(`RecordPackEntryMetaSchema`, `packages/contracts/src/sync-api.ts:865-869`,
chapter 08 §8.4.2). The meta schema is derived from
`RecordPullItemResponseSchema`, so a field added to the read item reaches packs
with no second change.

`purgedTombstones` (§5.12.3) and `blobMissing` (§5.12.4) are present only when
non-empty, so a page with neither is byte-identical to the pre-#2302 response.
`purgedTombstones` is only ever sent to a client that declared
`purged_tombstones` (§5.3).
They are siblings of `items`, never elements of it: a client that predates them
reads `items` alone and ignores the keys, while an unknown entry inside `items`
would be recorded as an invalid item. The response schema types both arrays as
`unknown[]`; a reader validates each entry on its own (§5.14)
(`RecordPullPurgedTombstoneSchema`, `RecordPullBlobMissingSchema` in
`packages/contracts/src/sync-api.ts`).

**`GET /sync/changes`** → `{ items: <changes ref>[], deleted: string[], hasMore: boolean, nextCursor: integer, serverTimeMs?: integer, inline?: <read item>[], noteBodies?: <body entry>[] }`.

The first four are **required**. `nextCursor` is an **integer, not a string** — a
port that types it as string-or-number will serialise the wrong thing back.
`deleted` stays a bare id array; the trace fields are on live refs only.

`noteBodies` is present, possibly empty, **iff** the request declared
`note_body` (§5.3); a client that did not declare it gets the response above
without the key, byte for byte. Absent on a request that declared it means the
server does not serve bodies in the feed. Entries are in cursor order
(`packages/contracts/src/sync-api.ts:566`). The page schema types the array
as `unknown[]`: a reader validates each entry with `NoteBodyChangeSchema` on its
own, so one bad entry costs that entry, never the page (§5.14). A body entry
is:

| Field            | Type                                                                 |
| ---------------- | -------------------------------------------------------------------- |
| `op`             | `'update'` or `'snapshot'`; the set is frozen                        |
| `noteId`         | string, the CRDT document id (a note or a journal, chapter 07 §7.1)  |
| `cursor`         | positive integer, the row's `server_cursor`                          |
| `sequenceNum`    | integer, the document's sequence number (chapter 07 §7.4)            |
| `signerDeviceId` | string                                                               |
| `createdAt`      | non-negative integer, epoch seconds                                  |
| `size`           | non-negative integer, stored bytes                                   |
| `data?`          | `update` only: base64 packed envelope, as in chapter 07 §7.11        |
| `revision`       | `snapshot` only: the same token as `GET /sync/crdt/snapshot` returns |

An `update` entry without `data` was too large to inline; a `snapshot` entry is
always a ref. Chapter 07 §7.17 gives the fetch rules.

`serverTimeMs` is the server's epoch-ms time when it answered the page
(`apps/sync-server/src/routes/sync.ts:397`), optional because an older server
does not send it. It exists so a client can estimate its clock offset from the
request's round-trip midpoint for the latency trace. It is not an input to any
sync decision; §5.16 skew detection keeps using the seconds `serverTime`.

`inline` is present only when the request asked with `inline=1` (§5.11.2). Each
element is a `POST /sync/pull` read item.

**`GET /sync/manifest`** → `{ items: <ref row>[], serverTime: integer, nextCursor?: integer }`.

Here `nextCursor` **is** optional: it appears only on a paginated call
(`?limit=N`) that has more rows, and is absent on the final page and on the
param-less everything-at-once call.

A manifest ref row adds an optional `serverCursor`, the row's `server_cursor`
(`RecordSyncManifestItemSchema`, `packages/contracts/src/sync-api.ts:543-545`).
A server before step 04 of #5221 omits it. A record pack reader reconciles on
it (chapter 08 §8.10); every other client ignores it.

**`POST /sync/push`** — request `{ items: <push item>[] }`, **1 to 100 items**;
fewer than one or more than a hundred is rejected before anything is applied.
The push item is chapter 04 §4.8's shape minus `stateVector` (§4.6).

Response: `{ accepted: string[], rejected: [{ id, reason }], serverTime: integer, maxCursor: integer }`.

`rejected` is per item, so a partially accepted batch is normal and a client
must read it rather than infer success from the status code.

**`GET /sync/vaults`** → `{ vaults: [{ vaultUuid, itemCount, createdAt, encryptedName, nameNonce, encryptedIcon, iconNonce, iconUpdatedAt }] }`.

**The id field is `vaultUuid`**, not `id` and not `vaultId`. `encryptedName`
and `nameNonce` are exactly that — the server never sees a vault's name — and
`createdAt`, `encryptedName` and `nameNonce` may each be null. The three icon
fields (chapter 04 §4.16) are null for a vault whose icon was never set, and
absent from servers that predate vault icons; a reader MUST treat absent as
null.

**`POST /sync/vaults`** — request `{ vaultUuid, encryptedName, nameNonce }`
(`vaultUuid` 1–128 characters, the name fields 1–2048 and 1–128), response
`{ success: true }` (`apps/sync-server/src/routes/sync.ts:111-137`). It registers
a vault the account does not hold yet or renames one it does, so a repeat is not
an error. `encryptedName` is the name sealed with XChaCha20-Poly1305 under the
vault key (chapter 01 §1.6) with `vault-name-v1:<vaultUuid>` as associated data,
ciphertext and nonce in standard base64
(`crates/memry-core/src/crypto/vault_name.rs:26-31`, `:42-55`). It answers `402`
without an active sync entitlement
(`apps/sync-server/src/routes/sync.ts:118-121`) and `402 SYNC_VAULT_LIMIT_EXCEEDED`
when the plan has no free vault slot (`ensureSyncVaultAllowed`,
`apps/sync-server/src/services/entitlements.ts`). A client keeps `vaultUuid` within
`[A-Za-z0-9_-]`, because `DELETE /sync/vaults/:vaultId` accepts nothing else
(`:146`); a lowercase UUID is the usual choice.

**`PUT /sync/vaults/:vaultId/icon`** — request
`{ encryptedIcon: string | null, iconNonce: string | null, iconUpdatedAt: integer }`,
response `{ success: true, applied: boolean }`. Both icon fields set is an icon,
both null is a reset to the default; half an envelope is `400`. `iconUpdatedAt`
is the client's change time in epoch ms, and more than 24 hours past the server
clock is `400`. The write is last writer wins: it lands only when
`iconUpdatedAt` is greater than the stored one (`applied: false` otherwise), so
a stale replay never undoes a newer change. Like `DELETE`, the route sits above
the vault middleware (it must never create a vault row), answers `402` without
an active sync entitlement and `404` for a vault the caller does not own.

A client reconciles on every vault list refresh: a local change not yet
accepted is pushed when it is newer than `iconUpdatedAt`; an account copy newer
than the local one is adopted. A client that failed to push keeps the change
pending and retries on the next refresh
(`crates/memry-desktop/src/account/vault_directory.rs:166-169`, `sync_vault_icon`).

A reader that cannot find the id field MUST report a malformed response rather
than skip the row: skipping turns a field-name mismatch into "this account has
no vaults" against an account holding four, which is the same failure FR-032
names for a zero-row first page. The envelope is an object with a
`vaults` key, not a bare array; a reader that accepts only an array fails on
every account. This route is account-scoped and sits **above** the vault
middleware, so it takes no `X-Memry-Vault-Id`.

## 5.11.2 Inline payloads on `/sync/changes` (#2292)

**Normative.** `GET /sync/changes?inline=1` returns the page's payloads with
its refs, so a device woken by one small change applies it after one request
instead of two (`apps/sync-server/src/services/sync.ts:1111`).

- **Opt-in.** Without the `inline` query the response has no `inline` key and
  is byte-for-byte the pre-inline response. `inline` is absent or `1`; any
  other value is `400 VALIDATION_ERROR`, never a silently ignored parameter
  (`apps/sync-server/src/routes/sync.ts:367-370`). A server that predates the
  query ignores it, and the reader sees a page with no `inline`.
- **Page clamp.** An inline page holds at most `MAX_INLINE_CHANGES_LIMIT` (100)
  rows, whatever `limit` asked (clamped, never rejected, §5.10.1). A client
  reads `hasMore` and `nextCursor` as for any page.
- **What `inline` holds.** Each element is exactly what `POST /sync/pull`
  returns for that row, byte for byte, tombstones included (with `deletedAt`).
  `items`, `deleted`, `hasMore` and `nextCursor` keep their meaning: `inline`
  never replaces the ref listing, and a reader that ignores it stays correct.
- **Size.** A row is inlined only when its stored object is at most
  `INLINE_MAX_BLOB_BYTES` (64 KiB), so a response stays near 6.5 MB.
- **Coverage is by id.** `POST /sync/pull` ids are untyped (§5.12.1), so the
  server puts an id in `inline` only when every row this page holds for that
  id is in `inline` (`apps/sync-server/src/services/sync.ts:991-996`). A row
  the server cannot read (missing blob, missing signer metadata, corrupt
  stored data) takes its whole id out of `inline`; the page still answers 200
  (`apps/sync-server/src/services/sync.ts:1016-1039`).
- **Reader.** The reader MUST pull, with `POST /sync/pull`, every page id
  (`items` ∪ `deleted`) that no `inline` element names, and only those
  (`crates/memry-core/src/sync/changes_page.rs:44`). It MUST NOT infer
  which ids were inlined from `size`. Inline and pulled items of a page are
  applied as one page: the same per-item validation (§5.14), the same apply
  order across both sources (§5.13), and `nextCursor` stored only after the
  whole page applied (§5.11). A remainder `/sync/pull` that is not a pull
  envelope refuses the page even when inline items exist (§5.14).
- **When to ask.** A client SHOULD ask only on the first page of an
  incremental pull, not during a first sync: an inline page carries a fifth of
  the refs of a 500-ref page, so asking on every page moves backlog load onto
  the `sync_changes` rate limit. The Electron desktop asks on the first page
  of a pull outside a full sync, which is the socket wake and the periodic
  pull; startup, "Sync now" and a first sync are full syncs and do not ask. The
  Rust core
  asks on the first page of a pull that starts from a stored cursor, and not
  on a first sync or a pull from no cursor, both of which read backlog
  (`crates/memry-core/src/sync/pull.rs` `pull_first_page`, #2304).
- **With `note_body`.** A request may both ask `inline=1` and declare
  `note_body` (#2295, §5.3). The page is then one merged page of records and
  body rows, clamped to 100 rows, and it carries both `inline` and
  `noteBodies`. `inline` covers only record rows the page serves, read after
  the page is closed, so it never names a row past `nextCursor`; `noteBodies`
  is exactly what the same request without `inline` would return.

## 5.12 Tombstones

**Normative.** `GET /sync/changes` returns
`{ items, deleted, hasMore, nextCursor }`
(`packages/contracts/src/sync-api.ts:450-455`).

- The client **unions `deleted` ids into the `/sync/pull` request for the same
  page**, minus the ids an `inline` element already delivered (§5.11.2)
  (`packages/sync-client/src/pull/engine.ts:350`), because tombstones
  arrive as **full signed items** and a set `deletedAt` is the delete signal
  (`packages/sync-client/src/pull/engine.ts:27-28`).
- **A present `deletedAt` overrides the declared `operation`**
  (`packages/sync-client/src/pull/engine.ts:229`).
- Tombstone bodies are **never applied** (`packages/sync-client/src/pull/engine.ts:230-240`).
  A `note` or `journal` tombstone is read only for its optional
  `bodyStateVector` (§5.8, #3037).
- An id in `deleted` has **no type and no signature on the wire**, so it is
  not a delete: §5.12.1 says what it may do. `packages/sync-client` predates
  that rule and still marks any existing row deleted and otherwise records a
  bare tombstone (`packages/sync-client/src/pull/engine.ts:413-416`).

### 5.12.1 Untyped `deleted` ids and a subset subscriber — Q05.2

**Normative.** An id in `deleted` is not a delete. It carries no type and no
signature, and the server is untrusted, so it only names an id the client
fetches with POST `/sync/pull` (§5.12). The server lists a tombstone row's id
there (`apps/sync-server/src/services/sync.ts:1481`) and answers the pull with
that row's signed delete, or with a purged marker when the client declared
`purged_tombstones` (`apps/sync-server/src/services/sync.ts:1677-1678`, §5.12.3).

- An id in `deleted` MUST delete only through a typed delete on the same page
  that verified under §5.14, or an attested purged marker (§5.12.3).
- An id in `deleted` for which the pull returned no item, or returned an item
  the client refused (§5.14), MUST delete nothing and record nothing. It is not
  an error and it does not stop the page; a client SHOULD log it with the page
  cursor. A refused item never falls through to a delete by id.
- The same rule holds for any id a client pulls because the server left it out,
  such as a pack-held row the manifest reconcile finds unlisted (chapter 08
  §8.10, Closing checks, rule 2): absence and silence are no evidence of a
  delete.

Rust core manifest reconcile: `crates/memry-core/src/sync/first_sync/reconcile.rs:105`
pulls each unlisted row by id, declaring `purged_tombstones`
(`crates/memry-core/src/sync/pull/shared_apply.rs:49-52`), so only what that pull
verifies deletes: a signed delete, or a marker for a row it asked about whose
attestation verifies (`crates/memry-core/src/sync/purged_markers.rs:55`, `:156-169`,
`delete_attestation::verify`).
It keeps and logs the rest (`reconcile.rs:115-124`). Rust core page pull: every
pulled delete opens and verifies before it applies
(`crates/memry-core/src/sync/pull_decode.rs:55`);
`crates/memry-core/src/sync/pull.rs:440-449` counts and logs the uncovered ids
and `:471` applies none. The core's first sync refs pass pulls `deleted` ids
100 at a time across pages, queues the remainder durably in the transaction
that moves the page's cursor (`crates/memry-core/src/sync/first_sync.rs:522-529`),
applies only what that pull verified, and logs the uncovered ids with the page
cursor (`crates/memry-core/src/sync/first_sync/deleted_ids.rs:81-85`,
`crates/memry-core/src/sync/first_sync.rs:487-494`), so a bare id records
nothing (#5338, #5340, #5405, #5469). After record packs, while the manifest
reconcile is still to run, the refs pass pulls none: the reconcile pulls every
pack-held row the manifest does not list in the same request as the rows it
lists (`crates/memry-core/src/sync/first_sync/reconcile.rs:92-106`), and a
metadata-only row is pulled by pass two. A stale row an attested marker names
is the reconcile's, above.

A client MUST NOT attempt to infer the type from the id shape: chapter 13 §13.6
records that `tag_definition` ids are tag names and `folder_config` ids are
folder paths, so id shapes are not disjoint across types.

**Disposition of Q05.2: answered** (this section).

## 5.13 Apply order

**Normative.** `PULL_APPLY_ORDER` assigns a rank and **everything unlisted
defaults to rank 1** (`packages/sync-client/src/pull/engine.ts:40-55`):

| Rank | Types                                                                                                       |
| ---- | ----------------------------------------------------------------------------------------------------------- |
| 0    | `project`, `folder_config`, `tag_definition`, `filter`, `settings`, `calendar_source`, `agent_conversation` |
| 1    | everything not listed                                                                                       |
| 2    | `task`, `agent_message`, `calendar_event`, `calendar_external_event`                                        |
| 3    | `calendar_binding`                                                                                          |

**The sort MUST be stable within a rank**
(`packages/sync-client/src/pull/engine.ts:57-58` uses a comparator that returns 0
for equal ranks over a copied array).

## 5.14 Failure isolation

**Normative.** Schema validation is **per item, not per page**: one malformed
item is recorded corrupt and skipped, never allowed to poison its 99 page-mates
(`packages/sync-client/src/pull/engine.ts:172-179`, `:208-226`). The reason is on
record: a whole-page `safeParse` drops the page, and on a first sync that wedges
every item sharing a chunk with one bad row.

- A page whose envelope is **not a pull envelope at all** MUST NOT advance the
  cursor; the run is refused (#2285). Such a body is a server contract
  regression, not a poisoned item: it is fixed on the server, and the page must
  still be there to re-pull when it is. Dropping it lost every item on the page.
  Rust core: `crates/memry-core/src/sync/pull.rs:416-425`, which applies
  nothing from the page and keeps the cursor.
  The shared pull engine (`packages/sync-client/src/pull/engine.ts:199-205`)
  still drops and advances.
- An item that fails its schema (the envelope schema, or the handler's payload
  schema) is recorded, not dropped: the cursor moves on, and the client
  re-fetches it by id after an app update (#2285).
- **A pulled delete verifies before it deletes** (#5334). The server is
  untrusted, so an item whose `deletedAt` is set, or whose `operation` is
  `delete`, MUST open like any other item, its signature verified under the
  key the device directory holds for its `signerDeviceId`, before it is
  applied. A delete with no key for its signer, a signature that does not
  verify, or a payload that does not decrypt is **one corrupt item** under
  this section's rules: it deletes nothing, records no tombstone clock, and
  never costs its page-mates; a signature that does not verify also counts
  toward the quarantine. There is no unsigned delete to accept: the pull item
  schema requires `signature` (`packages/contracts/src/sync-api.ts:846`,
  `:854`). Rust core: every pulled item, a delete included, opens through
  `crates/memry-core/src/sync/pull_decode.rs:55` before `:62` reads it as a
  delete.
- **A refused delete MUST NOT delete through its id.** When the server also
  lists a refused item's id in `deleted`, the id deletes nothing (§5.12.1):
  the corrupt count is the item's only outcome. Rust core:
  `crates/memry-core/src/sync/pull.rs:447-451` counts such an id as bare and
  `:453-456` logs it as ignored.
- `purgedTombstones` and `blobMissing` entries are validated one by one, like
  items: a malformed entry is refused on its own and never costs its siblings or
  the page (#2302).
- **The breaker**: if a page yielded zero decoded items, produced at least one
  new corrupt item, and asked for at least one id, the cursor advances past the
  page but the run is **refused** so no success state is written
  (`packages/sync-client/src/pull/engine.ts:365-371`).

A conforming client MUST implement all of these behaviours. Advancing the cursor
without reporting the refusal loses data silently; refusing without advancing the
cursor on a poisoned page (the breaker) wedges the device on that page forever.
The non-envelope case is the exception because the fault is on the server.

### 5.12.2 How a bare tombstone is stored

**Superseded by §5.12.1 for new data.** A conforming client files no new bare
tombstone: an id in `deleted` with no verified delete records nothing. The Rust
core still honours a bare tombstone an older build filed: it is a `sync_items`
row of type `_tombstone` (`crates/memry-core/src/sync/store.rs:31`), checked
before an apply (`crates/memry-core/src/sync/store.rs:170`,
`crates/memry-core/src/sync/apply.rs:264`). The rest of this
section describes those rows.

§5.12.1 establishes that a `deleted[]` entry is an **id with no
type**, while every other piece of client bookkeeping is keyed `(type, id)`.
The two were never reconciled, which left "where does this row go" unanswered.

A bare tombstone is recorded **keyed by id alone**, in a set consulted by id
before any apply. It is not stored as a row of the typed projection it might
have belonged to, because the type is exactly what the server did not send and
guessing it would resurrect the item under the wrong one.

The ordering matters and is the reason the rule exists: the tombstone check runs
**before** an apply, so an item that arrives on a later page — a re-delivery, or
a stale write from a device that had not seen the delete — does not resurrect
locally. A client that recorded the tombstone only against a typed row it
already had would lose the guarantee for any id it had never seen.

### 5.12.3 Purged tombstones (#2302)

**Normative.** A tombstone's signed payload is kept for the user's
`version_history_days` (0 when the user has no entitlement row). After that the
server sheds the payload (the R2 object, `signature`, `content_hash`, and
`size_bytes`, which is refunded) but **keeps the row as a marker**: `deleted_at`,
`clock`, `server_cursor` and the `(type, id)` identity stay
(`apps/sync-server/src/services/cleanup.ts`, `cleanupExpiredTombstones`;
migration `0013_sync_items_tombstone_marker.sql`). The server never deletes a
`sync_items` row on retention.

- **A marker is visible only to a client that declares `purged_tombstones`**
  in `X-Memry-Sync-Types` (§5.3). For that client it appears in
  `GET /sync/changes` `deleted`, except on a request with `cursor = 0`: a fresh
  or reset device gains nothing from it and must not delete rows it restored
  locally. Every other client (older desktops, the shared sync-client, the Rust
  core's feed pull) never sees a marker on the read side, exactly as when the old
  cleanup hard-deleted the row. The Rust core declares `purged_tombstones` only
  on the manifest reconcile's pull by id (chapter 08 §8.10), which applies a
  marker only when its attestation verifies. The id is not in `deleted`, so no client applies it as
  an untyped §5.12.1 tombstone. A marker is excluded from the manifest for
  everyone.
- The marker is the row with `deleted_at` set and `blob_key = ''`.
  `payload_purged_at` only records when the payload was shed: a worker rolled
  back past #2302 can re-delete over a marker without clearing it, and that row
  holds a signed payload again, so it is served signed and shed again.
- The shed deletes each user's objects in one bulk R2 call and marks only rows
  whose object delete succeeded; a failed delete leaves them for the next tick.
  It sheds at most 200 rows for 20 users per tick, because the cron invocation
  shares its subrequest budget with pack backfill.
- It still refuses a stale push with `SYNC_DELETE_WINS` or `SYNC_REPLAY_DETECTED`
  (§5.7, §5.8), for every client, declared or not. A push whose clock happens strictly after the marker's re-creates
  the item as before, and reserves its full size.
- **Re-create after the purge.** A push with `operation: 'create'` over a
  marker is accepted as a new version, with a fresh size reservation and
  without the §5.7 and §5.8 checks, **only** for types whose id legitimately
  comes back after a delete (`apps/sync-server/src/services/sync.ts`,
  `RECREATABLE_AFTER_PURGE_ITEM_TYPES`), for one of two reasons:
  - the id is derived from user-visible data, so re-creating the thing
    re-creates the id: `journal` (`j<YYYY-MM-DD>`), `tag_definition` and
    `property_definition` (the name), `folder_config` (the path),
    `canvas_folder` (`cvf_<path>`), `bookmark` (`bmk_<type>_<id>`),
    `calendar_source`, `calendar_external_event` and `calendar_binding`
    (provider-derived ids);
  - the id is carried in a file the user can restore: a `note`'s id lives in
    its frontmatter, so restoring a deleted note file from a backup or the OS
    trash re-creates the same id.

  Such a create carries a fresh clock that the old tombstone's clock
  dominates, so without this rule the marker would refuse it forever and the
  item would never reach another device. Every other clock-required type mints
  random ids that live only in the database, so a same-id `create` over its
  marker can only be a stale resurrection and is refused. `update` and
  `delete` over a marker, and every push against a tombstone still inside
  retention, follow §5.7 and §5.8 unchanged. `settings` has no required clock
  and was never refused.

- `POST /sync/pull` returns it in `purgedTombstones` to a declaring client (and
  leaves it out for any other), never in `items`, and never reads R2 for it. A tombstone row whose blob is gone before it is marked is
  served the same way: a delete does not need its bytes.
- `?inline=1` never inlines a marker; its id is left to `POST /sync/pull`.

A purged tombstone entry has no record signature. It carries the deleting
device's delete attestation (chapter 04 §4.8.4, #2408) when there is one:

| Field                | Type                                                           |
| -------------------- | -------------------------------------------------------------- |
| `id`                 | string                                                         |
| `type`               | `RecordSyncItemType`                                           |
| `deletedAt`          | non-negative integer, as the deleting device pushed it         |
| `clock?`             | vector clock; absent for a legacy tombstone stored without one |
| `serverCursor`       | non-negative integer, the row's `server_cursor`                |
| `signerDeviceId?`    | string; the device that attested the delete                    |
| `deleteAttestation?` | base64; present together with `signerDeviceId`, or neither     |

The server serves the two attestation fields only together, only when the row
holds both, which it does only for a delete whose push carried a verified
attestation (migration `0015_sync_items_delete_attestation.sql`). They ride on
the `purged_tombstones` capability; no other token gates them.

A conforming client:

- MUST apply a purged tombstone only if this request named its id, its type is
  in `RECORD_CLOCK_REQUIRED_ITEM_TYPES`, and it carries a non-empty clock. Any
  other entry is refused and applies nothing: without a clock the handler guard
  cannot run and the delete would be unconditional.
- MUST apply an admitted entry only if its `deleteAttestation` verifies under
  the signing key of `signerDeviceId` over the entry's **own** `type`, `id`,
  `clock` and `deletedAt` (#2408): v2 bound to the vault this device syncs, or
  v1 (chapter 04 §4.8.4, #5247). A v2 attestation from another vault is a
  signature that does not verify. An entry with no attestation, half of one,
  a signer that a completed device-key lookup does not name, or a signature
  that does not verify is refused,
  logged and never applied; the cursor still advances. Every marker shed before
  #2408, and every delete an old client pushed, is such an entry: **it is
  always refused.** No local evidence can stand in for the signature, because
  the only clock to compare against is the one the server asserts.
- MUST NOT turn a failure to obtain the signer's key (no session token, a
  network error, an unreadable device list) into a refusal: the page fails and
  the cursor holds, so the entry is verified on a later pull. Once refused, the
  cursor has passed the marker and the delete is lost for this device.
- MUST compare `deletedAt` with local timestamps in one unit: it is served as
  pushed, seconds from the desktop and milliseconds from the Rust core.
- MUST NOT apply an admitted entry to a local row that has no clock or an empty
  clock: the handler guard would be skipped and the unsigned delete would be
  unconditional (a restored vault folder, a tag minted from note usage).
- For a `RECREATABLE_AFTER_PURGE_ITEM_TYPES` item, MUST NOT apply it while the
  item has a queued create or update, or when the local row was created or
  modified after the entry's `deletedAt`. That is a re-create or a restore,
  which the server accepts over the marker; deleting it first would lose it.
- SHOULD refuse an entry whose clock names a device id that appears neither in
  the local row's clock nor among the account's devices the client knows.
- SHOULD apply no purged tombstone during a pull run that started from cursor 0
  (a fresh or reset device), since only the first page of such a run comes from
  cursor 0.
- Otherwise MUST apply the entry exactly as it applies a signed tombstone with
  the same clock, under the §5.8 client rule: a local clock strictly after the
  tombstone keeps the item.
- MUST NOT delete a local row, or skip re-uploading it, because the server does
  not list it. Absence carries no clock, and every read path has legitimate
  absences (a partial manifest, a type the server does not serve, a lost blob,
  a tombstone purged before #2302). Chapter 08 §8.10 makes one exception: a
  live record the device took from a pack and never changed, which a complete
  manifest read after the pack does not list.

Rust core: `crates/memry-core/src/sync/hardening/purged.rs` admits entries
(`:177`, `:195`), verifies each attestation (`:265`, `:292`) under the key its
`SignerKeys` resolves for the signer (`:245-262`), applies the local refusals
(`:314`), and only then maps an attested entry to the apply input a signed
tombstone produces. Its desktop declaration declares `purged_tombstones`
(`crates/memry-core/src/protocol/types.rs:190-197`). A corrupt-item refetch counts an unattested entry as
`missing`, like an entry the envelope refused.

The Rust core's desktop driver declares it too (`Declaration::desktop`,
`crates/memry-core/src/protocol/types.rs:190`, byte for byte Electron's
`SYNC_TYPES_HEADER_VALUE`) and applies markers by the same rules in
`crates/memry-core/src/sync/hardening/purged.rs`: admission (`:194`), the
attestation under the signer's key from the driver's device directory,
refetched once per run when the signer is not in it, a failed refetch failing
the page with the cursor held (`crates/memry-core/src/sync/driver/cipher.rs:171`;
`purged.rs:264`), the local refusals over the item's `sync_items` row
(`purged.rs:313`), then the signed-tombstone apply. An id a
`purgedTombstones` entry names deletes only through that entry's attested
marker, never as a bare `deleted` id (§5.12.1;
`crates/memry-core/src/sync/pull.rs:437`, `:443-450`). A run that started from cursor 0
applies none until a page lands at the head, a refused one included, since the
cursor moves past it (`crates/memry-core/src/sync/pull/items.rs:120-122`). The core keeps
that state in `meta` (`sync.purged_from_zero`, `purged.rs:67`), set when a page
is read from cursor 0 and cleared in the transaction that lands the head
(`crates/memry-core/src/sync/note_body_feed.rs:439`), so it holds across the
passes of a long run and across a restart. Its first
sync's refs pass fetches every `deleted` id, and only the verified typed delete
or attested marker that fetch returns deletes
(`crates/memry-core/src/sync/first_sync/deleted_ids.rs:62-93`). That pass reads
the feed without the token (`crates/memry-core/src/sync/first_sync.rs:459-462`);
its manifest reconcile pulls by id declaring `purged_tombstones` (§5.12.1). iOS
(`Declaration::subscribed`) and the shared sync-client do not declare it on the
feed (#2304), so they never see a marker there; an iOS device that missed a
delete keeps its copy locally (a bare id in `deleted` deletes nothing,
§5.12.1), and the marker stops a push of it from reaching the server.
The Rust core produces attestations on every attestable delete it pushes
(`crates/memry-core/src/protocol/delete_attestation.rs`).

The Rust core meets the re-upload rule above for `note`, `journal` and
`bookmark` only after it asks the server by id
(`PROBED`, `crates/memry-core/src/sync/hardening/manifest.rs:98`, §5.15, #4785).
A run from cursor 0 is never served the markers below its cursor, a first
sync's refs pass reads the feed without the token, and a marker the pull skipped
or refused leaves no trace, so a note another device deleted can look like a
lost create, and the server would accept its `create` over the marker. Before
it queues one, the manifest check sends `POST /sync/pull` for the id, which
serves a marker whatever the cursor (`manifest.rs:260`), and applies nothing
it reads:

- A tombstone or a marker: no `create`. The local row stays live. Its clock is
  recorded only when a device signed it: a marker the pull's own admission and
  attestation accept (`purged.rs:194`, `:264`; `manifest.rs:322`), or a
  tombstone whose envelope signature verifies under its signer's key
  (`manifest.rs:302`). The server is untrusted, and a recorded clock is signed
  into a re-created journal day
  (`crates/memry-core/src/domain/recreate.rs:37`). An unverified answer records
  nothing, and the row is asked about again when the window comes round to it
  (below). A clock is
  recorded for the id in the row's own spelling, for these three types only,
  never `folder_config`, whose recorded clock reads as a deleted folder
  (`manifest.rs:397-402`; `crates/memry-core/src/domain/folders.rs:223`).
- A live row or a lost blob: no `create`.
- Nothing named: `create` (`manifest.rs:379`), and a body snapshot of a note or
  journal (`crates/memry-core/src/sync/driver/repairs.rs:27`).
- A failed request: nothing of these types is queued (`manifest.rs:238-242`).
  The check has already moved its start past the rows it asked
  (`manifest.rs:175-184`), so they are asked again when the window comes round
  to them, within ceil(N / 1,000) checks (below; `manifest.rs:38-41`), not
  necessarily at the next check.

A row whose recorded delete clock its own clock does not follow is not asked
about (`manifest.rs:415`, Electron's `isNoteKnownDeleted`). Each row is asked
about at most once per check, so once per 30 minutes, and one check asks about
at most 1,000 rows, ten requests (`MAX_PROBED`, `manifest.rs:102`, `:526`). The
rows are taken in `(type, id)` order (`:500`), starting after the last row the
previous check asked and wrapping around (`:518-521`), so of N rows each is asked
within ceil(N / 1,000) checks, even when rows that never resolve (an
unattested marker, an unknown signer) come first. A delete landing between
the answer and the push is a signed tombstone, which §5.8 refuses; the core keeps
its row live for these three types and asks again at the next check
(`crates/memry-core/src/sync/push.rs:386-390`). Electron re-uploads without asking
and keeps the hole described under residual risks
(`crates/memry-core/tests/sync_hardening_purged.rs:562`,
`a_note_whose_marker_a_run_from_zero_skipped_is_not_reuploaded`;
`crates/memry-desktop/tests/sync_disk_harness/reupload.rs`).

The Rust core pushes `create` only for a `property_definition` the user creates
(`crates/memry-core/src/domain/property_admin/records.rs:117`), so the server
re-creates it over a marker. Its other writes go as `update`, a learned
property type's promotion included
(`crates/memry-core/src/domain/property_admin/learned.rs:103`). The server
refuses that promotion over a marker with `SYNC_DELETE_WINS`, and the core
tombstones the local record in the same transaction as the ack
(`crates/memry-core/src/sync/push.rs:386-393`,
`crates/memry-core/src/sync/push/delete_wins.rs:17-45`), unless a newer local change is
queued for it. A learned name therefore never brings back a deleted definition
(#4025).

The desktop's sync pass also makes a record of every `.memry/properties.md`
definition whose name has no record, live, deleted or one this device cannot
read (`crates/memry-core/src/domain/property_admin/mirror.rs:101`), and queues it
as `create` (`crates/memry-desktop-kernel/src/notes/property_definitions/seed.rs:67-100`,
#4099), as Electron's `seedUnclocked` pushes the row its file rebuild leaves
with no clock. It runs after the pull, so a record or a tombstone the pull delivered wins over
the file's definition, as Electron's pull applies over a row with no clock
(`crates/memry-core/src/domain/property_admin/mirror.rs:226`). Over a marker,
which the core never pulls and the desktop MUST NOT apply to a row with no clock
(above), the server re-creates it, as it re-creates Electron's.

**Residual risks.**

- A client that does not apply the marker (an old desktop, iOS until #2304, or
  a current desktop that refused it locally) still holds the item. Its manifest
  repair re-uploads it as `create`, which the server accepts over the marker
  for a recreatable type: the item comes back. The current desktop re-uploads
  only after a pull that delivered in the same run, and the pull is what
  applies the marker. This matches the pre-#2302 behaviour for these types.
  The Rust core's desktop driver asks the server by id before it re-uploads a
  `note`, `journal` or `bookmark` (above), so its repair never re-creates one
  over a marker. A row deleted before #2302 left no marker, and the server
  cannot tell it from a lost create: the core re-uploads it, as before.
- A re-create from a client that does not seed its clock (§5.8, #2409) stores a
  fresh clock that the old tombstone's clock dominated. A device offline past
  retention with the old version and a higher clock can overwrite the
  re-created item on its next update. A seeding client's re-create happens
  strictly after the tombstone and does not have this problem; the remaining
  sources are older desktops and iOS builds, a client that never saw the
  tombstone (markers are not served from cursor 0), and rows re-created before
  the upgrade.
- **Resolved for the desktop (#2408):** a purged tombstone used to be asserted
  by the server alone, so a malicious one could name a known device with a
  dominating clock and delete any note, task or journal. The desktop now
  applies only a device-attested delete. The trust root is the same as the
  record signature's: a server that can inject a fake device into
  `GET /auth/devices` can still forge either.
- A delete attested by a device that was revoked before this client cached its
  key is refused (`signer_unknown`): `GET /auth/devices` lists active devices
  only. The item stays, as for any refused entry.
- Every marker shed before #2408, and every delete from an old client, is
  refused for ever. That is the pre-#2302 outcome for a device that missed the
  delete. The core's first-sync reconcile counts the rows it keeps this way
  (`FirstSyncReport::reconcile_kept`), and an edit of one applies the delete
  instead of being sent (§5.8, #5406).
- Orphan repair trusts server absence: a parent the server serves as a refused
  purged tombstone counts as gone, exactly as a parent it omits, so the child is
  tombstoned. The attestation does not protect children of a parent the server
  claims is gone; a server that omits the parent achieves the same.

**Removing the re-create allowance.** A seeded create passes §5.7 and §5.8
without it, so the allowance only matters for the unseeded sources above. It
may be narrowed or removed only when both hold: `minWriteVersion` (chapter 11)
is past the first seeding release for desktop and for iOS, and a client that
holds no `T` for an id can learn the marker's clock (for example a per-item
rejection that carries it, followed by a re-seed and retry). Until then it
stays exactly as specified above.

### 5.12.4 Rows whose payload is lost (#2302)

**Normative.** When `POST /sync/pull` finds that a live row's R2 object is gone
while the row still points at it, it stamps `blob_missing_at` on the row and
returns `{ id, type, serverCursor }` in `blobMissing`. A 404 on a row that was
replaced after it was read is not a lost blob: the row is left out, as before,
and the replacement arrives at a later cursor. There is no background sweep:
the pull, which meets every lost blob a client actually needs, is what reports
it. Nothing deletes a row because of it. The next accepted push of the item
clears it, and nothing triggers that push automatically. A record pack writer
omits such a row, and the cursor-exact manifest reconcile of chapter 08
§8.10 sends a pack reader to this pull for it.

A conforming client records a `blobMissing` entry, applies nothing for it,
never treats it as a delete, keeps any local row, and advances the cursor
normally. The Electron desktop holds it in the schema-invalid ledger as kind `blob_missing`,
so the manifest check does not count the item as server-only (which would reset
the cursor to 0 on every check), and re-fetches it by id on the corrupt-item
cooldown. Orphan repair tombstones a child only on a positive "gone" answer for
its parent (requested and no live row served, or its delete applied here); a
parent in `blobMissing`, on the re-fetch cooldown, or in the schema-invalid
ledger keeps its children.

The Rust core's desktop driver is stricter: orphan repair tombstones a task or
an external event only when its parent is a tombstone here
(`crates/memry-core/src/sync/hardening/orphans.rs:154-158`), and a parent that
is only absent, requested by id and not served, keeps its children
(`orphans.rs:99-113`). A message of a deleted conversation is kept, as in
the Electron desktop (`orphans.rs:63`).
A parent's delete is not pushed while any row of its cascaded children's type
is queued, so a child moved out of the parent, or moved and then edited, is never
overtaken by the delete (`crates/memry-core/src/sync/outbox/claim.rs:104-107`).
The hold has no bound: a child row the server keeps rejecting holds the delete
until that child is edited or deleted. While a parent's own delete is still
queued, orphan repair leaves that parent's children alone, so a peer's new child
of it survives (`orphans.rs:209-228`).

## 5.15 The manifest, and the absence of a digest

**Normative.** `RecordSyncManifestSchema` carries `nextCursor` **only** on a
paginated response that has more rows; it is absent on the final page and on
every parameter-less legacy call
(`packages/contracts/src/sync-api.ts:439-448`).

**There is no integrity digest on the manifest.** The only integrity machinery on
this path is the per-item signature (chapter 04 §4.8) and, for packs, the pack's
own digests (chapter 08).

**The sync bookkeeping key is `(type, id)` and never `id` alone.** Some ids are
not UUIDs: `tag_definition` ids are tag names and `folder_config` ids are folder
paths (chapter 13 §13.6). An id-only key made a project and a tag both named
`inbox` share one entry and corrupt each other's state
(`crates/memry-core/src/storage/migrations/data/0001_baseline.sql:36-39`, `:54`).

The Rust core's desktop driver runs the manifest check at most every 30
minutes (`crates/memry-core/src/sync/hardening/manifest.rs:75`), diffs on
`(type, id)` with a note and a journal of one id as one item (`manifest.rs:442`),
pulls by id a live server row it holds no row of (`manifest.rs:478-483`, `:191`), and
queues as `create` a live clocked local row the server does not list, of the
types in `REUPLOADED` (`manifest.rs:79`). Of the types the server re-creates over
a purged tombstone it re-uploads only `note`, `journal` and `bookmark`
(`PROBED`, `manifest.rs:98`), and only after `POST /sync/pull` for the id names
nothing: a tombstone or a marker queues nothing and records its clock when a
device signed it, and a
failed request queues none, and its rows are asked again within ceil(N /
`MAX_PROBED`) checks of N asked rows, not necessarily the next
(`manifest.rs:38-41`, `:175-184`; §5.12.3, #4785). The Electron desktop
re-uploads those types without asking and has the resurrection hole.

After a check that listed every row and left nothing to retry (no refused or
quarantined listed row, no row to ask about), the core stores the highest
`serverCursor` it listed in the `meta` row `sync.manifest_watermark`
(`crates/memry-core/src/sync/hardening/manifest_watermark.rs:44`, #5861). The
next check lists only the rows above it (`GET /sync/manifest?limit=&cursor=`,
`apps/sync-server/src/services/sync.ts:1243`) and checks the server-only
direction alone, so an app reopen reads one page, not every page. It lists
every row instead when the stored value is missing, unreadable, of another
format version, vault or declaration, or written 24 hours or more ago or in
the future (`manifest_watermark.rs:88-93`), and when the listing from it names a
row at or below it, a row without its cursor, or a cursor that does not
advance (`crates/memry-core/src/sync/hardening/manifest.rs:167-172`). The
local-only direction needs every row, so data migration 0040's triggers delete
the watermark whenever a row other than `task_activity` leaves the outbox or
`sync_items`
(`crates/memry-core/src/storage/migrations/data/0041_manifest_watermark.sql:14`, `:20`).
A check replaces the watermark with its own token first and writes the next one
only after the rows it pulled committed and only while its token is still
there, so a crash or a failed check leaves no watermark
(`manifest_watermark.rs:105-121`).

## 5.16 Clock skew

**Normative.** `CLOCK_SKEW_THRESHOLD_SECONDS = 300`
(`MAX_CLOCK_SKEW_MS`, `crates/memry-desktop-kernel/src/sync/triggers.rs:22`, checked at
`crates/memry-desktop-kernel/src/sync/run_loop_pass.rs:259`), compared against the
`serverTime` every push response and `GET /sync/status` returns
(`packages/contracts/src/sync-api.ts:410`, `:466`).

Because JWT clock tolerance is **zero** (chapter 02 §2.2), a device more than a
token lifetime out of true fails every authenticated request with a 401 that
looks like a dead session. **A conforming client MUST compare its own clock
against `serverTime` and, when the difference exceeds 300 seconds, surface "this
device's clock is wrong" rather than "you have been signed out", and MUST NOT
consume its refresh-rejection budget (chapter 02 §2.10) chasing it.**

## 5.17 `ConflictResponseSchema` — Q05.5

`ConflictResponseSchema` (`packages/contracts/src/sync-api.ts:480-489`) and
`SYNC_VERSION_CONFLICT` (`apps/sync-server/src/lib/errors.ts:31`) both exist.
**No route returns either**: the only reference to the code outside the enum is a
telemetry classification branch
(`apps/sync-server/src/services/sync-telemetry.ts:188`), and no client reads the
schema.

**Normative — this is a dead path.** Conflicts are resolved by the clock rules of
§5.7 and §5.8 on the server, and by chapter 06 on the client; there is no
server-mediated conflict response. A conforming client MUST NOT implement a
handler for it, and MUST tolerate the code arriving (chapter 00 §0.5.1).

**Disposition of Q05.5: answered** (this section).
