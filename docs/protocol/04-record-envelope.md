# 04 — The record envelope

**Status**: normative. Every normative sentence carries a `path:line` citation
(chapter 00 §0.1).

This chapter specifies the two encrypted envelopes on the wire: the **record
envelope**, a JSON object with base64 fields, and the **packed CRDT envelope**, a
single binary blob. It also specifies compression, AEAD, key wrap, base64 and
canonical CBOR, because both envelopes are built out of them.

## 4.1 Compression frame

**Normative.** One leading flag byte, then the payload
(`packages/sync-client/src/compress.ts:50-54`).

| Flag   | Name   | Payload from offset 1                                                                                                  |
| ------ | ------ | ---------------------------------------------------------------------------------------------------------------------- |
| `0x00` | stored | the plaintext verbatim                                                                                                 |
| `0x01` | zlib   | a **zlib-wrapped DEFLATE stream, RFC 1950**, as produced by `pako.deflate` (`packages/sync-client/src/compress.ts:11`) |

The `0x01` payload begins with the zlib header bytes `78 9c` at pako's default
level. It is **not** gzip (`1f 8b 08`) and **not** headerless raw DEFLATE
(RFC 1951). A Rust implementation MUST use a zlib wrapper — `flate2::ZlibEncoder`,
not `DeflateEncoder`.

### 4.1.1 The deflate implementation is part of the format

**Normative.** The writer's output is pinned byte for byte by
`packages/contracts/test-vectors/compression.json`, so the deflate
implementation is not an implementation detail a client may choose. Two
parameters, both load-bearing:

| Parameter              | Value                                                           |
| ---------------------- | --------------------------------------------------------------- |
| compression level      | **6**, `pako`'s default (`Z_DEFAULT_COMPRESSION` resolves to 6) |
| deflate implementation | **stock zlib**                                                  |

`pako` is a direct port of stock zlib (`packages/sync-client/src/compress.ts:11`
calls `pako.deflate` with no options), and stock zlib's level-6 block and
Huffman choices are what the vectors record.

**A "zlib wrapper" is not sufficient on its own.** Three Rust backends produce a
valid RFC 1950 stream that inflates to the right bytes and still fails the
committed vectors, because deflate is free to choose among many valid encodings
of the same input:

- `miniz_oxide`, which is **`flate2`'s default backend**, emits a longer
  dynamic-Huffman stream at level 6;
- `zlib-rs` and `zlib-ng` are zlib-**ng** derivatives, which deliberately trade
  ratio for speed and diverge from stock zlib at the same level;
- any backend at a level other than 6.

A conforming Rust client therefore selects the stock-zlib backend explicitly,
`flate2 = { default-features = false, features = ["zlib"] }`, and uses level 6.
`default-features = false` is required: leaving it on keeps `miniz_oxide`
compiled in alongside the requested backend.

Round-tripping is **not** a sufficient test. All three backends decompress each
other's output, so a suite that only asserts `decompress(compress(x)) == x`
passes on every one of them; only the committed frame bytes catch it.

**No gzip touches this frame.** The product's one gzip reader is unrelated: the
Apple Notes importer unpacks Apple's own note data with `zlib.gunzipSync`
(`apps/desktop/src/main/import/apple-notes/apple-notes-importer.ts:292`; the
Tauri build has not ported that importer,
`crates/memry-desktop/src/import/registry.rs:117`). A client
that frames payloads with gzip cannot read any note body, and `compression.json`
carries a case that MUST fail for exactly that implementation
(`packages/contracts/test-vectors/compression.json:89-92`).

**Writer rules** — both are load-bearing for byte identity:

- a payload of **strictly fewer than 64 bytes** is always stored
  (`packages/sync-client/src/compress.ts:7-9`);
- a compressed result whose length is **greater than or equal to** the input is
  discarded in favour of stored
  (`packages/sync-client/src/compress.ts:12-14`). The comparison is `>=`, not `>`.

A writer that compresses a 60-byte payload produces a different envelope from the
reference for the same input.

**Reader rules:**

- a reader treats **any** flag other than `0x01` as stored
  (`packages/sync-client/src/compress.ts:47`); there is no unknown-flag
  rejection;
- an empty input is returned as-is, with no flag consumed
  (`packages/sync-client/src/compress.ts:20`);
- a `0x01` frame whose stream is **truncated MUST be a hard error**, never an
  empty decode. `pako.inflate` returns `undefined` rather than throwing for a
  stream that never reaches `Z_STREAM_END`, and handing that back under a
  `Uint8Array` return type turns a truncated body into a successful decrypt of an
  empty item, which the applier writes as a **content wipe**. The reference
  throws `Failed to decompress payload: incomplete deflate stream`
  (`packages/sync-client/src/compress.ts:26-43`).

**Choosing stock zlib is a linking obligation on every shell.** `flate2`'s
`zlib` feature binds to the _system_ zlib rather than carrying its own, which
is the point — a vendored backend is what produced the valid-but-different
streams above. The consequence travels: a host build links `-lz` automatically,
and an application embedding the core as a static library **does not**, so the
archive arrives with `_deflate`, `_deflateEnd`, `_deflateInit2_` and the rest
undefined and the link fails.

Apple ships `libz` in every SDK, so an iOS or macOS shell links it and the
matter ends there; the Memry Swift package names it beside the binary target so
no consumer has to rediscover it. A shell on a platform without a system zlib
must supply one that is **stock zlib**, because the vectors pin its output, not
merely any deflate.

