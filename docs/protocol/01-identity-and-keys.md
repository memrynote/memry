# 01 — Identity and keys

**Status**: normative. Every normative sentence carries a `path:line` citation
(chapter 00 §0.1).

This chapter specifies how a user's recovery phrase becomes every key in the
system, what a device's identity is, and what a conforming client stores.

## 1.1 The key chain

**Normative.** Three steps, in order. Nothing else derives a master key.

| Step                | Input                          | Function                                                                        | Parameters                                                                                                 | Output   |
| ------------------- | ------------------------------ | ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | -------- |
| phrase → seed       | 24-word BIP39 English mnemonic | `Mnemonic::to_seed_normalized` (`crates/memry-core/src/crypto/recovery.rs:107`) | PBKDF2-HMAC-SHA512, **2048** iterations, salt the literal ASCII string `mnemonic`, **no** BIP39 passphrase | 64 bytes |
| seed → master key   | the 64-byte seed               | `crypto_pwhash` (`crates/memry-core/src/crypto/keys.rs:113-119`)                | `crypto_pwhash_ALG_ARGON2ID13`, opslimit **3**, memlimit **67108864**, 16-byte salt                        | 32 bytes |
| master key → subkey | the 32-byte master key         | `crypto_kdf_derive_from_key` (`crates/memry-core/src/crypto/keys.rs:128`)       | see §1.2                                                                                                   | 32 bytes |

Parameter constants: `ARGON2_PARAMS.OPS_LIMIT = 3`,
`ARGON2_PARAMS.MEMORY_LIMIT = 67108864`, `ARGON2_PARAMS.SALT_LENGTH = 16`
(`packages/contracts/src/crypto.ts:28-32`).

**Argon2id parallelism is never passed.** libsodium's `crypto_pwhash` uses
parallelism 1 internally and that is the canonical value for this protocol
(`packages/contracts/src/crypto.ts:25-27`). A Rust implementation MUST use
parallelism 1, not the 4 some prose elsewhere mentions.

`kdfSalt` is 16 random bytes (`crates/memry-core/src/crypto/keys.rs:29-31`)
transported as base64 with the **standard** alphabet and padding
(`general_purpose::STANDARD`, `crates/memry-desktop/src/account/recovery.rs:69`).

## 1.2 The KDF context table

**Normative**, verbatim from `crates/memry-core/src/crypto/keys.rs:55-91`. The
logical context string is a lookup key; the eight-byte value handed to libsodium
is the `ctx` column. All seven subkeys are 32 bytes.

| Logical context         | libsodium `ctx` | subkey id | Used for                             |
| ----------------------- | --------------- | --------: | ------------------------------------ |
| `memry-vault-key-v1`    | `memryvlt`      |         1 | the vault key                        |
| `memry-signing-key-v1`  | `memrysgn`      |         2 | **reserved**, see §1.2.1             |
| `memry-verify-key-v1`   | `memryvrf`      |         3 | **reserved**, see §1.2.1             |
| `memry-key-verifier-v1` | `memrykve`      |         4 | the account key verifier             |
| `memry-linking-enc-v1`  | `memrylnk`      |         5 | linking transport key (chapter 03)   |
| `memry-linking-mac-v1`  | `memrymac`      |         6 | linking MAC key (chapter 03)         |
| `memry-linking-sas-v1`  | `memrysas`      |         7 | short verification code (chapter 03) |

Three of the logical names are also declared in contracts:
`KEY_DERIVATION_CONTEXTS.VAULT_KEY` and `.KEY_VERIFIER`
(`packages/contracts/src/crypto.ts:20-23`), and the three
`LINKING_HKDF_CONTEXTS` (`packages/contracts/src/crypto.ts:55-59`). The mapping
from logical name to `ctx` and id exists only in the implementation,
`crates/memry-core/src/crypto/keys.rs:55-91` (the three linking rows again at
`crates/memry-core/src/protocol/linking.rs:52-63`), and in the vector fixture table
(`packages/contracts/scripts/vector-fixtures.ts:18-19`). A conforming client
MUST reproduce all seven rows exactly; they are pinned as vectors under
`kdfDeriveFromKey` in `packages/contracts/test-vectors/crypto-vectors.json`.

**"HKDF" in older prose means this**: libsodium's BLAKE2b-based
`crypto_kdf_derive_from_key`, **not** HKDF-SHA256
(`packages/contracts/src/crypto.ts:53-54`).

### 1.2.1 Subkey ids 2 and 3 — Q01.1

`memry-signing-key-v1` (id 2) and `memry-verify-key-v1` (id 3) have **no
production caller anywhere in the tree**. The only references are the two
implementation maps and the committed vectors
(`packages/contracts/test-vectors/crypto-vectors.json:77`, `:85`). The
device signing key is a random Ed25519 pair, not a derived one (§1.5), so
nothing needs them.

**Normative — they are reserved, not dead.** A conforming client MAY omit the
derivation. A conforming client MUST NOT reuse subkey id 2 or id 3, or the
context strings `memrysgn` and `memryvrf`, for any other purpose. Both remain in
the vector set so that a future user of either id is forced to change a
committed vector and therefore this chapter (chapter 00 §0.8, obligation 3).

**Disposition of Q01.1: answered** (this section).

## 1.3 Recovery phrase normalisation — Q01.2

**Normative.** Before `validateMnemonic` and before `mnemonicToSeed`, a client
MUST apply these five steps, in this order:

