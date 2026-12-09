# 03 — Device linking

**Status**: normative. Every normative sentence carries a `path:line` citation
(chapter 00 §0.1).

Linking is how a device that has never seen the recovery phrase obtains the
account's master key. It is the path FR-020 and FR-021 depend on.

## 3.1 The five routes

**Normative** (`apps/sync-server/src/routes/linking.ts`, mounted at
`/auth/linking`, `apps/sync-server/src/index.ts:217`):

| Method | Path                               | Auth         | Caller                      | Line   |
| ------ | ---------------------------------- | ------------ | --------------------------- | ------ |
| POST   | `/auth/linking/initiate`           | access token | the already-unlocked device | `:82`  |
| POST   | `/auth/linking/scan`               | optional     | the new device              | `:135` |
| GET    | `/auth/linking/session/:sessionId` | access token | the already-unlocked device | `:172` |
| POST   | `/auth/linking/approve`            | access token | the already-unlocked device | `:190` |
| POST   | `/auth/linking/complete`           | **none**     | the new device              | `:276` |

`scan` and `complete` are deliberately unauthenticated because the new device may
have no session yet; the `linkingSecret` carried in the QR code is what authorises
them.

**`scan` accepts an optional access token or setup token** (#6319,
`apps/sync-server/src/middleware/auth.ts:75-80`). A new device that has already
signed in SHOULD send a token that names its account: a registered phone its
session's access token, and a desktop, which scans in `SetupPending` and
registers only after the link, the setup token of its sign-in. The server picks
the verifier from the token's unverified `type` claim and then verifies the
token in full, exactly as on an authenticated or a setup route
(`apps/sync-server/src/middleware/setup-auth.ts:34-57`), so a bad one is a
`401`. Once the `linkingSecret` and both scan-channel tags verify, it refuses a
token whose account is not the session's with `403 LINKING_ACCOUNT_MISMATCH` and
leaves the session `pending`
(`apps/sync-server/src/services/linking.ts:210-219`). Checking after the secret
means the refusal tells nothing about a session to a caller without its QR. A
scan with no `Authorization` header is not checked, which is how clients built
before #6319 still link, and a server built before #6319 ignores the header.

`sessionId` is validated as a **UUID** on the server
(`apps/sync-server/src/routes/linking.ts:51`, `:62`, `:77`) while the contract
only requires `min(1)` (`packages/contracts/src/linking-api.ts:20`, `:44`). **A
conforming client MUST treat it as a UUID.**

**`initiate` needs an active paid sync plan.** Without one it answers
`402 SYNC_PAYMENT_REQUIRED` and creates no session
(`apps/sync-server/src/routes/linking.ts:108`,
`apps/sync-server/src/services/entitlements.ts:171-176`): a linked device sees the
account's vaults only through sync, so on a free account it would open an empty
vault of its own. Clients built before this rule meet the `402` on `initiate`
and show it as a refused request; no session exists, so nothing reaches the new
device. The other four routes carry no plan check, because without a session
they have nothing to act on.

Rate limits are keyed by **`sessionId`, not by IP**
(`apps/sync-server/src/routes/linking.ts:30-45`), so a network change does not
affect the budget.

**`GET /session/:sessionId` answers** `{ sessionId, status, newDevicePublicKey,
newDeviceConfirm, newDeviceName, newDevicePlatform, expiresAt }`
(`apps/sync-server/src/routes/linking.ts:200-208`). `newDeviceName` and
`newDevicePlatform` echo the `deviceName` and `devicePlatform` the scanner
posted on `scan` (`apps/sync-server/src/services/linking.ts:223-235`), the same
values the `linking_request` frame carries (chapter 09 §9.5.1). They are `null`
before the scan, and for a session scanned by a Worker deployed before
migration `0028_linking_new_device_label.sql`; a client shows that device as
unknown. Both were added additively, so an older client ignores them.