## 4.2 Compression sits inside the ciphertext

**Normative.** The compression byte is **inside** the ciphertext in both
envelopes. There is no envelope-level compression field. Order on write is
compress then encrypt
(`packages/sync-client/src/push/record-encrypt.ts:50-51`,
`crates/memry-core/src/protocol/envelope.rs:250-264`); on read, decrypt then decompress
(`packages/sync-client/src/pull/record-decrypt.ts:96-97`, `:149-150`).

Compression before encryption is a deliberate, recorded trade: the compression
oracle risk is accepted because CRDT updates have low entropy variance and every
crypto operation uses constant-time primitives (recorded in Electron's writer,
`apps/desktop/src/main/sync/encrypt.ts:8-10`).

## 4.3 AEAD

**Normative.** XChaCha20-Poly1305-IETF
(`crypto_aead_xchacha20poly1305_ietf_encrypt`,
`crates/memry-core/src/crypto/sodium.rs:216`, `:232-242`) with:

| Parameter | Value                                     | Citation                                                                                    |
| --------- | ----------------------------------------- | ------------------------------------------------------------------------------------------- |
| nonce     | 24 bytes, `randombytes_buf` per operation | `packages/contracts/src/crypto.ts:35`, `crates/memry-core/src/protocol/envelope.rs:198-204` |
| key       | 32 bytes                                  | `packages/contracts/src/crypto.ts:36`                                                       |
| tag       | 16 bytes, appended to the ciphertext      | `packages/contracts/src/crypto.ts:37`                                                       |

**The nonce is random per operation and is never a counter.** Record content is
encrypted with **no associated data**
(`crates/memry-core/src/protocol/envelope.rs:259-264` passes `None`, which reaches
libsodium as a null pointer, `crates/memry-core/src/crypto/sodium.rs:292-297`).

## 4.4 Key wrap

**Normative.** Every item gets a fresh random 32-byte file key
(`crates/memry-core/src/protocol/envelope.rs:54`, `:198-204`), which is
AEAD-encrypted under the **vault key** with its own nonce and **no associated
data** (`crates/memry-core/src/protocol/envelope.rs:253-258`). The wrapped length is
therefore exactly **48 bytes**: 32 key + 16 tag.

The file key MUST be zeroed after use
(`crates/memry-core/src/protocol/envelope.rs:189`, `:312`,
`packages/sync-client/src/pull/record-decrypt.ts:98-100`).

## 4.5 Base64

**Normative.** Standard alphabet with `+` and `/`, **with** `=` padding
(`sodium.base64_variants.ORIGINAL`; the `STANDARD` engine in the Rust core,
`crates/memry-core/src/crypto/keys.rs:9`, `:182-183`).
**Not** URL-safe.

The dependency-free reference implementation is
`packages/sync-client/src/pull/base64.ts:8-30`: it emits padding, strips it on
decode, and throws `invalid base64 input` on a non-alphabet character
(`packages/sync-client/src/pull/base64.ts:30`).

## 4.6 The record envelope on the wire

**Normative.** `PushItem` (`packages/contracts/src/sync-api.ts:225-238`, schema
`PushItemBaseSchema` at `:351-364`):

| Field               | Type                               | Required         |
| ------------------- | ---------------------------------- | ---------------- |
| `id`                | string                             | yes              |
| `type`              | `SyncItemType`                     | yes              |
| `operation`         | `create \| update \| delete`       | yes              |
| `encryptedKey`      | base64                             | yes              |
| `keyNonce`          | base64                             | yes              |
| `encryptedData`     | base64                             | yes              |
| `dataNonce`         | base64                             | yes              |
| `signature`         | base64, 64 bytes decoded           | yes              |
| `signerDeviceId`    | string                             | yes              |
| `clock`             | `Record<string, non-negative int>` | optional         |
| `stateVector`       | string                             | optional         |
| `deletedAt`         | non-negative int (epoch s or ms)   | optional         |
| `deleteAttestation` | base64, 64 bytes decoded           | optional; §4.8.4 |

**`signerDeviceId` is the id of the device whose Ed25519 signing key produced
`signature`, not the id of the device that authored the change and not the
session's device id read from anywhere else.** The two coincide on every path
this feature implements, because a client signs with its own key, so the field
is read straight off the signing identity rather than passed in beside it. They
are named separately because the verifier resolves a public key by this id
(chapter 01 §1.4) and would silently accept a valid signature attributed to the
wrong device if a client filled the field from its session state instead. A
conforming client derives `signerDeviceId` from the same key material it signs
with, in one step, so the two cannot drift.

**`clock`, `stateVector` and `deletedAt` are omitted entirely when absent, never
sent as `null`** (`crates/memry-core/src/protocol/envelope.rs:469-481` on the
wire, `:396-416` in the signed payload;
`packages/sync-client/src/push/record-encrypt.ts:98-100`). This matters: a
canonical CBOR map with a key whose value is an empty map is a different byte
string from the same map with the key absent.

**The record push schema omits `stateVector` entirely.**
`RecordPushItemSchema` is `PushItemBaseSchema.omit({ type: true, stateVector:
true })` re-extended with the record type enum
(`packages/contracts/src/sync-api.ts:384-387`). A conforming client MUST NOT send
`stateVector` on `POST /sync/push`; the field exists on the general `PushItem`
shape and on the signature payload, not on the record push.