1. NFKD-normalise;
2. trim leading and trailing whitespace;
3. collapse every run of whitespace to a single U+0020;
4. lowercase;
5. reject unless the result is a valid **24-word English** BIP39 mnemonic with a
   correct checksum.

`mnemonicToSeed` MUST then run with an **empty** passphrase: PBKDF2-HMAC-SHA512,
c=2048, dkLen=64, salt the literal ASCII `mnemonic`. Seed derivation MUST NOT run
on a phrase that failed validation.

The BIP39 library layer supplies only step 1 — `bip39@3.1.0`'s
`normalize(str) = str.normalize('NFKD')`, matched by `@scure/bip39@2.3.0`.
Memry's application layer supplies the other four:
`crates/memry-core/src/crypto/recovery.rs:34-42`. Validation gates derivation on both:
desktop `crates/memry-desktop/src/account/recovery.rs:138` precedes `:155`, and the
core's `phrase_to_seed` validates first (`crates/memry-core/src/crypto/recovery.rs:100-104`).

**Mandating this changes no existing phrase.** Every master key in existence was
derived from a canonical phrase: at creation the seed comes straight from
the generator's 24-word output
(`crates/memry-core/src/crypto/recovery.rs:53-60`), canonical by construction; at
recovery both shipped clients canonicalise first. The English wordlist is
lowercase ASCII, so steps 2 to 4 are the identity on a canonical phrase. A
non-canonical phrase is rejected by Electron's case-sensitive, single-space
`validateMnemonic` before any seed exists.

**Two implementation traps a second implementation MUST handle.**

- JavaScript's `\s` is Unicode `White_Space` **plus U+FEFF**; Rust's
  `char::is_whitespace` is `White_Space` **without** it. Define the whitespace
  class as "`White_Space` or U+FEFF", or strip U+FEFF explicitly.
- Lowercase **ASCII only**, then reject any non-ASCII byte. A Unicode lowercase
  pass invites locale surprises and buys nothing: no non-ASCII phrase survives
  validation.

**Wrong word order needs no special handling.** The BIP39 checksum catches a
reordering with probability 255/256, and the residual 1/256 reaches Argon2id and
fails the account key verifier
(`crates/memry-desktop/src/account/recovery.rs:157-158`). Nothing is persisted
before the verifier passes.

**Disposition of Q01.2: answered** (this section).

## 1.4 The two verifiers

There are two verifiers and they MUST NOT be confused.

### 1.4.0 Where a client gets a peer's public key

**Normative.** Chapter 04 §4.8 has the verifier "resolve a public key by
`signerDeviceId`", which presumes a directory that no chapter named.

It is **`GET /auth/devices`**. The response's `devices[]` each carry
`signingPublicKey` — the same Ed25519 key the device committed at registration
(chapter 02 §2.3) — alongside the device id, whose field is spelled `id`. The
full shape is in chapter 02 §2.1.1. That list is the only source; a
client caches it, and a `signerDeviceId` it cannot resolve means refetching the
list before treating the record as unverifiable.

A record whose signer cannot be resolved is **unverified, not invalid**: it is
recorded as unapplied rather than dropped, because a device registered after
this client last fetched the list is the ordinary case, not an attack.

**It is therefore its own outcome, not a signature failure.** A client MUST NOT
report an unresolvable signer as `signature-invalid` (chapter 04 §4.11.1): that
code means the bytes were tampered with, and using it here would turn "we have
not refetched the device list yet" into a security incident in the logs, and
would tell a user their data is corrupt when it is merely new.

### 1.4.1 Account key verifier (server-visible)

**Normative.** The account key verifier is literally

```
base64_standard( crypto_kdf_derive_from_key(32, 4, "memrykve", masterKey) )
```

with **no hash wrapper** (`crates/memry-core/src/crypto/keys.rs:144-147`). It is
served by `GET /auth/recovery-info` and `GET /auth/key-verifier` (chapter 02).

**Comparison is over the base64 _strings_ re-encoded as UTF-8, not over the
decoded bytes** (`crates/memry-core/src/crypto/keys.rs:156-158`): both sides
are taken as their UTF-8 bytes, lengths compared first, then `sodium_memcmp`
(`crates/memry-core/src/crypto/sodium.rs:52-62`).
A Rust implementation that compares decoded bytes accepts every correct input and
fails to reject some incorrect ones, because two distinct base64 spellings can
decode to the same bytes. Reproduce the string comparison.

### 1.4.2 Local vault key verifier (never leaves the device)

**Normative.**

```
base64_standard( crypto_generichash(32, utf8("memry/vault-key-verifier/v1/" + vaultId), key = vaultKey) )
```

— a keyed BLAKE2b-256 whose **key** is the vault key and whose **message** is the
context string with the vault id appended
(`crates/memry-core/src/crypto/keys.rs:165-169`). Stored in the local
`meta` table under `vault.crypto.verifier.v1`
(`crates/memry-core/src/domain/agent_records.rs:146`). It MUST NOT be sent to
the server.

A change in this value means the vault key changed. The Electron desktop then
purges key-scoped sync state so a stale cursor cannot skip items. **The core
currently refuses without purging**: the first key installed binds the
verifier, and a vault key whose verifier differs from the stored one is
refused (`crates/memry-core/src/domain/agent_records.rs:143-165`, called only
when a key is installed, `crates/memry-core/src/api/vault.rs:174`). Nothing in
the core deletes or rebinds the stored verifier, so a stale verifier (one an
Electron import carried over, for example) keeps sync refused on every open.
This is a known defect, not a rule a client follows; the rebind is #6523.