This route is how the approving device learns of the scan without its socket.
Desktop polls it every 3 s while its QR is live, until the session leaves
`pending`, and announces a `scanned` session exactly as it would a
`linking_request` frame (`apps/desktop/src/main/sync/linking-scan-watch.ts:11`,
`:26-68`; started at `apps/desktop/src/main/sync/linking-service.ts:206`). A
device whose sync engine is not running, such as one whose open vault is held
by its account binding, has no socket, and before this poll its QR stayed on
screen after the new device had scanned it.

## 3.2 The state machine

**Normative.** `LINKING_SESSION_STATUSES` is
`pending → scanned → approved → completed`, with `expired`
and `cancelled` (`packages/contracts/src/linking-api.ts:5-16`).
`LINKING_INVALID_TRANSITION` (409) is the answer to anything else
(`apps/sync-server/src/lib/errors.ts:24`).

**`expired` is computed, never persisted**: the predicate is
`expires_at < now` evaluated per request
(`apps/sync-server/src/services/linking.ts:100-107`).

**`cancelled` is a sixth status and it is persisted.** `initiate` cancels the
caller's prior `pending` and `scanned` sessions with `status = 'cancelled'`
(`apps/sync-server/src/services/linking.ts:142-143`), so
`GET /session/:id` can return it. It is carried by both
`LINKING_SESSION_STATUSES` (`packages/contracts/src/linking-api.ts:5-16`) and the
Durable Object's `SessionStatus`
(`apps/sync-server/src/durable-objects/linking-session.ts:3`). A conforming
client MUST accept `cancelled` and treat it as terminal. Was **#2182**; the fix
was additive and needed no migration.

## 3.3 `linkingSecret` — Q03.1

**Normative.** The server generates **32 CSPRNG bytes** and base64-encodes them
with the **standard** alphabet and padding, so the wire form is a 44-character
string carrying 256 bits of entropy
(`apps/sync-server/src/services/linking.ts:7`, `:134-137`). It is minted only by
`POST /auth/linking/initiate` (`apps/sync-server/src/routes/linking.ts:92-114`)
and embedded verbatim in the QR JSON
(`apps/desktop/src/main/sync/linking-service.ts:196-201`).

The server stores `linking_secret_hash = hex(SHA-256(utf8(base64 string)))`
(`apps/sync-server/src/services/linking.ts:49-52`, `:137`) and verifies by
re-hashing and constant-time comparing
(`apps/sync-server/src/services/linking.ts:171-172`).

**As an HMAC key, both sides use the decoded 32 raw bytes, not the string**
(`apps/sync-server/src/services/linking.ts:66-73`,
`apps/desktop/src/main/sync/linking-service.ts:127-134`).

**Core obligation.** Treat the value as opaque, echo it back byte-exact in
`POST /auth/linking/scan`, decode it with standard-alphabet base64 to obtain the
scan-channel HMAC key, and **reject a decoded length other than 32**. The server
schema is only `z.string().min(1)`
(`apps/sync-server/src/routes/linking.ts:54`), so the length check is the
client's.

**Disposition of Q03.1: answered** (this section).

## 3.4 Session TTL — Q03.3

**Normative.** **300 seconds**, server-chosen, absolute from `initiate`,
expressed as epoch **seconds**
(`apps/sync-server/src/services/linking.ts:6`, `:131-132`). Returned by
`initiate` (`apps/sync-server/src/routes/linking.ts:114`), stored in
`expires_at` (`apps/sync-server/src/services/linking.ts:149-160`), and mirrored
into the `LinkingSession` Durable Object whose alarm at `expiresAt * 1000`
deletes its storage
(`apps/sync-server/src/durable-objects/linking-session.ts:50`, `:85-87`).

**Neither `scan` nor `approve` extends it.** It covers the whole flow through
`complete`, and on desktop through the deferred vault picker
(`apps/desktop/src/main/sync/linking-service.ts:439`, `:561`).

Expiry is enforced by `assertNotExpired` on `scan`, `approve` and `complete`
(`apps/sync-server/src/services/linking.ts:103-107`, `:169`, `:252`, `:337`) with
the predicate `expires_at < now`, so **a request at exactly `expires_at` is still
accepted**. `GET /session/:sessionId` does **not** check expiry
(`apps/sync-server/src/routes/linking.ts:172-188`).