## 4.7 Canonical CBOR — `CBOR_FIELD_ORDER` is an allowlist, not the byte order

**This is the single most misread fact in the codebase and the chapter opens the
section with it.**

The encoder is `cborg`'s `encode` applied to a JavaScript `Map` built by walking
the declared field list (`packages/sync-client/src/pull/cbor.ts:9-29`). The Rust
core writes the same bytes without `cborg`
(`crates/memry-core/src/crypto/cbor.rs:93-118`).

**What the field list does** (`packages/sync-client/src/pull/cbor.ts:13-27`):

- **inclusion**: a key is encoded only when it is present in the input **and**
  its value is not `undefined`. `null` is a value and encodes as `f6`.
- **rejection**: a defined key that is not in the list is a hard throw, never a
  silent exclusion, with the message
  `CBOR encoding rejected: fields not in ordering would be excluded: <keys>. Update CBOR_FIELD_ORDER.`
  (`packages/sync-client/src/pull/cbor.ts:15-19`).

**What the field list does NOT do is determine the output byte order.** `cborg`
canonicalises map keys itself, **length-first then bytewise**, which is
**RFC 8949 §4.2.3, "Length-First Map Key Ordering"**. It is **not** §4.2.1: the
core deterministic encoding in §4.2.1 is plain bytewise and is a **different**
order. A Rust crate advertising "canonical" usually means §4.2.1.

`cborg` also sorts **recursively**, including plain nested objects.

**Verified empirically against the `cborg` in this workspace**:

| Input map                                   | Encoded bytes                                                                                | Encoded key order                                   |
| ------------------------------------------- | -------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| `{aa: 1, z: 2}`                             | `a2 617a 02 6161 01`                                                                         | `z`, then `aa`                                      |
| `{d1: 1, aa: 2}`                            | `a2 626161 02 626431 01`                                                                     | `aa`, then `d1`                                     |
| `{metadata: {stateVector, clock: {zz, a}}}` | `a1 686d65746164617461 a2 65636c6f636b a2 6161 02 627a7a 01 6b7374617465566563746f72 627376` | `clock` before `stateVector`; inner `a` before `zz` |

Row 1 is the case where length-first and plain lexicographic order **disagree**:
a lexicographic encoder produces `a2 6161 01 617a 02` and fails here and nowhere
else. Row 3 proves recursion.

**Input insertion order has no effect on the bytes.** The Rust encoder sorts the
encoded keys before it writes them
(`crates/memry-core/src/crypto/cbor.rs:167-184`), and Electron's encoder test
asserts the same for `TOMBSTONE`
(`apps/desktop/src/main/crypto/cbor.test.ts:77-97`).

### 4.7.1 The stale in-code comments — Q04.8

Three comments in the tree claim CBOR preserves a nested object's own key order:
`packages/sync-client/src/pull/record-decrypt.ts:72-74`,
`packages/sync-client/src/push/record-encrypt.ts:74-76`, and the section-number
citation at `apps/desktop/src/main/crypto/cbor.test.ts:70-73`.

**They are wrong about the mechanism.** The encoder sorts. The bytes happen to be
identical either way here because `clock` (5 bytes) is shorter than `stateVector`
(11 bytes). The "clock first, then stateVector" construction discipline is
harmless; the comment is misleading, and a second implementer who believes it
builds an insertion-order encoder that diverges the first time two same-length
keys appear.

**What actually matters, and what the replacement comments say**: a key must be
**absent** rather than `undefined` when neither side has it, because an empty map
is a different byte string from no key at all. All four comments are corrected in
the change that lands this chapter.

**Disposition of Q04.8: answered** (this section).

### 4.7.2 Scalar encoding rules

**Normative**, verified empirically against this workspace's `cborg`:

| Value                 | Bytes                 | Rule                                                    |
| --------------------- | --------------------- | ------------------------------------------------------- |
| `1`                   | `01`                  | shortest-form unsigned integer                          |
| `1000000`             | `1a 000f4240`         | shortest form, 4-byte argument                          |
| `-1`                  | `20`                  | shortest-form negative integer                          |
| `1.5`                 | `f9 3e00`             | **narrowed to float16** when exactly representable      |
| `0.1`                 | `fb 3fb999999999999a` | float64 when narrowing is lossy                         |
| `Uint8Array([1,2,3])` | `43 010203`           | major type 2, byte string, **not** an array of integers |
| `null`                | `f6`                  |                                                         |
| `true`                | `f5`                  |                                                         |

**Float narrowing is the trap**: a Rust encoder that always emits float64
produces a different signature for the same input. See §4.13 for whether a signed
field can be non-integral today.

### 4.7.3 The field-order lists

**Normative**, verbatim from `packages/contracts/src/cbor-ordering.ts:1-27`. Each
is an **allowlist** for its payload.