## 1.5 Device identity

**Normative.** There are two device identity values, and each has its own job
on the wire: the server-assigned id signs, and the locally derived id keys the
core's field clocks.

- **Locally derived device id**:
  `hex(crypto_generichash(16, ed25519PublicKey, key = null))`, 32 lowercase hex
  characters (`crates/memry-core/src/crypto/keys.rs:176-179`, recomputed from a
  stored secret key at `crates/memry-core/src/api/auth.rs:252-256`). Pinned as `ed25519.deviceIdHex` in
  `packages/contracts/test-vectors/crypto-vectors.json`.
- **Server-assigned device id**: the `deviceId` returned by
  `POST /auth/devices` (`crates/memry-core/src/protocol/auth.rs:154`), stored at
  `crates/memry-desktop/src/account/recovery.rs:270` and used as the device's
  identity thereafter (`crates/memry-core/src/api/auth.rs:230-243`,
  `crates/memry-core/src/api/sync/pass.rs:203-206`).

**A conforming client stores and sends the server-assigned id as its signer.**
It is what travels as `signerDeviceId` on a record envelope (chapter 04); the
server looks a signer up among the account's registered devices, so a record
signed with the locally derived id is refused
(`crates/memry-core/src/api/auth.rs:222-244`, `registered_device_id`).

**Field clocks are keyed by the locally derived id.** The core stamps every
local write's clock tick (chapter 06) with the locally derived id, never with
the server-assigned one: every local writer takes a `LocalDevice`, whose id is
`local_device_id_hex` of the signing public key
(`crates/memry-core/src/api/auth/identity.rs:99-119`;
`crates/memry-core/src/api/notes_write.rs:10-15`), and passes it to the tick
(`crates/memry-core/src/domain/notes/mod.rs:485-491`,
`crates/memry-core/src/domain/task_merge.rs:414-419`). The Electron desktop keys
its ticks by the server-assigned id. The two ids never collide: one is a UUID,
the other 32 hex characters, and both are fixed by the same signing key, so they
change together. A clock therefore MAY carry both forms, and a reader MUST NOT
assume a clock key names a registered device. The purged-tombstone guard
(chapter 05 §5.12.3) does assume it today: it refuses a marker whose clock
carries a key that is neither in the local row's clock nor a known signer
(`crates/memry-core/src/sync/hardening/purged.rs:343-350`), and the known
signers are server-assigned ids
(`crates/memry-core/src/sync/driver/cipher.rs:196-199`), so a delete made on a
core device can be refused on a device that never saw that device edit the
item. That is a known defect; the reader fix is #6546. The Electron desktop's
guard refuses the same way; #6546 fixes the core's reader only.

**The device signing key is random, not derived.** `crypto_sign_keypair()`
(`crates/memry-core/src/api/auth/identity.rs:82`) — it comes from neither the master
key nor the seed, so a device that loses its keychain cannot recreate it and
MUST register anew. Lengths (`packages/contracts/src/crypto.ts:40-45`): seed 32,
public key 32, secret key 64, signature 64. The public key travels as standard
base64 in `authPublicKey`
(`crates/memry-core/src/api/auth.rs:274`).

## 1.6 What a client stores — Q01.3

**Normative.** A conforming client stores the 32-byte **master key**, one per
account, in device secure storage, and **MUST NOT persist the vault key**. The
vault key is derived on demand and held in memory only.

Desktop does exactly this: `KEYCHAIN_ENTRIES.MASTER_KEY`
(`packages/contracts/src/crypto.ts:71`) is written at
`crates/memry-desktop/src/account/recovery.rs:267`, and the vault key is
derived per use and zeroed
(`crates/memry-core/src/api/sync/pass.rs:201-202`).

The master key, not the vault key, is what a second device needs: approving
another device's link (chapter 03), recomputing the account key verifier to
detect a mismatch (§1.4.1), and binding the local vault key verifier
(`crates/memry-desktop-kernel/src/session/at_rest_key.rs:164-177`). A vault-key-only
client can do none of these and cannot re-derive anything if a new subkey id is
ever introduced (§1.2.1). Deriving the vault key costs one BLAKE2b KDF call, not
an Argon2id pass, so there is no performance argument for caching it.

**Disposition of Q01.3: answered** (this section).

## 1.7 One vault key per account — Q01.4

**Normative.**

```
vaultKey := crypto_kdf_derive_from_key(32, 1, "memryvlt", masterKey)
```

No vault id and no other per-vault input enters the derivation. A conforming
client **MUST NOT** mix `vaultId` into the vault key. `vaultId` MAY be mixed into
a **local** verifier only (§1.4.2). Separation between vaults is server routing
plus item ids, nothing else.

Every derivation site passes the same fixed context through the core's
`derive_vault_key` (`crates/memry-core/src/crypto/keys.rs:138`), as in
`crates/memry-core/src/api/sync/pass.rs:202` and
`crates/memry-desktop-kernel/src/session/at_rest_key.rs:169`. Exactly one `MASTER_KEY` keychain entry
exists per account (`packages/contracts/src/crypto.ts:71`).