**Core obligation.** Use the server's `expiresAt`; do not hardcode 300. Desktop
polls `complete` every 3 s
(`apps/desktop/src/renderer/src/components/sync/linking-pending.tsx:7`) against a
30-requests-per-60-seconds per-session budget
(`apps/sync-server/src/routes/linking.ts:39-45`); a conforming client MUST stay
at or below that.

**Disposition of Q03.3: answered** (this section).

## 3.5 Key agreement

**Normative.** Raw X25519. `crypto_box_keypair()` for the ephemeral pair
(`apps/desktop/src/main/crypto/keys.ts:143-147`),
`crypto_scalarmult(mySecret, theirPublic)` for the shared secret, with explicit
32-byte length checks on both inputs
(`apps/desktop/src/main/crypto/keys.ts:155-162`).

**The raw scalarmult output is fed directly to the KDF.** There is no
`crypto_kx`, and the shared secret is not hashed first
(`apps/desktop/src/main/crypto/keys.ts:165-171`).

Three subkeys, 32 bytes each, from `crypto_kdf_derive_from_key` over the shared
secret (chapter 01 §1.2): encryption `memrylnk` id 5, MAC `memrymac` id 6, SAS
`memrysas` id 7 (`apps/desktop/src/main/crypto/keys.ts:165-171`).

## 3.6 The short verification code (SAS)

**Normative** (`apps/desktop/src/main/crypto/keys.ts:173-183`):

```
sasKey = crypto_kdf_derive_from_key(32, 7, "memrysas", sharedSecret)
h      = crypto_generichash(4, sasKey, key = null)        // BLAKE2b, 4 bytes
u32    = (h[0]<<24) | (h[1]<<16) | (h[2]<<8) | h[3]       // big-endian, unsigned
code   = u32 % 1_000_000, zero-padded to 6 decimal digits
```

It is **six decimal digits, not words**. Both sides compute it independently from
the raw scalarmult output
(`apps/desktop/src/main/sync/linking-service.ts:279`, `:781`).

**The modular bias MUST be reproduced, not corrected.** `2^32 = 4_294_967_296`,
so `2^32 mod 10^6 = 967_296`: each code below `967296` is reachable from 4295
`u32` values and each code at or above it from 4294, a difference of about one
part in 4295. The code carries about 19.93 bits. A Rust implementation that substitutes rejection
sampling produces a **different code** and breaks linking against desktop.

## 3.7 Two MAC families — Q03.5

**Normative.** The split is real and follows one rule: **anything the server
verifies uses WebCrypto HMAC-SHA-256; anything only devices verify uses
libsodium `crypto_auth`, which is HMAC-SHA512-256.** Both produce 32-byte tags
compared in constant time (server
`apps/sync-server/src/services/otp.ts:42-48`, devices
`apps/desktop/src/main/crypto/index.ts:68-73`).

| Channel | Messages                                                                                                          | Key                                            | Algorithm                                                                                  | Verified by                                                                   |
| ------- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| scan    | `scanProof` (`LINKING_PROOF` ordering), `scanConfirm` (`SCAN_CONFIRM` ordering)                                   | the **decoded 32-byte `linkingSecret`**        | WebCrypto HMAC-SHA-256 (`apps/desktop/src/main/sync/linking-service.ts:121-159`)           | the **server** (`apps/sync-server/src/services/linking.ts:60-98`, `:181-204`) |
| confirm | `newDeviceConfirm` (`LINKING_PROOF`), `keyConfirm` (`KEY_CONFIRM`), `providerAuthConfirm`, `vaultTransferConfirm` | `macKey = KDF(sharedSecret, "memrymac", id 6)` | libsodium `crypto_auth` = HMAC-SHA512-256 (`apps/desktop/src/main/crypto/keys.ts:189-229`) | **the peer device only**                                                      |