| Name                     | Fields                                                                                                      | Line     |
| ------------------------ | ----------------------------------------------------------------------------------------------------------- | -------- |
| `SYNC_ITEM`              | `id, type, operation, cryptoVersion, encryptedKey, keyNonce, encryptedData, dataNonce, deletedAt, metadata` | `:2-13`  |
| `TOMBSTONE`              | `id, type, deletedAt, deviceId`                                                                             | `:14`    |
| `LINKING_PROOF`          | `sessionId, devicePublicKey`                                                                                | `:15`    |
| `SCAN_CONFIRM`           | `sessionId, initiatorPublicKey, devicePublicKey`                                                            | `:16`    |
| `KEY_CONFIRM`            | `sessionId, encryptedMasterKey`                                                                             | `:17`    |
| `PROVIDER_AUTH_CONFIRM`  | `sessionId, encryptedProviderAuth`                                                                          | `:18`    |
| `VAULT_TRANSFER_CONFIRM` | `sessionId, encryptedVaultTransfer`                                                                         | `:19`    |
| `ATTACHMENT_MANIFEST`    | `encryptedManifest, manifestNonce, encryptedFileKey, keyNonce`                                              | `:20-25` |
| `DELETE_ATTESTATION`     | `purpose, vaultId, id, type, deletedAt, clock`                                                              | `:26`    |

For `SYNC_ITEM` with every key present, the **encoded** order — verified
empirically against this workspace's `cborg` — is

```
id(2), type(4), keyNonce(8), metadata(8), dataNonce(9), deletedAt(9),
operation(9), encryptedKey(12), cryptoVersion(13), encryptedData(13)
```

sorted length-first then bytewise, which is **not** the list order. Restricted to
the four blob fields it is `keyNonce, dataNonce, encryptedKey, encryptedData`;
chapter 05 §5.8 contrasts that with the JSON sort the server applies to the same
four fields.

**The allowlist applies only at the top level.** Nested keys are sorted by the
encoder and are neither included by nor rejected against the list
(`packages/sync-client/src/pull/cbor.ts:13-19` inspects `Object.keys(data)`
only).

## 4.8 Signature payload v1

**Normative.** Assemble the field set, drop absent keys, encode as canonical CBOR
per §4.7, sign Ed25519 detached, base64 the 64-byte signature
(`crates/memry-core/src/protocol/envelope.rs:366-419`, `:284-285`,
`packages/sync-client/src/push/record-encrypt.ts:59-85`; schema
`SignaturePayloadV1Schema`, `packages/contracts/src/crypto.ts:179-196`).

Rules a second implementation MUST reproduce:

- **The signed values are the base64 _strings_, not the raw ciphertext bytes**
  (`crates/memry-core/src/protocol/envelope.rs:271-274`, `:378-393`).
- `cryptoVersion` is the **literal `1`** on the write side
  (`crates/memry-core/src/protocol/envelope.rs:51`, `:374-377`), and the schema pins it as
  `z.literal(CRYPTO_VERSION)` (`packages/contracts/src/crypto.ts:183`).
- `deletedAt` is included **only when defined**
  (`crates/memry-core/src/protocol/envelope.rs:396-398`).
- `metadata` is included **only when `clock` or `stateVector` exists**, and it
  carries only the ones that exist
  (`crates/memry-core/src/protocol/envelope.rs:400-416`).

**A record push MUST NOT sign `stateVector`, and this rule is not derivable
from the bullet above.** §4.6 already says a record push must not _send_ it, and
§4.10 says the server reconstructs the signature payload **from what it
received** — so an item signed with a `stateVector` the server never sees
produces a payload the server cannot rebuild, and the item fails with
`403 SYNC_INVALID_SIGNATURE`. Not on a malformed item: on every item that
happens to have a state vector.

The bullet above is correct for the **general** writer, which is the case the
committed `record-envelope` vectors pin. The push writer is a narrower one, and
the difference is worth a sentence rather than an inference, because the failure
it prevents is total and looks like a key problem rather than a payload-shape
one. A client whose write path cannot reach a state vector at all — because the
column does not exist on the row it pushes — satisfies this structurally, which
is the safer construction.

### 4.8.1 `metadata.fieldClocks` — Q04.3

`SignaturePayloadV1Schema.metadata` admits `fieldClocks`
(`packages/contracts/src/crypto.ts:192`). **No writer sets it**: neither
`crates/memry-core/src/protocol/envelope.rs:400-416` nor
`packages/sync-client/src/push/record-encrypt.ts:77-82` nor the server's
reconstruction (`apps/sync-server/src/services/sync.ts:159-162`) ever does.

**Normative — a writer MUST NOT set `metadata.fieldClocks`.** Because the
allowlist governs only the top level (§4.7.3), setting it would not be rejected;
it would silently change the signed bytes for that item, and the server, which
reconstructs `metadata` from `clock` and `stateVector` only
(`apps/sync-server/src/services/sync.ts:159-162`), would then compute different
bytes and answer `403 SYNC_INVALID_SIGNATURE`. **A reader therefore never sees
it.** Field clocks travel in the payload (chapter 13), not in the envelope.

**Disposition of Q04.3: answered** (this section).

### 4.8.2 `signedAt` — Q04.4

`EncryptedItem.signedAt` exists in the type
(`packages/contracts/src/crypto.ts:134`) and in the schema
(`packages/contracts/src/crypto.ts:174`). It is **not** in the signed CBOR
(`packages/contracts/src/crypto.ts:179-196` has no such key), **not** in
`PushItem` (`packages/contracts/src/sync-api.ts:225-238`), and no replay window
reads it (chapter 05 §5.7 is a clock rule, not a timestamp rule).

**Normative — `signedAt` is unused.** A conforming client MUST NOT send it and
MUST ignore it on read. It is not removed here because removing it is a contract
change with no benefit; it is recorded so a Rust type derived from the contract
does not model it as meaningful.

