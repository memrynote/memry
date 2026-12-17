# 10 — The bootstrap session

**Status**: normative. Every normative sentence carries a `path:line` citation
(chapter 00 §0.1).

## 10.1 What it is, and what it is not

**Normative.** A bootstrap session is an **elevated-throughput window** a fresh
device opens while it pulls an entire vault for the first time
(`packages/contracts/src/bootstrap-api.ts:6-7`).

**It only ever widens server rate ceilings. A missing, expired or forged token
degrades to steady-state behaviour byte for byte and can never fail an unrelated
request** (`packages/contracts/src/bootstrap-api.ts:13-16`).

It is **not** required (§10.6), carries **no** data the ordinary endpoints do
not, and changes **nothing** about the pull shape.

## 10.2 Routes

**Normative** (`apps/sync-server/src/routes/bootstrap.ts`, mounted at
`/sync/bootstrap`, `apps/sync-server/src/index.ts:240`):

| Method | Path                    | Purpose             | Line   |
| ------ | ----------------------- | ------------------- | ------ |
| POST   | `/sync/bootstrap`       | open                | `:89`  |
| POST   | `/sync/bootstrap/renew` | extend              | `:179` |
| POST   | `/sync/bootstrap/close` | end; **idempotent** | `:198` |

All three sit behind auth, the client gate (chapter 11), the paid gate and the
sync-types middleware (`apps/sync-server/src/routes/bootstrap.ts:38-41`), and
share one rate limiter of **30 requests per 60 s**, device-keyed
(`apps/sync-server/src/routes/bootstrap.ts:48-49`).

Renew and close name their session only through the `X-Memry-Bootstrap-Token`
header (§10.3), with an empty body (`apps/sync-server/src/routes/bootstrap.ts:179-196`,
`:198-207`).

## 10.3 The header

**Normative.** `X-Memry-Bootstrap-Token`
(`packages/contracts/src/bootstrap-api.ts:20`), carrying the `token` from the
open response **verbatim** (`packages/contracts/src/bootstrap-api.ts:23`). A
token only widens rate ceilings (`packages/contracts/src/bootstrap-api.ts:13-16`).

**Normative.** `POST /sync/bootstrap/renew` and `POST /sync/bootstrap/close`
MUST carry the session's token in `X-Memry-Bootstrap-Token`
(`apps/sync-server/src/routes/bootstrap.ts:186`, `:203`). A request without it
is answered `401 BOOTSTRAP_SESSION_INVALID`
(`apps/sync-server/src/routes/bootstrap.ts:69-78`), and a close without it
leaves the session holding its concurrency slot until the token expires.

**Old servers ignore it and old clients never send it**
(`packages/contracts/src/bootstrap-api.ts:10-12`), which is what makes the whole
feature additive.

## 10.4 The open response

**Normative** (`packages/contracts/src/bootstrap-api.ts:54-85`):

```
{ session: { token, expiresAt, ttlSeconds },
  manifest: { items: [{id, type, version, modifiedAt, size}], nextCursor?, serverTime },
  tailCursor,
  attachments?: { chunkHashes: string[], nextChunkCursor? },
  packs: PackSummary[], packsNextCursor?, coverage? }
```