**Security-critical consequence.** Because all vaults on an account share one
key, **a ciphertext from vault A decrypts cleanly under vault B**. A conforming
client **MUST NOT rely on decryption failure to detect a mis-routed record**.
Vault association is a routing fact carried outside the ciphertext — the
`X-Memry-Vault-Id` header and the route parameter
(`apps/sync-server/src/middleware/paid-sync.ts:74`,
`apps/sync-server/src/routes/sync.ts:144`) — and MUST be checked explicitly.

FR-021 therefore holds with no extra key exchange: a client holding the master
key can open every vault on the account, and choosing one is
`GET /sync/vaults` plus routing. There is no per-vault keychain entry.

**Disposition of Q01.4: answered** (this section).

## 1.8 Secret storage

**Normative.** Five keychain entries
(`packages/contracts/src/crypto.ts:70-76`):

| Entry                | Account              | Value                          |
| -------------------- | -------------------- | ------------------------------ |
| `MASTER_KEY`         | `master-key`         | 32 raw bytes                   |
| `DEVICE_SIGNING_KEY` | `device-signing-key` | the 64-byte Ed25519 secret key |
| `ACCESS_TOKEN`       | `access-token`       | the JWT, UTF-8 encoded         |
| `REFRESH_TOKEN`      | `refresh-token`      | the token, UTF-8 encoded       |
| `SETUP_TOKEN`        | `setup-token`        | the token, UTF-8 encoded       |

Tokens are UTF-8 encoded on the way in and decoded on the way out
(`crates/memry-core/src/protocol/auth.rs:355-369`).

The service is local to a device and never on the wire. iOS keeps the entries
in its keychain under service `com.memry.sync`
(`apps/ios/Memry/Seams/Keychain.swift:36`). The Electron desktop app names them
with service `com.memry.sync` (`packages/contracts/src/crypto.ts:70-76`) in its
encrypted file `secure-secrets.json`
(`crates/memry-desktop/src/electron_import/profile.rs:27`); it moves each
keychain item into that file and deletes the keychain copy, so only items left
by older versions stay in its keychain
(`crates/memry-desktop/src/electron_import/secrets/merge.rs:192-199`). The
Tauri desktop app keeps the entries in the keychain under its own service
`com.memrynote.memry`
(`crates/memry-desktop-kernel/src/seams/secure_store/account.rs:12`) and never writes
`com.memry.sync`.

Desktop appends a `-<device>` suffix to the account name in development
(`crates/memry-desktop-kernel/src/seams/secure_store/account.rs:51-63`). **That suffix is a
development affordance and is not part of the protocol**; a conforming client
MUST NOT reproduce it.

## 1.9 Identifier formats

**Normative**:

| Kind                            | Format                       | Validator                                                                          |
| ------------------------------- | ---------------------------- | ---------------------------------------------------------------------------------- |
| note id                         | any `NoteIdSchema` id        | `/^[a-zA-Z0-9_-]+$/`, at most 128 (`apps/sync-server/src/routes/sync.ts:750-753`)  |
| journal id                      | `j` followed by `YYYY-MM-DD` | `/^j\d{4}-\d{2}-\d{2}$/` (`crates/memry-core/src/domain/related_items.rs:221-229`) |
| general id (tasks, projects, …) | 21-character nanoid          | `/^[A-Za-z0-9_-]{21}$/` (`crates/memry-core/src/domain/tasks/model.rs:23-44`)      |

Two note id forms exist in shipped vaults. The Electron desktop mints 12
characters from `0-9a-z`. The core mints 32 lowercase hex characters, 16 random
bytes (`crates/memry-core/src/api/notes_write.rs:86-91`). No reader enforces
either form, and a reader MUST accept both (chapter 07 §7.1.0). The server's
`NoteIdSchema` is the only constraint on the wire, and both a note id and a
journal id satisfy it.

**Journal ids are the only deterministically generated ids in the product**
(`crates/memry-core/src/domain/journal_rules/day_identity.rs:19-21`). That is why
a legacy CRDT store can hold one journal document per day merged across vaults
(`crates/memry-desktop/src/electron_import/ystore_import.rs:83-86`, `:425-432`),
and it is why
chapter 07 forbids deriving a journal's document id from its date when a record
carries one.

### 1.9.1 One journal item per day (#2939)

In this section "desktop" is the Electron desktop app; the Tauri desktop app
runs the core.

**Normative.** A day `D` has exactly one journal item, `j<D>`. Any other
journal id whose payload carries date `D` is **foreign**. A client MUST NOT
project an inbound foreign record as a row
(`crates/memry-core/src/domain/journal_rules/day_identity.rs:24`). It merges the
foreign item's body into `j<D>`, pushes `j<D>`, and tombstones the foreign id
once its body is merged, by the drain below. A foreign id the drain did not
merge stays live.

Desktop builds before this rule gave a day file added outside the app a note
id (the watcher and the indexer minted one) and pushed it as a `journal`
create. Applying such an item where `j<D>` already held the day failed on the
day's unique path or date on every pull: desktop deferred it forever, and the
core recorded it corrupt. Installs that ran those builds can still hold a
foreign id as a local row, on desktop and in the core alike, and old builds
keep minting foreign ids until they update.

**Minting.** A markdown file new to the vault whose path is a journal day gets
`j<D>`, never a note id
(`crates/memry-core/src/domain/notes/journal_day.rs:100`).

**Apply.** The decision is a pure function of the incoming id, its date, and
the id of the local row holding that day, if any
(`crates/memry-core/src/domain/journal_rules/day_identity.rs:24`). The
`dayIdentity` section of the `journal` vector class pins it.