**Disposition of Q04.4: answered** (this section).

### 4.8.3 `CBOR_FIELD_ORDER.TOMBSTONE` — Q04.6

`TOMBSTONE` (`packages/contracts/src/cbor-ordering.ts:14`) has **no producer**.
Tombstones travel as ordinary signed records with `deletedAt` set (chapter 05
§5.12).

**Normative — `TOMBSTONE` is reserved and unused.** A conforming client never
encodes under it. The Rust core names it and never encodes under it
(`crates/memry-core/src/crypto/cbor.rs:33-35`, `:49`); only Electron's
insertion-order test encodes it
(`apps/desktop/src/main/crypto/cbor.test.ts:77-97`).

**Disposition of Q04.6: answered** (this section).

### 4.8.4 The delete attestation (#2408)

A tombstone's `signature` covers its encrypted payload, and the server sheds
that payload after `version_history_days` (chapter 05 §5.12.3). The delete
attestation is a second, content-free Ed25519 signature that survives the
shed, so a purged tombstone stays verifiable.

**Normative — which writes carry one.** A push with `operation: 'delete'`, a
`type` in `RECORD_CLOCK_REQUIRED_ITEM_TYPES`, a non-empty `clock` and a
`deletedAt` MUST carry `deleteAttestation`. Every other write carries none
(`deleteClaimOf`, `packages/contracts/src/delete-attestation.ts`, the one rule
the signers and the server share). Without a pushed `deletedAt` the server
stores its own time, which a device cannot sign in advance.

**Normative — the bytes.** Encode, under the `DELETE_ATTESTATION` allowlist
(§4.7.3), the map (v2; v1, which writers sign until the flip, is below)

| Key         | Value                                                               |
| ----------- | ------------------------------------------------------------------- |
| `purpose`   | the text `memry-delete-attestation-v2`                              |
| `vaultId`   | the vault the push is routed to: its `X-Memry-Vault-Id` value       |
| `id`        | the item id                                                         |
| `type`      | the item type                                                       |
| `deletedAt` | the pushed `deletedAt`, exactly as pushed (seconds or ms)           |
| `clock`     | the pushed `clock`, exactly as pushed; a nested map, sorted by §4.7 |

