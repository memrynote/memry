# 14 — Attachments

**Status**: normative, and **in scope in both directions**. Every normative
sentence carries a `path:line` citation (chapter 00 §0.1).

**Scope marker, moved by feature 003.** This chapter was written "scoped
read-only and deferred": `file`, `audio` and `video` rendered their metadata in
place, downloading their bytes was deferred, uploading anything was deferred,
and inline images were the one exception. **That marker is gone.** A
non-desktop client now downloads and uploads every attachment type, and two
consequences follow that a reader must not miss:

- **§14.8's standing condition has fired.** "A client that later gains the
  ability to delete an attachment MUST dereference" — gaining it is exactly
  what this change did, so dereferencing is now an obligation rather than an
  omission that was merely correct.
- **§14.5.1's three-route minimum described a read-only client.** It is still
  true for one; a writing client needs the upload session routes and
  `dereference` on top of those three.

## 14.1 Attachments are not records

**Normative.** `attachment` is in `SYNC_ITEM_TYPES`
(`packages/contracts/src/sync-api.ts:12`) but **not** in
`RECORD_SYNC_ITEM_TYPES` (`:36-62`) and **not** in `ENCRYPTABLE_ITEM_TYPES`
(`:127-153`). **Attachment bytes never travel as a record envelope.** What
travels as a record is the **note's** reference list (§14.7).

## 14.2 Chunking and framing

**Normative.**

- Plaintext is split into fixed **8 MiB** chunks, with the final chunk short
  (`DEFAULT_CHUNK_SIZE = 8 * 1024 * 1024`,
  `crates/memry-core/src/protocol/attachment_upload.rs:44`, applied at
  `crates/memry-core/src/protocol/attachment_stream.rs:230-242`).
- **At most 128 chunks per upload session**
  (`packages/contracts/src/blob-api.ts:17`, `:32`), so the effective per-file
  ceiling is **1 GiB** before plan limits.
- **Each chunk on the wire is `nonce(24) ‖ ciphertext`**, built explicitly
  (`crates/memry-core/src/protocol/attachment_stream.rs:34-37`) and unpacked the
  same way on read (`crates/memry-core/src/protocol/attachments.rs:381`). The
  AEAD is chapter 04 §4.3.
- **All chunks share one file key**
  (`crates/memry-core/src/protocol/attachment_stream.rs:34` encrypts every chunk
  under the same `file_key`), wrapped under the vault key
  once, in the manifest (§14.4).

## 14.3 Addressing

**Normative.** A chunk's R2 identity is the **lowercase hex SHA-256 of its framed
ciphertext bytes** — that is, of `nonce ‖ ciphertext`, not of the plaintext —
matched by `/^[a-f0-9]{64}$/`
(`packages/contracts/src/blob-api.ts:10`, computed at
`crates/memry-core/src/protocol/attachment_stream.rs:46`).

**The object key is derived server-side from the caller's user and vault scope,
so a client never submits key material** (`packages/contracts/src/blob-api.ts:5-8`).
The strict charset also keeps a hash from ever becoming a path fragment in a
signed URL.