| Incoming    | Local holder   | Action                                                                           |
| ----------- | -------------- | -------------------------------------------------------------------------------- |
| `j<D>`      | none or `j<D>` | ordinary apply                                                                   |
| `j<D>`      | foreign `H`    | owe merge of `H`; remove `H`'s row, keep its body; apply `j<D>`                  |
| foreign `X` | anything       | owe merge of `X` (and of a foreign holder); remove nothing; skipped, not corrupt |

A foreign holder leaves its row only when `j<D>` takes the path in the same
step, so a restart never finds a day file without a row (#2985). An owed merge
records the foreign id, `D`, and the foreign item's clock, widened by every
later sighting, which the tombstone must exceed, and the foreign record's
`content` (desktop: `recordMarkdown`; core: `record_markdown`). The core
also keeps two tag lists for step 6: the newest foreign record's `tags`,
which a later record replaces (a record with no `tags` key keeps them), and
a foreign local holder's tags, read before `j<D>` writes over the holder and
replaced by each later sighting of the holder's stored record (`record_tags`, `holder_tags`;
`crates/memry-core/src/sync/journal_day_merge/owed.rs:128`,
`:361`), with the holder tags the deleting device may never have seen
(`unpushed_holder_tags`, `:212`). Desktop keeps the same lists (`recordTags`,
`tags`, `unpushedTags`) and the clock of the holder row its tags were read
from, merged across sightings (`holderClock`). A holder row
edited since its sync, with `modifiedAt` past `syncedAt` or no `syncedAt`,
gives no clock. An owed merge
an older build recorded has no tag lists and adds no tags, or has holder tags
and no unpushed list, and then counts every holder tag as unpushed. A desktop
one with holder tags and no `holderClock` counts every holder tag as unpushed
at every weighing. Desktop also
keeps the day file's text when `j<D>` writes over a foreign holder's file. A foreign record
whose id this device already tombstoned at or after the incoming clock owes
nothing again (`crates/memry-core/src/sync/journal_day_merge/owed.rs:98`).
Desktop keeps owed merges in `sync_state` and declines the ref so the manifest
check does not count the unprojected id as server-only. The core keeps them in
`meta` under `journal.day_merge:<id>`
(`crates/memry-core/src/sync/journal_day_merge/mod.rs:51`).