**`LINKING_PROOF` is used by both families**, over the same CBOR bytes, with
different keys and different algorithms, and both tags are posted in the same
`scan` body (`apps/desktop/src/main/sync/linking-service.ts:254`, `:256-261`).
This is the single most missable fact in the chapter.

CBOR orderings (`packages/contracts/src/cbor-ordering.ts:15-19`):

| Name                     | Fields                                               |
| ------------------------ | ---------------------------------------------------- |
| `LINKING_PROOF`          | `sessionId`, `devicePublicKey`                       |
| `SCAN_CONFIRM`           | `sessionId`, `initiatorPublicKey`, `devicePublicKey` |
| `KEY_CONFIRM`            | `sessionId`, `encryptedMasterKey`                    |
| `PROVIDER_AUTH_CONFIRM`  | `sessionId`, `encryptedProviderAuth`                 |
| `VAULT_TRANSFER_CONFIRM` | `sessionId`, `encryptedVaultTransfer`                |

**In every case the MAC'd value is the base64 _string_ of the ciphertext, not the
raw bytes** (`apps/desktop/src/main/crypto/keys.ts:198-205`). These lists are
allowlists, not byte orders; the encoder decides the order (chapter 04 §4.7).

**Why the split, inferred and not documented anywhere.** `git log -S
computeScanProof` lands in a single squash commit and no design document
mentions it. The evident cause is environmental: the sync server is a Cloudflare
Worker with no libsodium dependency, and `crypto.subtle` offers HMAC-SHA-256 but
not HMAC-SHA512-256. **This paragraph is inference, not a cited fact**; the
citations above establish only that the split exists.

**Core obligation.** Two MAC primitives are required and MUST NOT be unified.
For the confirm channel, `crypto_auth` is HMAC with **SHA-512 truncated to 32
bytes**, which is **not** SHA-512/256 — that uses a different IV. A Rust
implementation that reaches for a SHA-512/256 crate produces wrong tags.

**Disposition of Q03.5: answered** (this section).

## 3.8 The QR payload

**Normative.** `JSON.stringify({ sessionId, ephemeralPublicKey, linkingSecret,
expiresAt })` (`apps/desktop/src/main/sync/linking-service.ts:196-201`).
`expiresAt` is epoch **seconds**, and the scanner refuses an expired session
**before doing any crypto**
(`apps/desktop/src/main/sync/linking-service.ts:112`, `:236`).

## 3.9 Ordering is mandatory on both sides

**Normative.**

- The approving device verifies `newDeviceConfirm` **before it touches the master
  key** (`apps/desktop/src/main/sync/linking-service.ts:668-673`).
- The new device verifies `keyConfirm` **before it decrypts the master key**
  (`apps/desktop/src/main/sync/linking-service.ts:348-355`).

Comparisons are constant time
(`apps/desktop/src/main/crypto/index.ts:68-73`). A failure MUST wipe the shared
secret and both subkeys and clear the pending session.

The master key is transported as XChaCha20-Poly1305 under the linking encryption
key with **no associated data**
(`apps/desktop/src/main/crypto/encryption.ts:113-118`), as `encryptedMasterKey`
plus `encryptedKeyNonce`, both standard base64.

`POST /auth/linking/complete` is polled with
`{ maxRetries: 3, baseDelayMs: 2000, retryOn429: false }`, because the poll
cadence is itself the retry
(`apps/desktop/src/main/sync/linking-service.ts:333`).

**That policy belongs to a client whose poll loop is internal, and it is wrong
for one whose poll timer is external.** Added to close spec-defect 126: the
sentence above describes the desktop, where the retry ladder and the poll
cadence are the same mechanism. A client that polls from an outside timer —
which is what a shell with a UI does, and what the iOS core does — MUST use **no
retry ladder on `complete`**, and issue **exactly one request per poll**. Two
reasons, both load-bearing:

1. **A per-session budget cannot be honoured by a client that cannot count its
   own requests.** §3.4 caps a session at 30 requests per 60 seconds. An inner
   ladder turns one call into up to four, invisibly, so the caller's accounting
   is wrong by a factor it cannot observe, and the budget is enforced by the
   server against a number the client never knew it sent.