**Every §14.5 route is vault-scoped, so a client MUST send `X-Memry-Vault-Id`
on each of them** (chapter 05 §5.2). The server keys chunks and manifests under
the vault it resolves (`apps/sync-server/src/services/blob.ts:48-52`), and
without the header it falls back to the device's registration vault
(`apps/sync-server/src/middleware/auth.ts:53`), which is `default` for a client
that registered without one. A writer that omits the header stores bytes that
readers on the selected vault never find (#2634). A presigned R2 URL is not a
§14.5 route and carries no vault header.

**The plaintext chunk hash is a separate value** used for the integrity check
after decrypt (`crates/memry-core/src/protocol/attachment_stream.rs:43`, checked
at `crates/memry-core/src/protocol/attachments.rs:385`; declared at
`packages/sync-client/src/push/attachment-manifest.ts:19-22`). **A reader MUST
verify it**: the ciphertext hash proves the server returned the bytes it was
asked for, and only the plaintext hash proves they decrypt to the right content.

## 14.4 The manifest

**Normative.** Contents
(`packages/sync-client/src/push/attachment-manifest.ts:26-36`):

| Field       | Meaning                                             |
| ----------- | --------------------------------------------------- |
| `id`        | the attachment id                                   |
| `filename`  |                                                     |
| `mimeType`  |                                                     |
| `size`      | plaintext byte size                                 |
| `checksum`  | SHA-256 of the **whole plaintext file** (`:31`)     |
| `chunks`    | `{ index, hash, encryptedHash, size }[]` (`:17-24`) |
| `chunkSize` | the writer's chunk size, carried per file           |
| `createdAt` |                                                     |

### 14.4.1 The manifest envelope and its signature

**Normative** (`packages/sync-client/src/push/attachment-manifest.ts:64-96`):

1. `JSON.stringify` the manifest and UTF-8 encode it (`:71`);
2. AEAD encrypt it under a **fresh file key** with **no AAD** (`:72`);
3. wrap that file key under the **vault key** (`:73`);
4. sign the four fields `encryptedManifest`, `manifestNonce`, `encryptedFileKey`,
   `keyNonce` as canonical CBOR in `CBOR_FIELD_ORDER.ATTACHMENT_MANIFEST` order
   (`:47-62`, `packages/contracts/src/cbor-ordering.ts:20-25`; the encoding rules
   are chapter 04 §4.7).

**The threat model is on record**
(`packages/sync-client/src/push/attachment-manifest.ts:10-14`): the manifest is
the **only** thing that names the file, since chunks in R2 are opaque ciphertext
addressed by hash, so the signature is what stops a server-side swap from
redirecting a note's picture at somebody else's bytes.

**Verification happens BEFORE unwrap and decrypt**
(`packages/sync-client/src/push/attachment-manifest.ts:104-109` precedes
`:111-120`). A conforming reader MUST keep that order.

An unresolvable signer device is a hard failure, not a fallback
(`crates/memry-core/src/protocol/attachments.rs:207-211`).

## 14.5 Routes

**Normative** (`apps/sync-server/src/routes/blob.ts`, mounted on `/sync`,
`apps/sync-server/src/index.ts:220`):

| Method | Path                                                      | Line   |
| ------ | --------------------------------------------------------- | ------ |
| GET    | `/sync/blob/:blob_key`                                    | `:178` |
| DELETE | `/sync/blob/:blob_key`                                    | `:225` |
| POST   | `/sync/attachments/upload/initiate`                       | `:248` |
| PUT    | `/sync/attachments/upload/:session_id/chunk/:chunk_index` | `:379` |
| POST   | `/sync/attachments/upload/:session_id/complete`           | `:469` |
| GET    | `/sync/attachments/upload/:session_id`                    | `:593` |
| DELETE | `/sync/attachments/upload/:session_id`                    | `:611` |
| POST   | `/sync/attachments/dereference`                           | `:691` |
| POST   | `/sync/attachments/holds`                                 | `:734` |
| POST   | `/sync/attachments/holds/release`                         | `:748` |
| POST   | `/sync/attachments/presign-batch`                         | `:784` |
| HEAD   | `/sync/attachments/chunks/:chunk_hash`                    | `:843` |
| GET    | `/sync/attachments/chunks/:chunk_hash`                    | `:864` |
| GET    | `/sync/attachments/:attachment_id/manifest`               | `:895` |
| POST   | `/sync/attachments/manifests/batch`                       | `:917` |
| PUT    | `/sync/attachments/:attachment_id/manifest`               | `:941` |

### 14.5.1 The minimal read-only route set — Q14.1

**Normative. A read-only, inline-image-only client needs exactly three routes:**

| Route                                                    | Why                                                                                 |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `GET /sync/attachments/:attachment_id/manifest` (`:895`) | the only way to learn a file's chunk list and get its wrapped key                   |
| `POST /sync/attachments/presign-batch` (`:784`)          | one call issues up to 1024 presigned GETs (`packages/contracts/src/blob-api.ts:98`) |
| `GET /sync/attachments/chunks/:chunk_hash` (`:864`)      | the proxied fallback when presign is unavailable (§14.6)                            |

It needs **none** of the upload session routes, **not** `dereference` (§14.8),
and **not** `/sync/blob/:blob_key`, which addresses record payload blobs rather
than attachment chunks. `HEAD /attachments/chunks/:chunk_hash` (`:843`) is
optional and is an existence probe, not a requirement.

**Disposition of Q14.1: answered (three routes).**

### 14.5.2 Batched manifest reads (#5329)

**Normative.** `POST /sync/attachments/manifests/batch`
(`apps/sync-server/src/routes/blob.ts:917`) takes `{ attachmentIds }`, 1 to 100
ids, each without `/` (`packages/contracts/src/blob-api.ts:113-125`). It answers
`{ manifests: Record<attachmentId, manifest> }`. Each value is the manifest
exactly as `GET /sync/attachments/:attachment_id/manifest` returns it, and an id
with no stored manifest is absent. The client gate treats it as a read
(`apps/sync-server/src/middleware/client-gate.ts:20`). It spends one
`blob_download` token per distinct id, the same as the single GETs it replaces
(`apps/sync-server/src/routes/blob.ts:113-121`,
`apps/sync-server/src/middleware/rate-limit.ts:50`).

The route is optional for a client and additive for the server. A conforming
reader verifies a batched manifest's signature exactly as a single one (§14.4.1).
On an older server the route answers 404; the reader then fetches each manifest
with the single GET. The Electron desktop remembers that answer for 10 minutes
(`apps/desktop/src/main/sync/attachment-download-prefetch.ts:9`). An id missing
from the answer is fetched with the single GET, which reports its 404.

**Informative.** The Electron desktop batches the manifests of the downloads in
flight and queued behind the one that starts, leaving out ids whose manifest a
download already took (`apps/desktop/src/main/sync/download-queue.ts:375-377`,
`apps/desktop/src/main/sync/attachment-download-prefetch.ts:152`). Presigned chunk
URLs live in one cache keyed by chunk hash. A chunk with no live URL arms a
presign call over its transfer's uncovered chunks first, then over the chunks of
batched downloads that have no URL yet, up to 1024; every call adds to the cache
(`apps/desktop/src/main/sync/attachment-download-prefetch.ts:95-99`). Measured
through the real queue and service against a fake server with presigning on,
1,064 single-chunk attachments cost 11 manifest calls, no single manifest GET,
and 11 presign calls, with no chunk proxied
(`apps/desktop/src/main/sync/attachment-download-batching.test.ts`). With 80 ms
presign and 150 ms manifest latency, the queue made 13 presign calls whether a
chunk took 30 ms or 250 ms; with every 20th attachment at 300 chunks, it made 23.

The Rust core batches the manifests of one re-drive call's downloads, leaving
out ids the metered policy defers, and fetches alone when fewer than two would
download. It remembers a 404 for 10 minutes per vault
(`crates/memry-core/src/api/sync/attachment_fetch.rs:35`, `:581`,
`crates/memry-core/src/protocol/attachments.rs:165`).

**A reader MUST NOT ask again for a failed download on every re-drive.** A
404 or 410 is the server saying it does not have the attachment, and ids are
minted per upload, so it never will. Desktop probes such an id again a day
later, gives up after three probes, and backs off any other failure from a
minute to six hours
(`packages/sync-client/src/attachment-download-state.ts:26-37`, `:301-356`).
The Rust core keeps the same schedule in Electron's
`attachment_download_failures`, one owner for the table
(`crates/memry-core/src/sync/attachments/store/download_failures.rs:25-31`,
`:110-139`). The iOS re-drive asks per attachment, so it records under one
owner id no note has (`download_failures.rs:252`;
`crates/memry-core/src/api/sync/attachment_failure.rs:87-106`), and it leaves
out an attachment whose next attempt is not due under any owner, so 25 the
server lacks no longer fill every batch
(`crates/memry-core/src/domain/attachments.rs:491-493`). A failure of the
device rather than the attachment, no connection or a key store that will not
answer, schedules nothing
(`crates/memry-core/src/api/sync/attachment_failure.rs:78`). Opening the note
still downloads, and a download that lands clears the schedule under every
owner (`crates/memry-core/src/api/sync/attachment_fetch.rs:498`).

## 14.6 Two transfer paths

**Normative.** Either proxied through the Worker, or direct to R2 with presigned
URLs.

**Every presign field is optional on both request and response schemas**, so an
old client never sends them and a server without the presign secrets never
returns them; both shapes stay wire-compatible in both directions
(`packages/contracts/src/blob-api.ts:52-58`).

`STORAGE_PRESIGN_UNAVAILABLE` is the **typed, permanent** signal to fall back to
the proxied path (`apps/sync-server/src/lib/errors.ts:69-71`; chapter 00 §0.5).
A client MUST treat it as permanent for that deployment and MUST NOT retry the
presign route on a timer.

**A failed presign or direct GET falls back to the proxied path** for that
chunk and the rest of the file. Desktop refreshes a rejected URL once, then
proxies (`crates/memry-core/src/sync/attachments/download.rs:292-313`). The iOS
path proxies at once
(`crates/memry-core/src/api/sync/attachments_io.rs:350-390`). Without the
fallback a device that cannot reach R2 fails every download.

Caps:

| Call                                             |         Cap | Source                                   |
| ------------------------------------------------ | ----------: | ---------------------------------------- |
| `presign-batch` (download)                       | 1024 hashes | `packages/contracts/src/blob-api.ts:98`  |
| `manifests/batch`                                |     100 ids | `packages/contracts/src/blob-api.ts:113` |
| `upload/initiate` `chunkHashes` (upload presign) |         128 | `packages/contracts/src/blob-api.ts:32`  |
| `dereference`                                    |        4096 | `packages/contracts/src/blob-api.ts:49`  |

`PresignBatchResponseSchema` is `{ urls: Record<hash, url>, expiresAt }` with
`expiresAt` in **epoch seconds**
(`packages/contracts/src/blob-api.ts:105-110`). A hash with no `blob_chunks` row in the
caller's vault is absent from `urls`, and the client fetches that chunk through
the proxied GET, which reports its 404
(`apps/sync-server/src/routes/blob.ts:812-830`). The route never answers 404 for
a missing hash, because desktop reads a 404 here as "presign unavailable"
(`crates/memry-core/src/sync/attachments/presign.rs:61-65`). `dereference` is rate limited to 20
requests per 60 s (`apps/sync-server/src/routes/blob.ts:140-144`).

## 14.7 What connects a note to a manifest — Q14.2

**Normative.** The `note` payload carries `attachmentReferences`, an array of
**attachment ids** (`packages/contracts/src/sync-payloads.ts:241`; chapter 13
§13.7.1). An attachment id is exactly the `:attachment_id` path parameter of
`GET /sync/attachments/:attachment_id/manifest`
(`apps/sync-server/src/routes/blob.ts:895`) and the `id` field inside the
manifest itself (`packages/sync-client/src/push/attachment-manifest.ts:27`).

The resolution chain is therefore:

```
note.attachmentReferences[i]                       -> an attachment id
GET /sync/attachments/<that id>/manifest           -> the encrypted manifest
verify signature, unwrap file key, decrypt         -> the manifest
check manifest.id == that id                       -> else refuse it (below)
manifest.chunks[j].encryptedHash                   -> the R2 chunk address
presign-batch or GET /attachments/chunks/<hash>    -> nonce ‖ ciphertext
strip 24-byte nonce, AEAD decrypt under the file key
verify manifest.chunks[j].hash over the plaintext
concatenate in index order, verify manifest.checksum
```

Desktop matches a downloaded attachment back to its notes on the same field
(`crates/memry-desktop/src/sync/attachments/runners.rs:284-287`), and
`attachmentReferences` is maintained on the note's metadata rather than derived
from the body (`crates/memry-core/src/domain/notes/attachments.rs:38-55`).

**A reader MUST refuse a manifest whose `id` is not the attachment id it asked
for**, whether the manifest came from the single GET or under that id's key in
a batch answer (§14.5.2). It refuses after the signature check and decrypt and
before it requests a chunk or writes a byte: the core's one manifest opener,
`open_manifest`, refuses it for the single GET and the batch alike
(`crates/memry-core/src/protocol/attachments.rs:204-235`, the id check
`:229-234`). The
signature does not catch this: a server that answers with another attachment's
manifest sends one that some vault device validly signed, and a reader that
took it would land that file's bytes under this id (#5652). A reader that reads
chunk hashes from a manifest for any other purpose MUST refuse it the same way.
The core reads them through the same opener
(`crates/memry-core/src/sync/attachments/server.rs:33-50`) to free a deleted
note's chunks, which would free the other attachment's, and to check a revived
note (§14.8.2), which would take the other attachment's live chunks for this
one's (#5664).

**The refusal is not the server saying the attachment is gone.** A reader MUST
NOT count it toward abandoning the download or pruning the reference, as it
counts a 404, and MUST keep the work for a later pass. The core raises it as
`SyncError::AttachmentCorrupt` (`crates/memry-core/src/api/errors.rs:436`), and
its re-drive counts the row failed and schedules it as a transient failure,
never given up on
(`crates/memry-core/src/api/sync/attachment_fetch.rs:242-257`,
`crates/memry-core/src/api/sync/attachment_failure.rs:66`, `:80`). The Electron
desktop throws a plain `Error`, which `markDownloadFailed` classifies as transient
(`packages/sync-client/src/attachment-download-state.ts:117-127`). The
deleted-asset release keeps its record
(`apps/desktop/src/main/sync/deleted-asset-release.ts:338-343`), and a revived
note stays pending (`apps/desktop/src/main/sync/note-attachment-revival.ts:59-63`).

**`attachmentReferences` is `.nullable().optional()`, so absent means "this
sender does not know"** (chapter 13 §13.4). A client MUST NOT infer "this note
has no attachments" from an absent key, and MUST NOT clear the local list on
seeing one.

**A receiver downloads what a note references, and names it on open**
(#5675). Applying a note records each id in its `attachmentReferences` as a
wanted attachment, before any manifest is read, and stops wanting an id the
note no longer lists or a note that was deleted. The receiver downloads the
wanted ones under its metered policy (§14.6). The Electron desktop requests
each reference as it applies the note
(`apps/desktop/src/main/sync/item-handlers/note-handler.ts:187-195`). The Rust
core merges the lists of a pulled page's notes into its attachment cache once,
in the page's transaction after its last record
(`crates/memry-core/src/sync/apply.rs:305`,
`crates/memry-core/src/domain/attachment_refs.rs:93`). A pulled delete, a
local delete and a local list edit merge in their own transaction
(`crates/memry-core/src/storage/repositories/projectors/mod.rs:228`,
`crates/memry-core/src/domain/notes/mod.rs:231`,
`crates/memry-core/src/domain/notes/attachments.rs:153`). The re-drive walks
those rows (`crates/memry-core/src/domain/attachments.rs:481`). A body block
names its file by the manifest's filename, and a recorded id has none until its
manifest is read, so the block cannot bind before then
(`crates/memry-core/src/domain/attachments.rs:339`). Opening the note reads
the manifests of its unnamed ids, whatever the download setting
(`crates/memry-core/src/api/sync/attachment_fetch.rs:273`,
`apps/ios/Memry/Features/Notes/NoteReadParts.swift:253`). A core that applied
notes before #5675 records their ids once, before its next first sync or pass
(`crates/memry-core/src/sync/note_refs_heal.rs:27`).

**Disposition of Q14.2: answered** (this section).

### 14.7.1 A Home board's cover (#3384)

**Normative.** A `home_page` payload's `cover.attachmentId` names one
attachment, resolved by the same chain as a note's
(`packages/contracts/src/sync-payloads.ts:292-298`). Its `ref` is the vault
path `.memry/home-covers/<boardId>/<file>`, and a client MUST write the
downloaded bytes to exactly that path. A client MUST refuse a `ref` outside
the board's own folder rather than write there
(`crates/memry-desktop/src/vault/covers.rs:79-82`).

`attachmentId` is absent until the first upload completes, so a receiver that
has the `ref` but no file and no id shows the cover's fallback until a later
push carries the id. The Electron desktop uploads and downloads cover bytes
through the shared attachment queues
(`apps/desktop/src/main/home/cover-service.ts:292`, `:312`) and settles both
directions in one idempotent pass
(`apps/desktop/src/main/home/cover-service.ts:325`).

The iOS declaration (`Declaration::subscribed`) omits `home_page`
(`crates/memry-core/src/protocol/types.rs:77`), so an iOS client never meets a
board cover.

### 14.7.2 An Inbox capture's file (#4157)

**Normative.** An `inbox` payload's `attachmentId` names one attachment,
resolved by the chain of §14.7 (`packages/contracts/src/sync-payloads.ts:81-87`;
chapter 13 §13.7.15). Its bytes are the file at the capture's `attachmentPath`,
and the manifest's `filename` is that path's last segment
(`crates/memry-core/src/domain/inbox/attachments.rs:69-87`).

- **Upload on capture, by builds that know this section.** A capture with a
  file is marked upload-pending in the write that creates it
  (`crates/memry-core/src/domain/inbox/write.rs:199-201`,
  `crates/memry-core/src/storage/migrations/data/0016_inbox_attachments.sql:29-32`).
  Only a capture made by such a build has the mark, so a capture made before it
  never uploads. The capturing device uploads the file through §14.2 to §14.5,
  then writes `attachmentId` into the capture by an ordinary local edit, which
  ticks the clock and pushes the payload
  (`crates/memry-core/src/api/sync/inbox_attachments.rs:259-293`,
  `crates/memry-core/src/domain/inbox/attachments.rs:165-181`). A thumbnail is not
  uploaded.
- **Receiver path rule.** A receiver MUST write a downloaded file only to
  `attachments/inbox/<itemId>/<file>`, where `<itemId>` is the capture's own id
  and `<file>` is one segment that is not empty, `.` or `..` and holds no `/`
  or `\`, and MUST refuse any other `attachmentPath` rather than write there,
  as §14.7.1 does for a cover `ref`
  (`crates/memry-core/src/domain/inbox/attachments.rs:41-44`). The sender reads
  its own file under the same rule
  (`crates/memry-core/src/api/sync/inbox_attachments.rs:205-213`). The core
  writes the file at the payload's `attachmentPath`
  (`crates/memry-core/src/api/sync/inbox_attachments.rs:363`), the Electron
  desktop under the manifest `filename` in the same folder
  (`apps/desktop/src/main/inbox/attachment-sync.ts:88`, `:195`). A receiver downloads only
  a capture that is not filed and whose file is absent
  (`crates/memry-core/src/domain/inbox/attachments.rs:108-113`,
  `crates/memry-core/src/api/sync/inbox_attachments.rs:314-324`). A filed
  capture's bytes belong to its note.
- **Filing reuses the upload.** Filing a capture that has an `attachmentId`
  into a note adds that id to the note's `attachmentReferences` (§14.7) and does
  not upload a second copy. A note body that embeds the file MUST name it by the
  manifest `filename`, because a peer places a note's download by that name. A
  writer that cannot use that name uploads the file afresh
  (`crates/memry-core/src/api/sync/inbox_attachments.rs:137-143`, `:63-65`,
  `:162-164`).
- **Quota and lifetime.** The file counts against plan storage like any
  attachment (§14.8) and the 50 MB capture cap applies
  (`crates/memry-core/src/domain/inbox/write.rs:34`). An upload the server
  refuses for quota or for the plan's file size, both `413`
  (`STORAGE_QUOTA_EXCEEDED`, `STORAGE_FILE_TOO_LARGE`;
  `apps/sync-server/src/routes/blob.ts:288`, `:291`,
  `apps/sync-server/src/services/quota.ts:12`), is permanent. The capture gets
  no `attachmentId`, the device does not retry, and peers show the capture
  without its file (`crates/memry-core/src/api/sync/inbox_attachments.rs:68-71`, `:271-274`).
  Archiving a capture keeps its bytes. A permanent delete raised on a device
  records a release, and 30 days later that device dereferences the file's
  chunks (§14.8), unless a live note references the id, in which case filing
  made the note its owner and the record is dropped
  (`crates/memry-core/src/domain/inbox/attachments.rs:29-31`, `:185-200`,
  `crates/memry-core/src/api/sync/inbox_attachments.rs:415-434`). A delete pulled from
  a peer records nothing, so the device that raised it releases.
- **Older builds.** A build without this section keeps `attachmentId` as an
  unmodelled key (chapter 13 §13.2 rule 3) and keeps a capture's file on the
  device that took it, as before. A capture whose file never uploaded has no
  `attachmentId`.

### 14.7.3 A binary note's own file (#5668)

**Normative.** A `note` payload whose `fileType` is `pdf`, `image`, `audio` or
`video` has no CRDT body, and its `attachmentId` names the one attachment that
is the note's content (`packages/contracts/src/sync-payloads.ts:352-354`;
chapter 13 §13.7.1). It is resolved and verified by the chain of §14.7, chunk
hashes and `manifest.checksum` included
(`crates/memry-core/src/protocol/attachments.rs:424`). Desktop pushes the id
with the file fields
(`crates/memry-core/src/storage/repositories/projectors/notes.rs:42-44`,
`crates/memry-core/src/domain/notes/attachments.rs:64`) and, on pull,
downloads it over the note's vault file
(`crates/memry-desktop/src/sync/attachments/runners.rs:288-294`).

- **A receiver downloads every live note's `attachmentId`**, under the same
  metered policy as a referenced attachment. It does not gate on the stored
  `fileType`, which the Electron desktop's restore does not trust either
  (`apps/desktop/src/main/sync/binary-note-restore.ts:150-158`). The core
  queues it with the referenced ones
  (`crates/memry-core/src/domain/attachments.rs:481-500`) and writes the bytes
  to `images/<attachmentId>`
  (`crates/memry-core/src/api/sync/attachments_io.rs:424-442`).
- **A replacement is a new id.** A peer that replaces the file uploads it
  afresh, and attachment ids are random per upload
  (`crates/memry-core/src/sync/attachments/upload.rs:163`). A
  receiver keeps the old bytes until the new ones land. The Electron desktop
  holds the note's file and keeps a change that is on no server as a conflict
  copy (`apps/desktop/src/main/sync/item-handlers/peer-binary-replace.ts:34-58`).
  The Tauri desktop keeps such a change by not downloading over it
  (`crates/memry-desktop/src/sync/attachments/own_file.rs:73-79`).
  The core keys bytes by id, so the old file stays beside the new one.
- **A record that names no file keeps the note's file.** Shipped desktops
  pushed a markdown record with no `attachmentId` for a binary note whose row
  their write-back had retyped
  (`apps/desktop/src/main/sync/item-handlers/binary-note-record.ts:22-29`). A
  receiver that holds the note as a file keeps its `attachmentId`, `fileType`
  and `mimeType` over such a record
  (`crates/memry-core/src/domain/note_file.rs:80-111`).

### 14.7.4 A journal day's pictures (#5800)

A `journal` payload has no `attachmentReferences` (§13.7.2), so a day names its
pictures in a `note` record under the day's own id, `j<YYYY-MM-DD>`. The server
keeps one record per id and accepts a concurrent write
(`apps/sync-server/src/services/sync.ts:251-317`). Two devices that add a
picture to one day at once therefore leave the server with one list, and a
device that bootstraps later never fetches the other picture.

No clock can say which list saw which picture. Electron desktop pushes the
record under the journal row's clock and never adopts the record's own
(`apps/desktop/src/main/sync/item-handlers/note-handler-sync-helpers.ts:85`),
so its clock can dominate a list it never saw. It unions an inbound list into
its own (`apps/desktop/src/main/sync/item-handlers/note-handler.ts:268`), so
its list keeps an id a core device removed. Core devices that adopted such a
record carry its clock too.

**Normative for the Rust core.** One owner creates a day's `note` record, for
the day's first picture and for a journal day merge's carry (chapter 01 §1.9.1
step 6): when the day has no record or a deleted one, it writes desktop's shape
(title the date, `fileType` `markdown`, `folderPath` `journal`, no `content`)
over the tombstone, one tick past every delete clock it knows (chapter 05 §5.8)
(`crates/memry-core/src/domain/notes/attachments.rs:143-144`,
`crates/memry-core/src/sync/day_picture_refs.rs:78`). An upload to a day is
owed while the day's journal entry is live, so it lands before the record
exists (`crates/memry-core/src/domain/attachment_uploads.rs:121`). The record
carries `removedAttachmentReferences`, the ids a core device removed from the
day (`crates/memry-core/src/sync/day_picture_refs.rs:56`, chapter 13
§13.7.1). A local removal adds the id to it, and a local add takes the id out
(`crates/memry-core/src/sync/day_picture_refs.rs:138`). An inbound
`note j<date>` record joins the stored one
(`crates/memry-core/src/sync/apply/record.rs:156-157`,
`crates/memry-core/src/sync/day_picture_refs.rs:158`, `:235`):

- The live list is the union of both lists, minus every id in either
  record's removals. The removals are the union of both. An absent list reads
  as empty: the sender does not know (§14.7).
- A list's silence about an id is never a removal. The join reads no clock and
  no signer, so a record from desktop, from an older core build, or from a
  vault that predates the field is joined the same way.
- The record's other fields follow §6.3.1's document gate: the stored payload
  when the local clock dominates, the inbound one otherwise, under both clocks
  merged. A dominating local record whose join changes nothing is a skip,
  unless the inbound record lacks one of the join's removals
  (`crates/memry-core/src/sync/day_picture_refs.rs:253`).
- When the inbound record lacks a live id or a removal of the join, the core
  ticks its own entry and queues the record
  (`crates/memry-core/src/sync/day_picture_refs.rs:262`, `:291`). The server's
  copy may be the sender's alone, and a device that pulls only that copy would
  never learn the id or the removal. Two core devices converge after one
  exchange, because the join of two equal states is that state.
- Removals outlive a delete. An inbound tombstone is stored with the union of
  the held and the sent removals, a live record over this device's tombstone
  joins against the tombstone's removals, and a record created over a
  tombstone keeps them, minus the ids it names
  (`crates/memry-core/src/sync/day_picture_refs.rs:207-209`, `:185-189`,
  `:96-100`). A corrupt
  row, or one whose payload does not parse, has no removals this device can
  read: a removal held only there is lost, and a peer's list can bring that
  picture back. That costs a download, not the body.

What a mixed vault keeps:

- **A picture is never lost.** An id leaves a day only through a removal a
  core device made on purpose.
- **A core removal stands.** Desktop never sends `removedAttachmentReferences`
  (`buildNotePushPayload` names its keys,
  `apps/desktop/src/main/sync/item-handlers/note-handler-sync-helpers.ts:64-87`),
  and an older core build keeps the field from the record it adopted. A picture
  an iOS device removed comes back on that device only if desktop puts it in
  the day's body again, as content.
- **A desktop removal does not reach core devices.** Desktop sends no
  removals, and its silence is not one.
- **A removal is for good.** An id is minted per upload, so a picture added
  again is a new id. A device that adds an id back takes it out of its own
  removals, and a peer that still carries the removal removes it again.
- **An older core build** adopts the record last-write-wins, and a removal it
  makes is silence, so a core device that runs this rule keeps the picture.

This is a departure from §6.5.2 P3 (an apply never re-pushes) for this one
record: the server cannot merge, so the device that knows the missing id or
removal has to send it. No conformance vector covers the rule: vectors come
from the TypeScript code paths, and desktop has no counterpart (#5785).

## 14.8 Quota, and never dereferencing — Q14.3

**Normative.** **Quota is reserved against ciphertext size, not plaintext**,
because every chunk carries a nonce and a tag
(`packages/contracts/src/blob-api.ts:18-24`). A client sizing a plan limit
against `manifest.size` under-counts.

`POST /sync/attachments/dereference` is how chunk bytes are garbage collected: a
client that removes an attachment reference tells the server the chunks are no
longer needed (`apps/sync-server/src/routes/blob.ts:691`).

**A read-only client never dereferences, and never calling it is safe.** It
cannot leak quota, because quota is consumed by **uploads**, and a read-only
client performs none: it never calls `upload/initiate`, so it never reserves a
byte. Dereferencing is the writer's obligation for bytes the writer uploaded.

A dereference lowers `blob_chunks.ref_count` by one and never below zero, so
a replayed request lowers nothing twice. The decrement that takes a chunk to
zero refunds its `size_bytes` to `users.storage_used`, because the upload
charged it and the sweep below refunds nothing (#3015). The desktop frees a
deleted note's chunks this way 30 days after the delete
(`crates/memry-core/src/sync/attachments/release.rs:96`,
`crates/memry-core/src/sync/attachments/plan.rs:24`), and the Electron desktop
a deleted canvas's too
(`apps/desktop/src/main/sync/deleted-asset-release.ts:219`).

A dereference only lowers `blob_chunks.ref_count`; the scheduled
`cleanupOrphanedBlobChunks` sweep reaps rows at `ref_count <= 0` that no hold
names (§14.8.1). It deletes a
row only while it is still unreferenced (`DELETE ... AND ref_count <= 0
RETURNING r2_key`), re-checks that no row claimed those keys since (an upload
retrying the same bytes puts the object, then inserts a fresh row), and only
then deletes the objects. An upload that re-references the hash before the
delete keeps its bytes; one that lands between the re-check and the object
delete can still lose them, a window of one R2 call. A failed object delete
only leaks storage. Ids are chunked under D1's bind limit, at most 300 rows per
tick (`apps/sync-server/src/services/cleanup.ts`, #2414).

**A client that later gains the ability to delete an attachment MUST
dereference**; until then the omission is correct rather than merely tolerated.

### 14.8.1 Chunk holds (#3022)

`ref_count` counts uploads. A client that shows chunks it did not upload (desktop
reuses a canvas image by content hash, duplicates a canvas, or builds a conflict
copy) cannot raise that count without re-sending the bytes, so a peer that frees
the uploading item frees chunks the reuse still names. Holds close that gap.

**Normative.** A hold is a row `(user_id, vault_id, holder_id, chunk_hash)` in
`attachment_chunk_holds`
(`apps/sync-server/migrations/0018_attachment_chunk_holds.sql:16-23`). A chunk is
live while `ref_count > 0` or a hold names it.

- `POST /sync/attachments/holds` takes `{ holds: [{ holderId, chunkHashes }] }`
  (at most 64 holders of at most 128 hashes each,
  `packages/contracts/src/blob-api.ts:62-77`) and answers `{ missing: holderId[] }`.
  It holds only live chunks, re-checking liveness in the insert itself, and
  names a holder `missing` when any of its chunks is gone or dead
  (`apps/sync-server/src/services/chunk-holds.ts:39-76`). A dead chunk was
  already refunded, so a client MUST re-upload a missing holder's bytes instead
  of retrying the hold. Holding the same pair again writes nothing.
- `POST /sync/attachments/holds/release` takes `{ holderIds }` (at most 64,
  `packages/contracts/src/blob-api.ts:80-87`) and drops every hold of those
  holders. A replay drops nothing. A chunk left with no hold and `ref_count <= 0`
  refunds its `size_bytes` here (`apps/sync-server/src/services/chunk-holds.ts:82-111`).
  The delete and the refund check are separate statements, so two concurrent
  releases of different last holders of one chunk, or a release racing the
  dereference of its last upload ref, can both see the chunk free and both
  refund it. Storage is clamped at zero, so the effect is an under-counted
  quota, never a freed live chunk.
- A dereference that takes a held chunk to zero refunds nothing; the release of
  its last hold does (`apps/sync-server/src/routes/blob.ts:712-723`). The sweep
  reaps only rows with `ref_count <= 0` and no hold
  (`apps/sync-server/src/services/cleanup.ts:387,402`).
- A server that predates holds answers 404. A client treats that as "no holds":
  it pushes as before and has nothing to release
  (`crates/memry-core/src/sync/attachments/holds.rs:210-211`, `:98`).

**Holder ids are opaque to the server.** `holderId` is 64 lowercase hex
characters (`packages/contracts/src/blob-api.ts:57-59`). Desktop derives one per
(canvas, image) as BLAKE2b-256 keyed by the vault key over
`"memry/canvas-asset-hold/v1" \0 canvasId \0 contentHash`
(`crates/memry-core/src/sync/attachments/holds.rs:19`, `:55-62`), so every device
names the same holder and holding or releasing from any of them is idempotent.
The derivation and the hold and release requests are pinned by
`packages/contracts/test-vectors/chunk-holds.json:11` (holder ids) and `:93`
(requests).
The server learns how many holders a chunk has, as `ref_count` already shows,
and nothing about which canvas or image they are.

**Electron desktop canvas lifecycle.** The Tauri desktop's canvas assets make
no server call yet, so it holds and releases nothing
(`crates/memry-desktop/src/canvas/assets.rs:6-11`). In the Electron desktop,
before a canvas create or update is encrypted, the push coordinator holds every
image its scene sidecar names
(`apps/desktop/src/main/sync/engine/push-coordinator.ts:768`,
`apps/desktop/src/main/canvas/assets/asset-service.ts:445`). For a `missing`
image it uploads its local copy, holds the new chunks, drops the new upload's
own reference so the hold owns them, and points the row at the new attachment
(`apps/desktop/src/main/canvas/assets/asset-service.ts:488`). The pushed sidecar
then names the row's attachment (`apps/desktop/src/main/canvas/assets/memry-assets.ts:101`),
and a receiver adopts it
(`crates/memry-core/src/domain/canvas/scene_assets.rs:37`). A canvas whose hold or re-upload cannot finish stays queued
for the next cycle, at most `MAX_CANVAS_HOLD_DEFERRALS` (5) cycles in a row;
then it pushes without the hold, as before holds existed. A hold the server
refuses with a 4xx other than 404, 408 or 429 pushes the canvas at once
(`apps/desktop/src/main/canvas/assets/asset-service.ts:458-474`,
`apps/desktop/src/main/sync/engine/push-coordinator.ts:50`). Removing an image
from a canvas releases that pair first
(`apps/desktop/src/main/canvas/assets/asset-service.ts:302`). A device that
applies a synced scene releases the canvas's holds on images its rows name but
the scene no longer shows, after a 10-second debounce that lets the rest of a
pull land, and keeps the rows for its next save's dereference (#3035,
`apps/desktop/src/main/sync/item-handlers/canvas-handler.ts:121-133`,
`apps/desktop/src/main/canvas/assets/asset-service.ts:370`).
A peer that shows the image again holds it before its push. The 30-day
release of a deleted canvas releases all of its pairs
(`apps/desktop/src/main/sync/deleted-asset-release.ts:214`). Note attachments and
the iOS core hold nothing past the probe of §14.8.2.

### 14.8.2 Revived notes re-upload freed attachments (#3054)

**Client behaviour; no wire, D1 or format change.** On desktop, a note's
attachments are freed by dereference 30 days after the delete, unless the note
is live again on the deleting device by then
(`crates/memry-core/src/sync/attachments/release.rs:191`,
`crates/memry-core/src/sync/attachments/plan.rs:303-304`). A device whose
local clock happens after a pulled note tombstone skips it, and its push revives
the note (`crates/memry-core/src/sync/apply/tombstone.rs:75-78`).
If that happens after the release, the note names chunks that are gone. The
reviving device still has the files, so it checks each attachment the note
references, in the next upload re-drive
(`crates/memry-desktop/src/sync/attachments/runners.rs:95`,
`crates/memry-core/src/sync/attachments/revival.rs:79`):

- An attachment whose manifest the server does not have is gone (`:128-130`).
- Otherwise its chunks are probed with `POST /sync/attachments/holds` (`:139`),
  which refuses a dead chunk because it requires `ref_count > 0` or another
  hold (`apps/sync-server/src/services/chunk-holds.ts:54`).
  `HEAD /attachments/chunks/:chunk_hash` and `presign-batch` answer from the
  `blob_chunks` row alone (`apps/sync-server/src/routes/blob.ts:848`, `:816`),
  and a dereferenced chunk keeps that row until the sweep, so neither can tell
  a freed chunk from a live one. The probe releases its holds at once
  (`crates/memry-core/src/sync/attachments/holds.rs:134`). Its holder id is
  BLAKE2b-256 keyed by the vault key over
  `"memry/note-attachment-probe/v1" \0 noteId \0 attachmentId`
  (`crates/memry-core/src/sync/attachments/holds.rs:21`, `:120`), so a probe whose
  release was lost is released by the next probe of the same pair. No other
  device derives it, so it is not a cross-implementation contract. A server
  that predates holds (404) skips the probe.
- For each attachment that is gone, the device drops the id from the note's
  `attachmentReferences`, so the upload's dedup cannot reuse its still-present
  manifest, and queues its local file in the upload outbox
  (`crates/memry-core/src/sync/attachments/revival.rs:194-204`). The upload
  adds the new id and pushes the note, as any upload does
  (`crates/memry-core/src/sync/attachments/records.rs:125`). An empty
  file, or one the uploader refused and nobody has written since, is not
  queued, because it would be refused again
  (`crates/memry-core/src/sync/attachments/store/upload_queue.rs:200-204`,
  `:88`).

Chunk holds are not used for this: a hold ends with the grace period, so a
peer offline for longer than that would still revive a note whose chunks are
gone. In the Electron desktop pending checks live in memory, so a restart
before a check settles loses it. The core keeps them in
`attachment_revived_notes` until they settle
(`crates/memry-core/src/sync/attachments/revival.rs:36-42`).

**Core: an owed upload outlives the purge.** In the core, a pulled delete that
purges a note's body keeps the note's owed uploads, each with its row and its
local bytes, and logs how many it kept
(`crates/memry-core/src/sync/apply/tombstone.rs:122-129`). A sync pass uploads nothing
for a note that is not live (`crates/memry-core/src/api/sync/note_uploads.rs:334-335`).
The Electron desktop's outbox does not wait for a revive: it skips a local-only
note's rows and a stray's, never a deleted note's
(`apps/desktop/src/main/sync/attachment-outbox.ts:266-271`), and uploads a
queued file while it exists (`:301`).
No age ends the wait, because the server accepts a create over the note's
marker at any age (§5.12.3) and those bytes are the only copy
(`crates/memry-core/src/api/sync/note_uploads.rs:25-33`). After a same-id
revive, the next pass uploads the kept bytes once under the attachment's own
id, and the transaction that adds the note's reference ends the debt
(`crates/memry-core/src/api/sync/note_uploads.rs:383-394`). A detach ends it
too, and nothing uploads (`crates/memry-core/src/api/sync/attachments_io.rs:85-86`).

**Disposition of Q14.3: answered (safe; quota is consumed by uploads only).**

## 14.9 `CHUNK_SIZE` is not a contract constant — Q14.4

**Normative.** `CHUNK_SIZE = 8 MiB` (the core's `DEFAULT_CHUNK_SIZE`) is a
**writer constant**
(`crates/memry-core/src/protocol/attachment_upload.rs:44`) and does not appear
in `packages/contracts`. The manifest carries **`chunkSize` per file**
(`packages/sync-client/src/push/attachment-manifest.ts:34`, written at
`crates/memry-core/src/protocol/attachment_stream.rs:261`).

**A reader therefore does not need it and MUST NOT assume it**: it MUST size
every chunk from `manifest.chunks[j].size` and treat `manifest.chunkSize` as
informational. A writer needs a value, and a future writer MAY choose a different
one, subject only to the 128-chunk cap of §14.2.

**This feature's client never writes an attachment, so the question is moot for
it** — which is exactly why the reader rule above is stated rather than a writer
constant being promoted into the contract.

**Disposition of Q14.4: answered (per-file `chunkSize` in the manifest; the
desktop constant is a writer's choice).**