| Field                         | Rule                                                                                                                                                                                                                                                  |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session.expiresAt`           | epoch seconds at which the token stops being honoured (`:25-26`)                                                                                                                                                                                      |
| `session.ttlSeconds`          | mirrors `exp - iat`, for renewal scheduling (`:27-28`)                                                                                                                                                                                                |
| `manifest`                    | **the first page** of the paginated manifest service, at `MAX_MANIFEST_PAGE_LIMIT`, **never the whole vault** (`:36-37`; `apps/sync-server/src/routes/bootstrap.ts:101-111`)                                                                          |
| `tailCursor`                  | the current `MAX(server_cursor)`, so the client knows when its pull has caught up (`:37-38`; `apps/sync-server/src/routes/bootstrap.ts:113-117`, absent rows give `0` at `:171`)                                                                      |
| `packs`                       | the first page of `GET /sync/packs`, `PackSummarySchema` entries newest first, at `MAX_PACK_PAGE_LIMIT` = 50 (`:39-47`, `:82`; `apps/sync-server/src/routes/bootstrap.ts:148-156`, `:173`). Always present; `[]` from a server before step 07 (#5230) |
| `packsNextCursor`             | that page's `nextCursor`, absent on the last page; the client continues with `GET /sync/packs?cursor=` (`:83`; `apps/sync-server/src/routes/bootstrap.ts:174`; chapter 08 §8.9)                                                                       |
| `coverage`                    | that page's coverage statement, read in the same D1 batch (`:84`; `apps/sync-server/src/routes/bootstrap.ts:175`; chapter 08 §8.10). Absent from a server before step 07, which means nothing is covered                                              |
| `attachments`                 | **informational only**, absent entirely on deployments that cannot presign (`:48-52`); `chunkHashes` is a first keyset page of at most `CHUNK_HASH_PAGE_LIMIT = 512` (`apps/sync-server/src/routes/bootstrap.ts:54`, `:131-136`)                      |
| `attachments.nextChunkCursor` | **names where a continuation page would start; no continuation endpoint exists** (`:73-79`)                                                                                                                                                           |

**A client MUST NOT treat `attachments.chunkHashes` as a complete inventory**,
and MUST NOT treat `packs: []` without `coverage` as meaning the vault has no
packs: a server before step 07 sends it, and the client lists them with
`GET /sync/packs` (chapter 08 §8.9). A client without a session reads the same
page and statement from the listing.

**An uncovered kind: never wait.** After the response, the open starts a
backfill chain for every kind a build can extend, on `PACK_BACKFILL_QUEUE`, at
most once per vault and kind every 15 minutes (`BOOTSTRAP_ENQUEUE_SKIP_SECONDS`,
held in `pack_bootstrap_enqueues`; a failed send gives the start back)
(`apps/sync-server/src/services/pack-coverage.ts:68`, `:156-193`, `:203`). A client MUST
NOT wait for it. It applies the
packs it has, and takes everything outside the stated coverage item by item:
the feed tail from the start chapter 08 §8.10 gives, and the closing checks.
That is never slower than a bootstrap without packs, and it waits on nothing
the client cannot bound. A client MAY wait only for a bounded time it can show
is shorter than the item-by-item path, and no client does today. The server
logs one line per open with each kind's coverage, its uncovered row count
(counted up to `COVERAGE_COUNT_CAP` = 256) and the reason (`cache_only`, `never_packed`, `unanchored`, `tail`).
For a vault named by `PACK_COVERAGE_DISABLED` (chapter 08 §8.10, **Rollback
switch**) the open answers `packs: []` and `coverage: []`, starts no chain,
and its log line carries `coverageDisabled: true`
(`apps/sync-server/src/services/pack-coverage.ts:211`, `:223`).

## 10.5 Errors, and the fallback rule

**Normative** (`apps/sync-server/src/lib/errors.ts:68-73`; statuses from chapter
00 §0.5):

| Code                          | Status | Meaning                                                                                                        |
| ----------------------------- | ------ | -------------------------------------------------------------------------------------------------------------- |
| `BOOTSTRAP_NOT_ELIGIBLE`      | 409    | this device already pulled this vault and is past the resume window (§10.9)                                    |
| `BOOTSTRAP_SESSION_LIMIT`     | 429    | the per-user concurrent cap                                                                                    |
| `BOOTSTRAP_SESSION_INVALID`   | 401    | missing, expired, forged or revoked token (missing: `apps/sync-server/src/routes/bootstrap.ts:69-78`)          |
| `BOOTSTRAP_IDENTITY_MISMATCH` | 403    | a valid token presented by another authenticated context; renewal and close require the session's own identity |
| `BOOTSTRAP_SESSION_EXPIRED`   | 403    | the absolute maximum lifetime is spent                                                                         |
| `BOOTSTRAP_UNAVAILABLE`       | 501    | the deployment has no HMAC key configured (`apps/sync-server/src/routes/bootstrap.ts:56-67`)                   |

**The fallback rule, normative and absolute: a client treats _any_ open failure —
including a `404` from a server that does not mount these routes — as "no
bootstrap" and falls back silently to steady-state pacing**
(`apps/sync-server/src/routes/bootstrap.ts:31-33`). It MUST NOT surface any of
these to the user, MUST NOT retry beyond its ordinary transport retry, and MUST
NOT block the first sync on one.

## 10.6 Is a session required — Q10.1

**Normative — it is an optimisation and is never required.**

The Rust core, which the Tauri desktop runs, opens one for every first sync
and stays silent on any failure (`crates/memry-core/src/sync/driver/mod.rs:301`,
`:438`; `crates/memry-core/src/api/sync/mod.rs:463-470`;
`crates/memry-core/src/sync/first_sync.rs:332-339`). The Electron desktop
(frozen) opens one only on a fresh device and swallows every failure. The
platform-free engine never calls it.

**The only consequence of never calling it is unelevated pull ceilings** (§10.7).

### 10.6.1 SC-007 arithmetic without a session

A 10 000-item vault, steady state:

- the refs pass runs `GET /sync/changes`. At 100 items a page that is
  100 calls at 60/min ≈ **1.7 minutes for refs alone**. At the server's permitted
  `limit ≤ 500` (chapter 05 §5.10), which the Rust core requests
  (`PULL_PAGE_LIMIT = 500`, `crates/memry-core/src/sync/pull.rs:73`), it is
  **20 calls**, well under a minute.
- metadata pull is 100 ids per call at 120/min, under a minute.
- a full body sweep of 10 000 notes is roughly **17 minutes unelevated** against
  **3.3 minutes elevated**.

**Core obligation.** Meet FR-028 and SC-007 for the **whole vault**, from packs
first: record packs and the feed for every note record, then the body pack phase,
which settles or owes every live document
(`crates/memry-core/src/sync/first_sync.rs:7-13`). A vault the packs fully cover
takes every body from them and owes nothing. The recent window is the
partial-coverage path only: the first sync pulls the owed documents inside it
(`crates/memry-core/src/sync/first_sync/body_pass.rs:100-112`), and the shell then
drains the rest in the foreground, at most `DRAIN_ROUND_DOCUMENTS = 400` owed
documents a round, until none is owed
(`crates/memry-core/src/sync/body_drain.rs:1-34`). `/sync/changes` runs at
`limit=500`. The session is never required: a client SHOULD still open one, as
the Rust core does, because it is one cheap call with a silent fallback, and the drain
opens one per round. A `501` on a staging deployment means "no bootstrap
configured", not a client bug.

**Disposition of Q10.1: answered (an optimisation, never required).**

## 10.7 Elevation multipliers

**Normative** (`apps/sync-server/src/services/bootstrap-session.ts:248-256`; `crdt_manifest` `:255`).
**A bucket not in this map is never elevated**, and the limiter clamps with
`Math.max(multiplier, 1)` and treats a non-finite value as no elevation, so
**elevation can only ever widen** (`apps/sync-server/src/middleware/rate-limit.ts:91-92`).

| Bucket            | Steady state                                            | Elevated      | Key    |
| ----------------- | ------------------------------------------------------- | ------------- | ------ |
| `sync_changes`    | 60/min (`apps/sync-server/src/routes/sync.ts:331-332`)  | ×3 = 180/min  | user   |
| `sync_pull`       | 120/min (`apps/sync-server/src/routes/sync.ts:338-339`) | ×3 = 360/min  | user   |
| `sync_manifest`   | 30/min (`apps/sync-server/src/routes/sync.ts:351-352`)  | ×3 = 90/min   | user   |
| `crdt_pull`       | 600/min (`apps/sync-server/src/routes/sync.ts:784-785`) | ×5 = 3000/min | device |
| `crdt_batch_pull` | 30/min (`apps/sync-server/src/routes/sync.ts:795-796`)  | ×5 = 150/min  | device |
| `crdt_manifest`   | 30/min (`apps/sync-server/src/routes/sync.ts:805-808`)  | ×3 = 90/min   | device |
| `blob_download`   | 600/min (`apps/sync-server/src/routes/blob.ts:98-99`)   | ×5 = 3000/min | device |

**`sync_push` is not elevated** (`apps/sync-server/src/routes/sync.ts:320-328`,
300/min per device): every elevated bucket is pull-only
(`apps/sync-server/src/services/bootstrap-session.ts:281`).

Overrun is `429 RATE_LIMITED` with a `Retry-After` header
(`apps/sync-server/src/middleware/rate-limit.ts:108-116`), which a conforming
client retries (chapter 00 §0.6). The limiter also echoes `X-RateLimit-Limit`
(`apps/sync-server/src/middleware/rate-limit.ts:119`).

## 10.8 The token is stateless

**Normative.** Wire format
(`apps/sync-server/src/services/bootstrap-session.ts:138-140`):

```
base64url(JSON payload) "." base64url(HMAC-SHA256(secret, encodedPayload))
```

where base64url means standard base64 with `+`→`-`, `/`→`_`, and padding
stripped (`apps/sync-server/src/services/bootstrap-session.ts:91`).

Claims (`apps/sync-server/src/services/bootstrap-session.ts:129-137`):
`{ v: 1, userId, deviceId, vaultId, jti, iat, exp }`. The payload is built
field by field rather than spread, because `BootstrapSession` carries `expiresAt`
while the wire payload carries `exp`, and a spread would mint tokens with no
`exp` (`:126-128`).

Verification is a constant-time HMAC compare plus claim-shape and expiry checks,
and **returns null on any failure rather than throwing**
(`apps/sync-server/src/services/bootstrap-session.ts:160-205`). Identity is
re-bound to the **current request's** authenticated context, so a token replayed
from another device or vault elevates nothing
(`apps/sync-server/src/services/bootstrap-session.ts:258-267`, `:274-275`, `:294`).

Renewal reuses the same `jti` and only extends `expires_at`
(`apps/sync-server/src/services/bootstrap-session.ts:493-497`).

**Accepted residual, on record**: because elevation is stateless — it reads only
the signature and `exp`, never the ledger — **a token whose session was
explicitly closed keeps elevating from its own device until its `exp`, at most 60
minutes** (`apps/sync-server/src/services/bootstrap-session.ts:277-283`). It is
hard-bounded by the TTL, cannot be extended or moved, and every elevated bucket
is pull-only.

## 10.9 Eligibility and the concurrency cap

**Normative.** Eligibility is "**this device is still in its first sync of this
vault**" (`apps/sync-server/src/services/bootstrap-session.ts:314-341`), which
the server reads from two facts it owns:

1. **never pulled**: no `device_sync_state` row, or a NULL or zero
   `last_cursor_seen` (`:334`). `updateDeviceCursor` only writes when a changes
   page actually delivered items, so an absent row is a genuinely never-pulled
   device (`:331-333`);
2. **or resuming**: the device row was registered less than
   `BOOTSTRAP_RESUME_WINDOW_SECONDS` ago (`:312`, `:335-340`).

The second clause exists because the first refs page moves `last_cursor_seen`
off zero. A first sync the OS suspends or kills (iOS reruns it on every
relaunch) used to be refused with `409` on every resume and finished at
steady-state pacing, about a fifth of the elevated speed. The bound is the
server's own `devices.created_at`, not a client claim: a re-registration
already earns a new device row, so the window grants no elevation a new
sign-in would not (`:303-311`). The protocol gains no field, so every client
build that opens a session on a resumed run is elevated without an update.

The concurrency cap, `MAX_CONCURRENT_BOOTSTRAP_SESSIONS = 2`
(`apps/sync-server/src/services/bootstrap-session.ts:39`), applies to a
resuming device exactly as to a fresh one, and is enforced
**atomically inside a single INSERT with a COUNT subquery**
(`:398-417`): `changes === 0` means the WHERE refused and the user is at cap
(`:418`). There is no check-then-take interleaving point.

**Normative. An open supersedes the same device's earlier sessions for the
vault.** The same D1 batch first deletes every ledger row of that user, device
and vault, then runs the capped INSERT (`:388-397`). A process killed during its
first sync never sends `/close`, so before this its relaunch held a second slot
until the dead session's TTL, up to 60 minutes, and two such relaunches put the
user at cap. A device holds at most one slot per vault. A superseded token still
elevates until its `exp` (§10.8), but its renewal answers
`401 BOOTSTRAP_SESSION_INVALID`, so a client that kept it falls back to
steady-state pacing (§10.11). The change is additive: no client builds or sends
anything new.

## 10.10 Constants

**Normative:**

| Constant                                 | Value                     | Source                                                  |
| ---------------------------------------- | ------------------------- | ------------------------------------------------------- |
| `BOOTSTRAP_SESSION_TTL_SECONDS`          | 3600                      | `apps/sync-server/src/services/bootstrap-session.ts:37` |
| `MAX_CONCURRENT_BOOTSTRAP_SESSIONS`      | 2                         | `:39`                                                   |
| `BOOTSTRAP_RENEW_LEAD_SECONDS`           | 300                       | `:41`                                                   |
| `MAX_BOOTSTRAP_SESSION_LIFETIME_SECONDS` | 21600 (6 hours)           | `:53`                                                   |
| `BOOTSTRAP_RESUME_WINDOW_SECONDS`        | 86400 (24 hours)          | `:312`                                                  |
| `CHUNK_HASH_PAGE_LIMIT`                  | 512                       | `apps/sync-server/src/routes/bootstrap.ts:54`           |
| session endpoint rate limit              | 30 per 60 s, device-keyed | `apps/sync-server/src/routes/bootstrap.ts:48-49`        |

## 10.11 A first sync longer than six hours — Q10.2

**Normative.** A session's token lives 1 hour and is renewable, but the session's
**absolute** lifetime is 6 hours
(`apps/sync-server/src/services/bootstrap-session.ts:53`). A first sync that runs
past 6 hours therefore falls back to steady-state pacing **mid-run**, with the
renewal answering `403 BOOTSTRAP_SESSION_EXPIRED` (§10.5).

**A conforming client MUST handle the transition as an ordinary rate change, not
as an error.** Concretely:

1. renew proactively at `BOOTSTRAP_RENEW_LEAD_SECONDS = 300` before `expiresAt`;
2. on **any** renewal failure, drop the `X-Memry-Bootstrap-Token` header and
   continue at steady-state pacing — §10.5's fallback rule applies to renewal
   exactly as it applies to open;
3. **MUST NOT** open a second session within the same run: an expired session
   is not replaced mid-run. A run that resumes an interrupted first sync after
   the app relaunches MAY open a new one, and the server grants it while the
   device is inside the resume window (§10.9). The interrupted run lasts until
   every body is current, not until the record pull reaches the head of the
   feed. The Rust core records a first sync complete only after its body pack
   and bodies passes (`crates/memry-core/src/sync/first_sync.rs:410-431`), and
   until then the desktop driver runs the first sync again on every pass
   (`crates/memry-core/src/sync/driver/mod.rs:407-414`,
   `crates/memry-desktop-kernel/src/sync/run_loop_pass.rs:118-122`), which opens a
   session (`crates/memry-core/src/sync/first_sync.rs:332-339`). A kill while
   pack-seeded docs settle therefore resumes elevated. The core's foreground
   drain of the bodies a first sync left owed opens a session for every round
   (`crates/memry-core/src/api/sync/drain.rs:49-51`, `:75-81`). The desktop
   driver settles those bodies with each pass's body step instead, after the
   first sync has closed its session, so it opens none for them
   (`crates/memry-core/src/sync/first_sync.rs:342-347`,
   `crates/memry-core/src/sync/driver/bodies.rs:30-37`). The Electron desktop
   (frozen) keeps its first sync pending until every body is current.

**FR-028's progress reporting MUST survive the transition.** Progress counts the
items each pass has handled, never a cursor: the record cursor is a per-user
sequence over every vault and every edit
(`apps/sync-server/migrations/0001_baseline.sql:189-192`), and `tailCursor`
(§10.4) is one too. The Rust core counts live notes and journals in its own
tables: the records it holds in full, against no total while the refs pass
still reads pages with `hasMore` true, and against the records it has listed
once the feed is read to its end
(`crates/memry-core/src/sync/first_sync/progress.rs:18-29`, `:61-76`;
`crates/memry-core/src/sync/first_sync.rs:166-180`, `:388-389`, `:538-541`).
The Electron desktop (frozen) reports the refs and tombstones it has listed,
against that count plus one page (`limit`) while `hasMore` is true and against
the count alone once it is false. The session changes no count, so the only observable change is that the
remaining work takes longer. A client MUST NOT reset, restart, or report failure
at this point.

**Disposition of Q10.2: answered** (this section).

## 10.12 `BOOTSTRAP_SESSION_HMAC_KEY` per deployment — Q10.3

**Normative.** The secret is optional per deployment. Without it every bootstrap
route answers `501 BOOTSTRAP_UNAVAILABLE`
(`apps/sync-server/src/routes/bootstrap.ts:56-67`), and the elevation seam
returns null everywhere, so an unconfigured deployment behaves exactly as it did
before the feature existed
(`apps/sync-server/src/services/bootstrap-session.ts:19-22`).

**A `501` on staging is a deployment configuration fact, not a client bug**, and
a client MUST NOT report it as one. **Whether any particular deployment has the
key configured is a deployment question and is outside this specification**: it
cannot be read from the source tree, because the value is a Worker secret. The
G4 headless round trip must confirm it against the running staging deployment
before treating an elevated timing figure as meaningful; until it does, treat
staging as unelevated and size FR-028 against the steady-state arithmetic of
§10.6.1, which is conforming either way.

**Disposition of Q10.3: answered (behaviour specified; the deployment's
configuration is verified operationally, not from source).**