2. **The wait becomes unabandonable.** Where an in-flight call cannot be
   cancelled — on iOS it cannot; the generated bindings contain no
   `rust_future_cancel` — a ladder suspends the caller for up to 14 seconds
   inside a single uncancellable call, during which the user cannot abandon a
   link they have changed their mind about.

The retry _is_ the next poll. A client with an external timer that wants to
retry simply polls again, which is both accountable against §3.4 and abandonable
by not polling.

`POST /auth/linking/scan` is not affected: it is a single request, not a poll,
and keeps the default ladder.

After completion the new device fetches `GET /auth/recovery-info` and registers
with `skipSetup`, so it never re-posts `kdfSalt` or `keyVerifier`
(`apps/desktop/src/main/sync/linking-service.ts:492-512`; chapter 02 §2.8).

## 3.10 The two optional encrypted blocks — Q03.4

**Normative.** Both blocks travel through the server as opaque base64. The
server stores them only when all four of that block's fields are present
(`apps/sync-server/src/routes/linking.ts:220-241`) and returns them on
`complete` (`apps/sync-server/src/routes/linking.ts:296-309`). Both version
fields are `z.literal(1)` (`packages/contracts/src/linking-api.ts:3`, `:36`,
`:40`).

| Block                    | Plaintext                                                                                                                                         | AAD                                                              | MAC                                                                      |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------ |
| master key               | the 32-byte master key                                                                                                                            | **none** (`apps/desktop/src/main/crypto/encryption.ts:113-118`)  | `KEY_CONFIRM`                                                            |
| `encryptedProviderAuth`  | `{version:1, providers:[{provider:'google', accountId, refreshToken}]}` (`apps/desktop/src/main/calendar/google/provider-auth-transfer.ts:11-20`) | `google-provider-auth-transfer-v1:<sessionId>` (`:10`, `:38-39`) | `PROVIDER_AUTH_CONFIRM` over `(sessionId, base64 ciphertext)` (`:79-81`) |
| `encryptedVaultTransfer` | `{version:1, vaults:[{vaultUuid, itemCount?, createdAt?}]}` (`apps/desktop/src/main/sync/vault-transfer.ts:8-20`)                                 | `vault-transfer-v1:<sessionId>` (`:9`, `:37-38`)                 | `VAULT_TRANSFER_CONFIRM` (`:76-78`)                                      |

**The AAD asymmetry is real**: the master key block carries **no** AAD; the two
optional blocks each carry one. All three rows MUST be implemented as written.

**Consumption rules**, from the desktop receiver
(`apps/desktop/src/main/sync/linking-service.ts:371-425`):

- **Provider auth is soft-fail.** Present and undecryptable: warn and continue
  (`:387-394`). Absent: nothing happens. **A client MAY ignore the block
  entirely**; the only effect is that Google Calendar is not pre-connected. The
  refresh tokens transited the server as ciphertext either way, so ignoring them
  costs nothing.
- **Vault transfer is hard-fail.** Present and failing its MAC or its decrypt:
  the link MUST fail and the session state MUST be cleared (`:414-424`). Absent:
  the client proceeds with an empty vault list (`:427`). Desktop auto-adopts a
  single vault and shows a picker for two or more (`:428-454`).

**Core obligation.** Implement vault-transfer verify-and-decrypt; it is what
FR-021's first-vault default is built on. Provider auth is optional. Note the
vault list is a copy of `GET /sync/vaults`
(`apps/desktop/src/main/sync/linking-service.ts:702-707`), so a client MAY fetch
it after registration instead; the one thing the transfer adds is the
initiator's **current** vault as the first entry when the server list is empty
(`apps/desktop/src/main/sync/vault-transfer.ts:41-46`).

The "scans while already linked" case is **not** here: it lives in
`LINKING_CONCURRENT_ATTEMPT` on `complete`
(`apps/sync-server/src/services/linking.ts:385-391`) and in `initiate`
cancelling prior sessions (`:142-143`).

**Disposition of Q03.4: answered** (this section).