sign it Ed25519 detached with the same device key as `signature`, and base64
the 64 bytes. The desktop pushes `deletedAt` in seconds and the Rust core in
milliseconds; the server stores and serves the pushed value, so neither is
normalised. Readers treat a value below `10^11` as seconds and any other as
ms, including the server's tombstone expiry
(`apps/sync-server/src/services/cleanup.ts`, #3053). Writers: the Rust core
(`crates/memry-core/src/protocol/delete_attestation.rs`, called at
`crates/memry-core/src/protocol/account/seal.rs:255-268`),
`packages/sync-client/src/push/record-encrypt.ts`, and Electron
(`apps/desktop/src/main/sync/encrypt.ts:93-102`). Vectors:
`packages/contracts/test-vectors/delete-attestation.json`.

**Normative — versions (#5247).** v2 binds the vault, so the server cannot
replay a delete attested in one vault of the account into another, where a
name-keyed id (a journal day, a tag, a property definition) names a different
item. v1 is the same map with `purpose` `memry-delete-attestation-v1` and no
`vaultId` (`packages/contracts/src/delete-attestation.ts:69-76`); every build
before #5247 signs it.

- A writer MUST sign v1 until the writer flip. A server that predates v2
  verifies a v2 attestation as v1 and rejects the delete as
  `403 SYNC_INVALID_SIGNATURE`, and a client cannot tell an old server from a
  hostile one, so a writer MUST NOT fall back to v1 on a rejection. Writers:
  Electron passes no vault id (`apps/desktop/src/main/sync/engine/push-coordinator.ts:334`,
  used at `apps/desktop/src/main/sync/encrypt.ts:97`); the Rust core seals
  without a vault (`crates/memry-core/src/api/sync/pass.rs:214-215`). The flip to
  v2 (`AccountSealer::with_vault`, `crates/memry-core/src/protocol/account/seal.rs:202`)
  is held until production servers verify v2 and the version floor (chapter 11) excludes builds that refuse a v2 purged marker.
- A verifier MUST accept v2 whose `vaultId` is the vault it serves or syncs,
  and MUST accept v1 (`packages/contracts/src/delete-attestation.ts:83`;
  server `apps/sync-server/src/services/sync.ts:225`; Electron
  `apps/desktop/src/main/sync/delete-attestation.ts:53`; Rust
  `crates/memry-core/src/protocol/delete_attestation.rs:141-154`,
  `crates/memry-core/src/sync/purged_markers.rs:169`).
- A client that holds an attested purged marker and cannot read its vault id
  MUST end the pull with an error and keep its cursor, never check v1 only
  (Electron, `apps/desktop/src/main/sync/engine/pull-envelope.ts:226-228`). The Rust core
  fails the by-id pull that carries one, so the manifest reconcile ends with an
  error and a `SYNC_DELETE_WINS` item is deferred
  (`crates/memry-core/src/sync/pull/shared_apply.rs:85-94`).

The two purposes are disjoint, so a v2 signature never verifies as v1, nor in
another vault. The signature is 64 bytes in both versions and carries no
version byte: the verifier tries v2 for its vault, then v1. Residual risk: v1
names no vault, so a v1 attestation stays replayable across vaults until v1 is
retired. The record signature binds no vault either (chapter 01 §1.7).

**Not bound:** `signerDeviceId`, which selects the verifying key, so a
swapped id fails verification.

**Domain separation.** The attestation always carries `purpose` and never the
payload fields; the record signature always carries `operation`,
`cryptoVersion` and the four payload fields and never `purpose`, which the
`SYNC_ITEM` allowlist rejects. Canonical CBOR is injective, so no byte string is
both. A CRDT update signature covers `noteId ‖ bytes`, whose first byte is an id
character, never a map header.

**Server.** It verifies the attestation per item, after the record signature,
under the signer's `auth_public_key`: v2 for the vault the request resolves to
(chapter 05 §5.2), else v1. One that does not verify, or does not
decode, is that item's `SYNC_INVALID_DELETE_ATTESTATION` in `rejected[]`
(servers before #5247 sent `SYNC_INVALID_SIGNATURE`); the
request is still a 200 and the neighbours commit (chapter 05 §5.4). An
attestation on a write with no claim is ignored and not stored. An accepted
write stores the verified attestation in `sync_items.delete_attestation`, or
NULL, so any later accepted write without one clears it (migration
`0015_sync_items_delete_attestation.sql`). The shed keeps the column.

## 4.9 Two divergences between the read and write sides

**Normative.** Both are real and a second implementation MUST match the behaviour
described, not the one it would guess.

1. **The read side defaults a missing `operation` to `'update'`**
   (`packages/sync-client/src/pull/record-decrypt.ts:60`), while the push schema
   makes `operation` required
   (`packages/contracts/src/sync-api.ts:364`) and the server uses
   `item.operation` directly
   (`apps/sync-server/src/services/sync.ts:153`). A reader MUST apply the
   `'update'` default so that an item written by a path that omitted it still
   verifies.
2. **The server signs with a hardcoded `CRYPTO_VERSION`, not the version the
   item declared** (`apps/sync-server/src/services/sync.ts:154`). See §4.10.

## 4.10 Server-side validation, in order — and Q04.5

**Normative.** Before any signature check
(`apps/sync-server/src/services/sync.ts:91-136`):

| Check                          | Rule                                       | Failure                                                      |
| ------------------------------ | ------------------------------------------ | ------------------------------------------------------------ |
| `keyNonce` decoded length      | exactly 24                                 | `400 CRYPTO_INVALID_PAYLOAD` (`:92-98`)                      |
| `encryptedKey` decoded length  | at least `32 + 16 = 48`                    | `400 CRYPTO_INVALID_PAYLOAD` (`:100-108`)                    |
| `encryptedData` decoded length | at most `MAX_ENCRYPTED_DATA_BYTES = 5 MiB` | `400 CRYPTO_INVALID_PAYLOAD` (`:110-117`, constant at `:30`) |
| `signature` decoded length     | exactly 64                                 | `400 CRYPTO_INVALID_PAYLOAD` (`:119-126`)                    |

Then, per item
(`apps/sync-server/src/services/sync.ts:139-178`):

| Condition                                                                       | Answer                                       |
| ------------------------------------------------------------------------------- | -------------------------------------------- |
| signer device unknown                                                           | `404 AUTH_DEVICE_NOT_FOUND` (`:134`)         |
| signer device revoked                                                           | `403 AUTH_DEVICE_REVOKED` (`:137`)           |
| signature does not verify                                                       | `403 SYNC_INVALID_SIGNATURE` (`:166`)        |
| delete attestation present on an attestable delete and does not verify (§4.8.4) | `SYNC_INVALID_DELETE_ATTESTATION` (per item) |

**Q04.5 — the server rewrites `cryptoVersion` to `1`.** It reconstructs the
signature payload with `cryptoVersion: CRYPTO_VERSION`
(`apps/sync-server/src/services/sync.ts:154`) rather than with the value the
item declared. **Normative: this is correct and intended today**, because
`cryptoVersion` is not a wire field on `PushItem` at all
(`packages/contracts/src/sync-api.ts:225-238`) — there is nothing for the client
to have declared. The signed constant is `1` on both sides (§4.8), so the
reconstruction is exact. **When a version 2 is introduced,
`cryptoVersion` must become a push field and the server must sign the declared
value**; until then a client MUST sign the literal `1`.

**Disposition of Q04.5: answered** (this section).

## 4.11 The packed CRDT envelope — Q04.1

**Normative.** Total header **160 bytes**, signature at offset **96**. All fields
are opaque byte runs: no integers, therefore no endianness.

| Offset | Length | Field                                                |
| -----: | -----: | ---------------------------------------------------- |
|      0 |     24 | `dataNonce`, the XChaCha20 nonce of the ciphertext   |
|     24 |     24 | `keyNonce`, the nonce of the wrapped file key        |
|     48 |     48 | `wrappedKey`, a 32-byte file key plus a 16-byte tag  |
| **96** |     64 | Ed25519 detached signature                           |
|    160 |   rest | ciphertext: compressed Yjs update, AEAD tag included |

`HEADER_LEN = NONCE_LEN + NONCE_LEN + WRAPPED_KEY_LEN + SIGNATURE_LEN = 24 + 24 +
48 + 64` (`crates/memry-core/src/protocol/crdt_envelope.rs:38-49`; twin at
`packages/sync-client/src/pull/record-decrypt.ts:103-106`). Written at
`crates/memry-core/src/protocol/crdt_envelope.rs:170-176`, `:183`; read at
`:205`, `:228-232`.

**Minimum accepted length is 161** — `HEADER_LEN + 1`
(`crates/memry-core/src/protocol/crdt_envelope.rs:53`, `:189-196`,
`packages/sync-client/src/pull/record-decrypt.ts:122`). A 160-byte blob is
rejected with `CRDT update too short: 160 bytes`.

**Core obligation.** `HEADER = 160`, `SIG_OFF = 96`, reject `len < 161`, and
**verify the signature before unwrapping the key**.

### 4.11.1 The two rejection codes

**Normative.** A packet is rejected for exactly two reasons, and a conforming
implementation must distinguish them, because they mean different things to a
caller: one is a malformed packet to drop, the other is a trust failure to
report.

| Code                | Condition                                                  |
| ------------------- | ---------------------------------------------------------- |
| `too-short`         | `len < 161`, checked before any crypto                     |
| `signature-invalid` | the detached signature did not verify over §4.12's message |

Reading a packet under the wrong note id is `signature-invalid`, **not** an
AEAD failure — the id is the first run of the signed message, so it never
reaches the cipher. Tampering with the ciphertext is also `signature-invalid`,
because the ciphertext is inside the signed message; a conforming reader never
reports an AEAD tag failure for either.

`crdt-update.json` carries these codes as `expectErrorCode` on every error case
that also carries a message. The message is one implementation's English and a
second port must not reproduce it; **the code is the contract**.

**A stale comment in Electron's `crdt-encrypt.ts` once put the signature slot at
offset 72.** It is at 96 (`crates/memry-core/src/protocol/crdt_envelope.rs:45`),
and the comment now says so
(`apps/desktop/src/main/sync/crdt-encrypt.ts:35-36`). No 168-byte figure survives anywhere in the tree.

**Disposition of Q04.1: answered** (this section).

## 4.12 The CRDT signed message and AAD

**Normative.** The signed message is

```
UTF-8(noteId) ‖ packed[0..96) ‖ packed[160..end)
```

— the 64-byte signature slot is **excised**, and on write the signature is
computed while that slot is still zero-filled
(`crates/memry-core/src/protocol/crdt_envelope.rs:138-144`; the buffer is
allocated zeroed at `:170` and the signature is written at `:183`, after
`:179-182` computes it). Read side: `packages/sync-client/src/pull/record-decrypt.ts:129-135`.

**The note id is therefore authenticated, not merely associated**: a packet made
for one note fails as a **signature** error when read as another, not as an AEAD
error (`packages/sync-client/src/push/roundtrip.test.ts:173-188`).

**AEAD associated data for the CRDT content is the UTF-8 note id**
(`crates/memry-core/src/protocol/crdt_envelope.rs:165`, `:235`). **The key
unwrap uses no AAD** (`crates/memry-core/src/protocol/crdt_envelope.rs:157-162`,
`:230` pass `None`).

The platform-free provider interface types AAD as a `string`, a constraint the
removed React Native binding imposed, with `''` meaning libsodium NULL
(`packages/sync-client/src/pull/crypto-provider.ts:10-13`, `:24`).

**Order of operations on read**, identical in both envelopes: verify the
signature, then unwrap the file key, then decrypt, then decompress, then zero the
file key (`packages/sync-client/src/pull/record-decrypt.ts:82-100`, `:137-153`).

### 4.12.1 `EncryptedCrdtItem` — Q04.2

`EncryptedCrdtItem` and `EncryptedCrdtItemSchema` declared `encryptedSnapshot`,
`snapshotNonce` and `stateVector`. **Nothing on the wire had those fields**, and
nothing produced the type: snapshots ship as the same packed blob as updates
(chapter 07 §7.11).

**Normative — the type was dead, a pre-packed-envelope relic, and a Rust type
derived from it would be wrong.** A conforming client MUST NOT model it. It was
removed from `packages/contracts/src/crypto.ts` under **#2186**, together with
the correction of `CRDT_SYNC_ITEM_TYPES` (chapter 07 §7.1.1); no runtime code
referenced it.

**Disposition of Q04.2: answered** (this section).

## 4.13 Can a signed field be non-integral — Q04.7

**Today, no.** Every signed numeric field is an integer by construction:
`cryptoVersion` is the literal `1` (§4.8); every clock tick is
`z.number().int().nonnegative()`
(`packages/contracts/src/sync-api.ts:318`); and `deletedAt` on the push item is
`z.number().int().min(0)` (`packages/contracts/src/sync-api.ts:373`).

**But `SignaturePayloadV1Schema.deletedAt` is a bare `z.number().optional()` with
no `.int()`** (`packages/contracts/src/crypto.ts:188`), so the signature schema
admits a fractional value that would encode as a float and hit the float16
narrowing rule of §4.7.2.

**Normative — a conforming writer MUST NOT sign a non-integral number.**
`deletedAt` is epoch milliseconds and MUST be an integer. A reader that receives
one anyway MUST encode it with the §4.7.2 float rules rather than rounding it,
because rounding changes the signed bytes and turns a verifiable item into a
`403`. The two float cases are pinned as vectors (`cbor-canonical.json` cases 10
and 11) so the behaviour is fixed rather than discovered.

**Disposition of Q04.7: answered** (this section).

## 4.14 Per-item size ceiling

**Normative** (`packages/sync-client/src/note-size.ts:16-31`):

| Constant                      | Value                                   |
| ----------------------------- | --------------------------------------- |
| `SYNC_ITEM_MAX_ENCRYPT_BYTES` | `5 * 1024 * 1024`                       |
| `SYNC_ITEM_ENCRYPT_OVERHEAD`  | `1.37`                                  |
| `NOTE_SYNC_MAX_BYTES`         | `floor(5242880 / 1.37)` = **3 826 919** |
| `NOTE_SYNC_WARN_RATIO`        | `0.8`                                   |
| `NOTE_SYNC_WARN_BYTES`        | `floor(3826919 * 0.8)` = **3 061 535**  |

The check runs **before any crypto** and raises a non-retryable
`ItemTooLargeError`
(`crates/memry-core/src/protocol/envelope.rs:79-84`, `:233-241`, `:248`,
`packages/sync-client/src/push/record-encrypt.ts:40-46`). It is typed so the
batch layers can distinguish it from a crypto failure and name the note that
stopped syncing.

## 4.15 The vault-name envelope

**Normative.** A vault's display name is its own small envelope, **not** a record
payload. XChaCha20-Poly1305 under the **vault key** with AAD
`vault-name-v1:<vaultUuid>`
(`crates/memry-core/src/crypto/vault_name.rs:25-32`, `:42-55`), a fresh
24-byte random nonce per seal, yielding `encryptedName` and `nameNonce`, both
standard base64 with padding
(`crates/memry-core/src/crypto/vault_name.rs:71-74`).

**Its failure contract differs from every other envelope in this chapter: decrypt
failure returns `null` rather than throwing**
(`crates/memry-core/src/crypto/vault_name.rs:77-100`). A client that reuses
the item envelope for a vault name produces the wrong bytes; a client that
propagates a throw here breaks the vault list. Unpadded base64 and a nonce other
than 24 bytes are refused. An opened plaintext decodes as `TextDecoder` does:
bytes that are not UTF-8 become U+FFFD, and one leading byte-order mark (U+FEFF)
is dropped (`:98-99`).

## 4.16 The vault-icon envelope

**Normative.** A vault's icon is sealed exactly like its name (§4.15), under the
same vault key, with its own AAD `vault-icon-v1:<vaultUuid>`
(`crates/memry-core/src/crypto/vault_name.rs:29`, `:42-55`), yielding
`encryptedIcon` and `iconNonce`. The distinct AAD means a name envelope never
opens as an icon and an icon never opens as a name. Decrypt failure returns
`null`, and the plaintext decodes, as for the name.

The plaintext is `icon:<HugeiconName>` (a Hugeicons library icon) or an emoji of
at most 32 UTF-16 code units; `custom:` uploaded icons are refused
(`packages/contracts/src/vault-api.ts`, `VaultIconSchema`). A reader that
decrypts a value it cannot validate MUST keep its local icon rather than clear
it. A reset to the default icon is not an envelope: it travels as both fields
`null` with a change time (chapter 05 §5.11.1).

The Rust core implements both envelopes in
`crates/memry-core/src/crypto/vault_name.rs`.
`packages/contracts/test-vectors/vault-name.json`, generated from Electron's
functions with a fixed nonce, pins the seals byte for byte and the reader's
refusals and decoding.

## 4.17 The agent at-rest envelope

**Normative.** Desktop seals an agent conversation's title and a message's
content and attachments in its local database, never on the wire: the sync
payload carries them as plain JSON inside the record envelope (§4.6). The
sealed column is the JSON text `{"version":1,"nonce":<base64>,"ciphertext":<base64>}`,
in that key order with no whitespace
(`crates/memry-core/src/crypto/agent_envelope.rs:74-79`, `:101-106`,
`crates/memry-core/src/crypto/agent_payload.rs:62-67`).

- XChaCha20-Poly1305 (§4.3) under the **vault key**, a fresh 24-byte random
  nonce per seal, and the associated data `memry/1/<purpose>` in UTF-8, where
  `<purpose>` is `agent_conversation_title`, `agent_message_content` or
  `agent_attachments` (`crates/memry-core/src/crypto/agent_envelope.rs:37-48`).
  The purpose keeps a title from
  opening as a message body.
- `nonce` and `ciphertext` are standard base64 with padding (§4.5); the
  ciphertext carries the 16-byte tag.
- The plaintext is the title text, or `JSON.stringify` of the message content
  or the attachment list (`crates/memry-core/src/crypto/agent_payload.rs:62-66`).
- A reader refuses a `version` other than `1`
  (`crates/memry-core/src/crypto/agent_envelope.rs:117-119`) and an
  envelope that does not authenticate, and ignores keys it does not know
  (`JSON.parse`). Plaintext bytes that are not UTF-8 decode with U+FFFD,
  and one leading byte-order mark (U+FEFF) is dropped (`TextDecoder` with
  `ignoreBOM` false, `crates/memry-core/src/crypto/agent_envelope.rs:128-129`).
  `nonce` must decode to 24 bytes (`:122-124`).

The Rust core implements it in `crates/memry-core/src/crypto/agent_envelope.rs`.
`packages/contracts/test-vectors/agent-envelope.json`, generated from
Electron's functions with a fixed nonce, pins the seal byte for byte and the
reader's refusals.