**Tombstones.** A tombstone for an owed `F` means another device merged it: the
merge is marked deleted
(`crates/memry-core/src/sync/journal_day_merge/owed.rs:481`). A tombstone
for a foreign id that is a live local row keeps that row, its body and its file
for the drain instead of purging them, and owes a deleted merge, so edits this
device never pushed reach `j<D>` (#2984;
`crates/memry-core/src/sync/journal_day_merge/owed.rs:442`, called from
`crates/memry-core/src/sync/apply/tombstone.rs:100-102`). A foreign holder that `j<D>`
already displaced is held the same way. That is the order of the deleting
device's push, `j<D>` and then the tombstone, so it is the common case. The
core keeps its stored record and its body when its owed merge's date is the
stored record's (`owed.rs:462`). Desktop has no row left for the tombstone
to purge. Both hold on every delivery, because the feed can bring the
tombstone again after a refused push (#5659). Each delivery weighs the
holder's tags against the tombstone again (step 6).

**User delete.** A user delete of a day a foreign `F` holds deletes the day.
In the delete's transaction `F`'s entry is projected deleted and its owed
merge is forgotten with its body, body debt and queued edits, and `F`'s
delete is queued. The drain never builds `j<D>` from `F`, so no device gets
the deleted day back (core: `crates/memry-core/src/domain/journal.rs:370`,
`crates/memry-core/src/sync/journal_day_merge/mod.rs:376`). Desktop forgets
the owed merge just before it queues the delete. A drain that was
already running reads the owed merge again before it opens `j<D>` and stops
when the merge is gone (core:
`crates/memry-core/src/sync/journal_day_merge/owed.rs:395`,
`crates/memry-core/src/sync/journal_day_merge/mod.rs:245`).

**Drain.** After a pull run's body pass, each owed merge `F -> D` runs
(core: `crates/memry-core/src/api/sync/pass.rs:193`,
`crates/memry-core/src/sync/journal_day_merge/mod.rs:128`). The core drains
only in its steady-state pass; a first sync records owed merges and the next
pass settles them. The decision is a pure function of five facts
(`crates/memry-core/src/domain/journal_rules/day_identity.rs:86`), pinned by the
`dayMerge` section of the `journal` vector class:

1. If `F` is not deleted, pull its server body. Not fully merged: `F` stays
   owed. A deleted `F` is not pulled; the device that deleted it merged the
   server body.
2. If `F` has no body here (no Yjs state, and no non-blank text to build one
   from, see below), `F` is forgotten without creating `j<D>`: its local
   projection and doc go, and it is not tombstoned
   (`crates/memry-core/src/sync/journal_day_merge/mod.rs:177`, `:362`). A local
   row left holding the day would take the user's typing into a dead id. A
   device that holds `F`'s text may never have pushed it, as when an old
   build's update record carries `content: null`; a tombstone would make that
   device delete its day file. An `F`, deleted or live, with a tag that
   step 6 would add and `j<D>` lacks by the tag fold counts as having a
   body. `j<D>` lacks every tag when it holds no row here yet. The tag may
   exist nowhere else, as one added offline to a blank holder, so it merges
   into `j<D>` with nothing to fold instead of being forgotten (#5659,
   #5699; `crates/memry-core/src/sync/journal_day_merge/mod.rs:412`). A live `F`
   merged this way is tombstoned in step 7, as any merged `F` is.
   Desktop checks `F` again just before removing its row, with no await in
   between: if an editor window has `F` open, or the day file `F` holds or
   `F`'s open doc gained text since the decision, `F` stays owed and the next
   drain merges it (#3008, #3019). An open editor
   counts because main may not have applied the edits it sent yet. The core
   has no open editor: it reads `F` again in the transaction that forgets it,
   and `F` stays owed when it gained text or a tag the day lacks
   (`crates/memry-core/src/sync/journal_day_merge/mod.rs:177`).
3. If `j<D>` has no live row and a recorded tombstone here, the day is not
   re-created (#2986). `F` is dropped: only the owed merge goes. `F` is not
   tombstoned, and its row and local doc stay
   (`crates/memry-core/src/sync/journal_day_merge/mod.rs:197`).
4. Otherwise make `j<D>` hold the day. A foreign local row gives the day up
   (desktop keeps its file text first), and `j<D>` is created empty through
   the normal create path. Desktop removes a row from the index database
   before the data database, so a kill in between leaves the data row, which
   the next drain removes again. An index row with no data row, left by an
   older build, still counts as the holder, so a restart converges. Desktop
   never writes over a day file no row holds (core:
   `crates/memry-core/src/sync/journal_day_merge/mod.rs:236`).
5. Point task links at `F` to `j<D>`
   (`crates/memry-core/src/sync/journal_day_merge/mod.rs:294`).
6. If `F`'s doc holds no Yjs state, build it from text first (below). Apply
   `F`'s whole Yjs state to `j<D>`'s doc as a local edit, so it is
   stored, written back and pushed as a CRDT update for `j<D>`. `j<D>` is
   opened unseeded (`crates/memry-core/src/sync/journal_day_merge/mod.rs:314`).
   Then add `F`'s tags to `j<D>`'s tags as a set union, keeping the tags
   `j<D>` has and their order, and push the change when the union adds a
   tag. Tags compare by the tag fold (chapter 13 §13.7.7), which keeps
   whitespace, so a tag `j<D>` holds in another case adds nothing and the
   first spelling stays, while `"Work"` and `" Work "` are two tags
   (`crates/memry-core/src/domain/tags.rs:102`). `j<D>`'s own tags (desktop:
   the day file's) are authoritative for the day, so `F`'s doc `tags` array,
   which the fold brings along, never reaches them (#5476, #5483). The tags
   added are the holder tags and the record tags. When `F` is deleted, the
   device that deleted it added every tag that reached the server already,
   so adding one again would bring back a tag removed since: only holder
   tags this device may never have pushed are added. Both clients weigh
   the holder's tags against the tombstone's clock, because an acked push
   is not proof that the deleting device saw it: a tombstone clocked before
   the push replaces it on the server
   (`crates/memry-core/src/sync/journal_day_merge/owed.rs:212`). Both count
   none when no upsert of `F` is queued and the tombstone's clock covers
   `F`'s row clock. Desktop also needs the row unedited since its sync, its
   `syncedAt`, which a pull stamps and an acked push stamps with the
   `modifiedAt` its payload was read at, so an edit made between the read
   and the ack still reads as edited: an
   edit made outside the app is neither ticked nor queued until the next
   start's dirty sweep queues it. The sweep pushes it under a fresh clock
   when the row's `syncedAt` is older than its `modifiedAt` and that
   `modifiedAt` is not older than the time the vault first opened under this
   rule (`journalClockEra` in `sync_state`). Every other dirty journal it
   replays at its stored clock: a build before this rule stamped pulls and
   never acks, so its `syncedAt` cannot tell an edit the server lacks from
   one it holds. Otherwise
   desktop counts every holder tag, its day file's: it keeps no snapshot of
   the tags last synced. The core counts the tags absent from the snapshot
   of `F`'s row taken before its first unpushed edit, kept in `meta` under
   `journal.synced_tags:<id>` as `{tags, clock}`
   (`crates/memry-core/src/sync/journal_day_merge/owed.rs:275`, called from
   `crates/memry-core/src/storage/repositories/sync_items.rs:281`), when
   the tombstone's clock covers the snapshot's clock and no tick the row
   took after it. In every other case, a tombstone with no clock included,
   both count every holder tag. An ack of `F`'s upsert drops the core's
   snapshot (`crates/memry-core/src/sync/journal_day_merge/owed.rs:335`,
   called from `crates/memry-core/src/sync/outbox.rs:483`),
   and the clock check rules out a snapshot that an older build pushed past.
   A pulled tombstone reads the tags before it drops `F`'s queued upsert
   (core: `crates/memry-core/src/sync/apply/tombstone.rs:99-106`). Before any tombstone, every
   holder tag counts (`crates/memry-core/src/sync/journal_day_merge/owed.rs:361`).
   A held `F` stays editable until `j<D>` removes it, so the drain reads `F`'s
   tags when it runs, never as the merge was owed (#5694). The core owes a
   holder `F` again from its stored record before it plans the step, and
   `settle` takes the owed merge read back in the transaction that removes
   `F`. No local edit changes whether a day is shown (#5763): in the core,
   an edit of a journal row that is not its delete or its re-create projects
   its entry's current `deleted_at`, never its stored row's
   (`crates/memry-core/src/storage/repositories/sync_items.rs:348`). A held
   `F`'s row carries the tombstone while its entry stays live, so through
   every edit `F` keeps the day, its unpushed body and its row's tombstone, and
   no edit reopens the day through a revive, which would purge that body and
   queue an upsert over the tombstone. This holds after step 3 drops `F`'s
   owed merge as well. A push retires a queued upsert of a deleted row
   (`crates/memry-core/src/sync/push/settle.rs:20`), and the merge drops
   `F`'s queued upserts with its row
   (`crates/memry-core/src/sync/journal_day_merge/mod.rs:364`). The drain still
   treats a soft-deleted `F` entry, which an older build may have left, as the
   holder (`crates/memry-core/src/sync/journal_day_merge/owed.rs:391`,
   `crates/memry-core/src/sync/journal_day_merge/mod.rs:236`). A sighting
   keeps only the unpushed tags the holder still holds. A sighting with no
   readable day file keeps the unpushed tags it has: their tags are unknown,
   not none. On desktop a tombstone whose holder has no readable day file
   weighs no tags either: the merge keeps the tags an earlier sighting read,
   and with no earlier weighing every one of them counts as unpushed, as in
   an older build's merge. Desktop reads the owed merge back after
   `ensureDay` owes the holder again from its day file.
   In the core, a weighing replaces the unpushed list an earlier sighting
   kept, so that list never keeps a tag from before the weighing
   (`crates/memry-core/src/sync/journal_day_merge/owed.rs:171`).
   When `j<D>` displaces the holder ahead of the tombstone, every tag counts
   until the tombstone arrives. A union would then keep a tag the deleting
   device saw and removed since, and bring it back (#5659). Desktop keeps no
   list before the first weighing and adds each later weighing to it. What a weighing
   reads is gone after the first, because the tombstone drops `F`'s queued
   edit and `j<D>` removes its row, so a later weighing would count none of
   a tag only this device holds. A holder that
   `j<D>` displaces after a tombstone is weighed against that tombstone
   again, and so is a displaced holder at every later delivery of the
   tombstone. A later record replaces the
   record tags kept, for the same reason
   (`crates/memry-core/src/sync/journal_day_merge/owed.rs:162`). `j<D>`'s
   current tags are read at the moment they are written, in the same
   transaction or write-back turn, never earlier. Desktop owed merges written
   before the record tags were kept apart hold one list, which is added as
   holder tags.
   Then `F`'s pictures go to `j<D>`. A day's pictures are fetchable wherever
   the day is. A journal payload carries no `attachmentReferences`
   (chapter 13 §13.7.2), so a day names its pictures in a `note` record under
   its own id, and `F` named its own in a `note` record under `F`. The merge
   adds `F`'s references to `j<D>`'s as a set union and pushes `j<D>`'s
   `note` record when the union adds one, as an upload to the day does; a
   device with no `note` record for `j<D>` creates one with the day's date as
   `title`, `folderPath` `journal` and no `content`. The server keeps each
   attachment by its own id (chapter 14 §14.7), so a device that never held
   `F` fetches the bytes `F` uploaded once `j<D>` names them, and nothing is
   uploaded again (#5746, #5777;
   `crates/memry-core/src/sync/journal_day_merge/pictures.rs:41`, called from
   `crates/memry-core/src/sync/journal_day_merge/mod.rs:334`). The core
   writes the union in the transaction that tombstones `F`, so a crash
   leaves neither, and a union that adds nothing pushes nothing. In the same
   transaction the core moves every upload still queued under `F` to `j<D>`
   (#5510). An upload references whichever note owns its queue row when it
   lands, read in the transaction that writes the reference
   (`crates/memry-core/src/api/sync/note_uploads.rs:378`), so an attach made
   offline, or one whose bytes are going up while the merge settles, names
   `j<D>`: the pass uploads after the merge
   (`crates/memry-core/src/api/sync/pass.rs:193`, `:199`). When `j<D>` has
   no `note` record, or a deleted one, the union creates it through the one
   owner that creates a day's record, as a day's first picture does (chapter
   14 §14.7.4): over the tombstone, one tick past every delete clock it knows
   (chapter 05 §5.8), with the carried references and the removals the
   tombstone carries
   (`crates/memry-core/src/sync/day_picture_refs.rs:78`). A carry of queued
   uploads alone creates no record; the first upload to land creates it. A
   merge that another device already settled (`deleted`) still carries: that
   device may run a build without this step, and then no other device names
   `F`'s pictures under `j<D>`. Desktop pushes on every carry, so a crash
   between its row write and its push still names them on the retry. Desktop
   also pairs a lone reference with a lone unrecorded file in `F`'s attachment
   folder when the folded text embeds that file; the core stores every file
   under its attachment id and has nothing to pair.
7. Only here, after the merge, and when `F` is live and its clock is
   non-empty, queue its tombstone with clock
   `increment(F.clock, self)` and payload `{"clock": ...}`, and record that
   clock. An empty clock means the server never saw `F`, so no tombstone is
   owed. The tombstone and dropping the owed merge commit together, then
   `F`'s local doc is purged
   (`crates/memry-core/src/sync/journal_day_merge/mod.rs:338`, `:345`).
   The plan owes a tombstone for the merge action only, so steps 2 and 3
   never delete `F` on any device.

Every step converges when repeated after a crash. Two devices merging the same
`F` at once integrate the same Yjs items, identified by `(clientID, clock)`, so
`j<D>` holds `F`'s text once after they exchange updates. Both
tombstones are deletes, and §5.7 either accepts or refuses the second; `F`
stays deleted either way. Both devices relink a task to the same list, so the
field merge converges.

**History from text.** An `F` with no Yjs state has its body built from
text: on desktop the day file's body when `F` was the local holder, else the
record's `content`
(`crates/memry-core/src/sync/journal_day_merge/mod.rs:428`). The text is
parsed into a fresh doc under a client id fixed per foreign id and device
(`crates/memry-core/src/sync/journal_day_merge/mod.rs:439`), so a rebuild after
a crash on the same device mints the same Yjs items and folds nothing twice.
Desktop stores the built doc before folding it, so a retry reuses those
items even if the text changed in between; the core builds and folds in one
transaction.

A deleted `F` skips only the server's record text: the device that deleted
it already merged that. What this device holds still folds, because it may
never have been pushed (#2984): its local Yjs state, and on desktop the day
file text of a local holder `F`. The core keeps no day file; a holder's text
there lives only in its Yjs state
(`crates/memry-core/src/sync/journal_day_merge/mod.rs:428`).

**Known limits.**

- Two devices that build the same text-only `F` before either sees the
  other's merge mint different Yjs items, so `j<D>` shows the text twice. The
  copy is visible and the user can delete it. Ids are per device on purpose: a
  client id shared across devices would let two builds that differ (another
  converter version, other block ids) claim the same item ids for different
  content.
- A build without this rule that still holds `F` keeps editing it until it
  pulls `F`'s tombstone, or indefinitely when its record clock is ahead of the
  tombstone. Its body edits after the merge go to `F` on the server, which
  accepts CRDT updates for a deleted record, and no client folds them into
  `j<D>`. What it pushed before the merge is in `j<D>`. What it typed but
  never pushed, or holds only as day file text, is not, and that build
  deletes its day file when it applies the tombstone. That build also fails
  to apply `j<D>` for a day it holds as `F`, as it did before this rule.
- A device that holds a deleted `F` as a local row folds its own text into
  `j<D>`. When that text is the same text the deleting device merged (a
  holder's day file on an install from before this rule, built under a
  different client id), `j<D>` shows it twice. The copy is visible and the
  user can delete it.
- A live `F` that a device forgets or drops stays live on the server. New
  builds never project it; old builds keep showing it as before this rule.
- Text an old build writes into `F` after `j<D>` was deleted (step 3, drop)
  stays in `F` on the server and on that build, but every device with this
  rule hides it: none projects `F`, and none re-creates `j<D>`. It is not
  deleted. Showing it needs the day revival #2986 tracks.
- A picture removed from `j<D>` after the first merge comes back to
  `j<D>`'s reference list when a device that still holds `F`'s `note` record
  settles the merge late. The body does not embed it again; a device fetches
  bytes nothing shows. Skipping the carry on a late settle would leave `F`'s
  pictures unnamed whenever the device that merged first runs a build
  without the carry.
- When the core holds `j<D>`'s `note` record without its payload (not pulled
  yet, or unreadable by this build), the merge writes nothing to it: a write
  would replace references it cannot see. `F`'s references stay on `F`'s
  `note` record, unnamed under `j<D>`, and the uploads moved to `j<D>` wait
  until the record's payload is readable here
  (`crates/memry-core/src/sync/journal_day_merge/pictures.rs:56-64`).
- A task that links `F` and reaches this device after the merge settled keeps
  the dead link.
- Desktop keeps no snapshot of a holder's last synced tags. When its holder
  `F` has an unpushed tag edit, or a row edited after the state its last
  acked push carried or its last pull, desktop adds back every holder tag
  of a deleted `F`, and the core adds only those absent from its snapshot.
  So a tag the deleting device saw and removed from `j<D>` comes back
  through a desktop device that also edited `F` offline or outside the
  app, and not through the core. An ack only marks clean what the server
  holds once `F` carries a `syncedAt`: the dirty sweep re-pushes an edit
  made outside the app under a fresh clock, which a tombstone of `F`
  refuses as delete-wins and never acks as a replay, so neither client
  drops a tag the deleting device never saw.
- A desktop build before this rule acked journal pushes without stamping
  `syncedAt`. A journal it acked carries no `syncedAt` when this device
  minted it, and its last pull's when it pulled the journal before editing
  it. Either may read as dirty to the sweep with nothing the server lacks.
  Re-clocking it would push a new write concurrent with any unpushed peer
  edit, and the peer's merge would overwrite that edit's tags. The sweep
  therefore re-clocks only a row whose `modifiedAt` is from this rule's era,
  which starts when the vault first opens under it, before its watcher
  runs. Sign-out keeps the era, so a later sign-in does not move its start.
  It replays every other dirty journal at its stored clock, and the
  replay's ack stamps the `modifiedAt` the payload read. What stays exposed
  is an edit an older build saw made outside the app and never pushed: it is
  acked as a replay and stamped clean without reaching the server, as every
  start of those builds did, and a tombstone of the journal can drop that
  edit's tags. A `modifiedAt` an older build wrote ahead of the era, under a
  device clock running fast, reads as this era's and is re-clocked. An era
  dated while the device clock ran fast reads every edit made before real
  time passes it as an older build's, so each such edit replays and stays
  exposed as above until then.