## 3.11 `LINKING_IP_MISMATCH` — Q03.2

### 3.11.1 Historical behaviour (removed in #2184)

The scanner's IP is still recorded on `POST /auth/linking/scan` from
`cf-connecting-ip` (`apps/sync-server/src/routes/linking.ts:126`,
`apps/sync-server/src/services/linking.ts:221`), and it is now recorded for audit
only. Servers before #2184 also enforced it on `POST /auth/linking/complete`:
reject `403 LINKING_IP_MISMATCH` when
`scanner_ip && callerIp && scanner_ip !== callerIp`. `initiate`,
`session/:sessionId` and `approve` were never IP-bound; they are access-token
authenticated.

That check was skipped when either side was null, so it was inert in local
development where `cf-connecting-ip` is absent. It ran **before** the status
transition, so a rejected `complete` did not consume the approved session.

**Why this mattered for FR-020.** A phone that scans on Wi-Fi and polls
`complete` on cellular receives 403 on every poll. The desktop poll loop treats
any non-409, non-429 error as terminal, clears the pending completion and zeroes
`encKey` and `macKey`
(`apps/desktop/src/main/sync/linking-service.ts:468-481`), and the renderer stops
polling
(`apps/desktop/src/renderer/src/components/sync/linking-pending.tsx:62-66`, `:73-75`).
Recovery is a full restart from a new QR. Phones change interface far more often
than desktops do, and CGNAT or IPv6 privacy rotation changes the IP with no
interface change at all.

### 3.11.2 The rule this specification states

**Decision, 2026-09-13 — the binding is relaxed. This is the normative rule.**
Enforcement is removed from `complete`; `scanner_ip` continues to be recorded for
audit. A conforming server MUST NOT reject `complete` on an IP change. The
rationale: the 256-bit `linkingSecret` is QR-only, and the X25519 `keyConfirm`
MAC already binds `complete` to the scanner, so an attacker who reaches
`complete` without the shared secret receives a ciphertext they cannot open. The
check was defence-in-depth worth a few bits against a real, recurring FR-020
failure.

**Shipped in #2184.** `transitionToCompleted` no longer takes a caller IP and no
longer reads `scanner_ip` (`apps/sync-server/src/services/linking.ts`), and
`POST /auth/linking/complete` no longer reads `cf-connecting-ip`
(`apps/sync-server/src/routes/linking.ts`). **This chapter states the relaxed
rule; §3.11.1 records the historical behaviour.**

### 3.11.3 Client obligation against an older server

**Normative.** The current server has no `LINKING_IP_MISMATCH` throw site, but a
client may still meet one on a server deployed before #2184. On
`LINKING_IP_MISMATCH` a client MUST zero the linking subkeys and MUST NOT retry.
It SHOULD watch for a network path change between `scan` and `complete` and
prompt the user to rescan rather than burning polls.

**Disposition of Q03.2: answered (decision: relax the binding, #2184).**

## 3.12 Linking error codes

**Normative** (`apps/sync-server/src/lib/errors.ts:27-34`; statuses from chapter
00 §0.5):

| Code                         | Status | Meaning to the user                                    |
| ---------------------------- | ------ | ------------------------------------------------------ |
| `LINKING_SESSION_NOT_FOUND`  | 404    | the QR is not for this account, or the session is gone |
| `LINKING_SESSION_EXPIRED`    | 410    | the 300 s window elapsed; start again from a new QR    |
| `LINKING_INVALID_TRANSITION` | 409    | the call arrived out of order; keep polling or restart |
| `LINKING_DUPLICATE_SESSION`  | —      | declared, no throw site with an explicit status        |
| `LINKING_CONCURRENT_ATTEMPT` | 409    | another device is mid-link on this account             |
| `LINKING_SECRET_INVALID`     | 403    | wrong `linkingSecret`, or a scan-channel MAC failed    |
| `LINKING_IP_MISMATCH`        | 403    | no throw site since #2184; see §3.11                   |
| `LINKING_ACCOUNT_MISMATCH`   | 403    | the scanner is signed in to another account; see §3.1  |
