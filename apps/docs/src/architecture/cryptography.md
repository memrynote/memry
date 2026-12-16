# Cryptography

memrynote's threat model treats the device as the trusted boundary. The server stores ciphertext only, with no access to keys.

All cryptography runs in Rust. The primitives live in `crates/memry-core/src/crypto/`, and the
desktop shell (`crates/memry-desktop`) owns the keychain, the account key check and TLS.

## Primitives (libsodium)

The core calls libsodium through the `libsodium-sys-stable` crate
(`crates/memry-core/src/crypto/sodium.rs`).

| Use                                | Algorithm                                         |
| ---------------------------------- | ------------------------------------------------- |
| Authenticated symmetric encryption | XChaCha20-Poly1305 (AEAD)                         |
| Asymmetric signing                 | Ed25519                                           |
| Device-linking key agreement       | X25519 (`crypto_scalarmult`)                      |
| Key derivation from the seed       | Argon2id                                          |
| Subkey derivation                  | BLAKE2b (`crypto_kdf_derive_from_key`)            |
| Random                             | `randombytes_buf` (`sodium::random_bytes`, `:65`) |

## Key Hierarchy

Every key comes from the 24-word recovery phrase, as
chapter 01 of the protocol specifies
(`docs/protocol/01-identity-and-keys.md`, §1.1):

```
recovery phrase (24 BIP39 words)
        │  PBKDF2-HMAC-SHA512, 2048 rounds, salt "mnemonic"
        ▼
seed (64 bytes)
        │  Argon2id(kdfSalt, 16 random bytes per account)
        ▼
master key (32 bytes, kept in the OS keychain)
        │  crypto_kdf_derive_from_key
        ├──────────────────┬────────────────────┬─────────────────────┐
        ▼                  ▼                    ▼                     ▼
   vault key        account key verifier   linking keys          (ids 2, 3 reserved)
   (memryvlt)       (memrykve)             (only during linking)
        │
        ├─ wraps a fresh file key per record, CRDT update and attachment
        └─ seals agent chat rows at rest
```

- Phrase to seed: `phrase_to_seed` validates the phrase first, then derives
  (`crates/memry-core/src/crypto/recovery.rs:100`).
- Seed to master key: `derive_master_key` (`crates/memry-core/src/crypto/keys.rs:105`).
- Master key to subkeys: `derive_subkey` and `derive_vault_key`
  (`crates/memry-core/src/crypto/keys.rs:123`, `:137`), over the context table at `keys.rs:55`.

One vault key serves every vault on the account. No vault id enters the derivation (§1.7).

The device stores the master key, never the vault key. The vault key is derived when needed and
held in memory only (§1.6).

**Linking a new device.** The approving device and the new device agree on a shared secret with
raw X25519 (`crates/memry-core/src/protocol/linking.rs`). The approving device sends the master key
encrypted under a key derived from that secret (protocol chapter 03 §3.5, §3.10). Revoking a device
afterwards stops the server from serving it. It does not change any key (see
[No Key Rotation](#no-key-rotation)).

## Local Vault Key Verifier

Each vault keeps a non-secret check value: a keyed BLAKE2b hash of the vault id under the vault
key (`local_vault_key_verifier`, `crates/memry-core/src/crypto/keys.rs:165`). It is stored in the
`meta` table of `<vault>/.memry/core/data.db` under `vault.crypto.verifier.v1`, and it never leaves
the device.

**Problem.** A vault folder is portable. People move it between machines with git, iCloud Drive or
Dropbox, and the database travels with it. If the app sealed data under whatever key the keychain
happens to hold, one vault could end up holding rows under two keys, and the rows under the wrong
key would never open again.

**Solution.** The verifier binds the vault to the first key installed in it.
`Vault::set_at_rest_key` (`crates/memry-core/src/api/vault.rs:161`) computes the verifier of the
offered key, and `check_verifier` (`crates/memry-core/src/domain/agent_records.rs:143`) does this:

| Stored verifier            | Outcome                                                   |
| -------------------------- | --------------------------------------------------------- |
| None                       | The offered key's verifier is stored. The vault is bound. |
| Equal to the offered key's | The key is installed.                                     |
| Different from the offered | The key is refused and not installed.                     |

The desktop owner of that key is `crates/memry-desktop-kernel/src/session/at_rest_key.rs`. It derives the
vault key from the keychain's master key and never mints one. When the keychain holds no master
key, nothing is installed. When sync start finds the key refused, it reports the error to the
account service (`crates/memry-desktop-kernel/src/sync/backend.rs:354`), which classifies it and raises the
vault recovery prompt (`raise_vault_recovery_needed`, `crates/memry-desktop/src/account/keys.rs:128`).
The recovery phrase then restores the account's key.

### Agent Chat without a readable key

The vault key reaches one part of the agent: at-rest encryption of conversation and message rows
(protocol chapter 04 §4.17). The CLIs, the model list and the tools touch no key.

When no key can be installed, the agent store runs on in-memory records
(`crates/memry-desktop/src/agent/store/mod.rs`). The session works end to end, and the transcript
is not kept. `AgentStore::history_persisted` reports this so the conversation view can say so. When
the keychain answers again, the store moves to disk and writes what it kept in memory first.

### Development keychain accounts

The keychain account is suffixed per device profile (`account`,
`crates/memry-desktop-kernel/src/seams/secure_store/account.rs:52`). Production uses the bare account
(`master-key`, `access-token`, and so on). A `MEMRY_DEVICE` profile such as `A`, `B` or `C` adds
`-<device>`. Every per-checkout profile of a plain dev run (`dev-<8 hex>`) shares one `-dev` suffix,
so a dev vault opened from a second worktree finds the master key that bound its verifier. The
suffix is a development aid and not part of the protocol.

## Secret Storage

Secrets live in the OS keychain: the Keychain on macOS, Credential Manager on Windows, and the
Secret Service on Linux. The backends are the `keyring-core` platform stores
(`crates/memry-desktop-kernel/src/seams/secure_store/mod.rs`).

- **Sync secrets.** The master key, access token, refresh token and setup token live under the
  service `com.memrynote.memry` (`SERVICE`, `crates/memry-desktop-kernel/src/seams/secure_store/account.rs:12`),
  stored as standard base64 text.
- **Device signing key.** It lives under the same service and has its own owner,
  `DeviceIdentityStore` (`crates/memry-desktop-kernel/src/seams/secure_store/device_identity.rs`). It moves
  the key once from the `<profile>/device-key` file of earlier builds, and never mints a new key
  over one that may exist.
- **Other secrets.** AI provider keys and calendar and Readwise tokens live under
  `com.memrynote.memry.<feature>` (`GenericSecrets`,
  `crates/memry-desktop-kernel/src/seams/secure_store/generic.rs`).

There is no file fallback on any OS. On Linux without a Secret Service, the app never writes a
secret to disk.

**One keychain thread.** Every OS keychain call runs on one thread, `memry-keyring`
(`crates/memry-desktop-kernel/src/seams/secure_store/worker.rs`). A call waits at most 5 seconds
(`DEADLINE`, `worker.rs:31`).

Problem: a keychain that never answers (no working Secret Service, a locked keyring whose prompt
nobody can answer) would block every caller and every thread that asks it. Trace: startup reads the
refresh token, the master key and a calendar token at once, and each read hangs.

Solution: when a call passes its deadline, a latch is set and every later call answers `Locked`
at once instead of queuing. When the stuck call returns, the latch lifts and recovery listeners
fire, so sync can retry.

**An unreadable secret is never reported as absent.** Only an entry the keychain confirms does not
exist is `Ok(None)`. On Linux, a locked default collection hides its items, so "found nothing"
there answers `Locked` too (`crates/memry-desktop-kernel/src/seams/secure_store/linux_absent.rs`). Callers
that act on an absent key are destructive: they would mint a new key or tear down sync state.

An `integrity` teardown, which the launch check runs when the master key is confirmed not the
account's, ends the session but **keeps the master key**
(`crates/memry-desktop/src/account/teardown.rs:109`). That key cannot be re-issued by signing in
again. Only an explicit sign-out clears it.

On first launch, the migration copies the previous desktop app's secrets into these services. It
reads the old store and never writes it.

## Vault-Key Mismatch Detection

The local verifier only proves self-consistency. A freshly bound vault binds whatever master key
the keychain holds, even a wrong one. The account-level check closes that gap. The account's key
verifier is a non-secret KDF value of the master key (`account_key_verifier`,
`crates/memry-core/src/crypto/keys.rs:144`), the one `/auth/setup` registers. The app caches it in
its config as `sync.accountKeyVerifier`, and fetches it from `GET /auth/key-verifier` when no copy
exists (`crates/memry-desktop/src/account/keys.rs:343`).

`compare_local_key` (`crates/memry-desktop/src/account/keys.rs:315`) compares the verifier of the
keychain's master key with the account's and returns an `AccountKeyCheck` (`keys.rs:33`):

| Verdict               | Meaning                                                              | Sync    |
| --------------------- | -------------------------------------------------------------------- | ------- |
| `Match`               | The key is the account's.                                            | starts  |
| `Mismatch`            | The key can never decrypt the account's data.                        | blocked |
| `Transition`          | A sign-in, recovery or linking flow is changing key material now.    | waits   |
| `KeychainUnreadable`  | The keychain did not answer the master key read.                     | held    |
| `VerifierUnreachable` | No cached verifier, and the server's could not be read (offline).    | held    |
| `Unknown`             | Nothing to check against: no master key, no session, or no verifier. | starts  |

Every key-changing flow holds one lock (`key_op`) from its first key write to its last. The checks
at launch and at sync start wait for that lock and then read the final key, so they never see
`Transition` (`crates/memry-desktop/src/account/sync_attach.rs:123`).

The check runs at two points (`crates/memry-desktop/src/account/sync_attach.rs:116-119`):

- **Launch** (`check_sync_integrity`, `keys.rs:177`). A confirmed mismatch raises the vault
  recovery prompt and signs out the `integrity` way, so sign-in plus the recovery phrase restores
  the correct key.
- **Sync start** after a sign-in, phrase entry, link or repair (`check_sync_start`, `keys.rs:159`).
  A confirmed mismatch raises the prompt and keeps the session.

Only a confirmed mismatch acts. A held verdict retries when the keychain recovers or the network
returns.

## Nonces

All XChaCha20 operations use 24-byte random nonces from `sodium::random_bytes`
(`crates/memry-core/src/crypto/sodium.rs:65`, `NONCE_BYTES` at
`crates/memry-core/src/protocol/envelope.rs:56`). Nonces are stored alongside ciphertext.

## Constant-Time Comparisons

Authentication-sensitive comparisons use `sodium::memcmp`
(`crates/memry-core/src/crypto/sodium.rs:52`), which wraps libsodium's `sodium_memcmp` and compares
lengths first. Both verifiers compare through it (`crates/memry-core/src/crypto/keys.rs:156`,
`crates/memry-core/src/domain/agent_records.rs:160`).

## Certificate Pinning

Release builds pin sync TLS certificates by hostname. The table is
`crates/memry-desktop-kernel/src/seams/tls/pins.rs`. The default production sync host and the staging sync
host each have their own SPKI hash set (a SPKI hash is the SHA-256 of a certificate's public key).
Hosts without real pins get standard TLS. Debug builds keep pinning off so local sync servers and
test certificates work (`crates/memry-desktop-kernel/src/seams/tls/mod.rs:53`).

Every request to the sync server, the realtime socket included, goes through one pinned transport
(`crates/memry-desktop-kernel/src/seams/transport/mod.rs`). It serves `memrynote.com` and its subdomains
over `https` and `wss`, plus the loopback host of a local development or e2e sync server. A request
to any other host is refused before it leaves, and so is a redirect to one. A development server
elsewhere on the LAN is refused too.

The verifier runs the platform verifier first (`rustls-platform-verifier`: the OS trust store and
hostname) and compares pins only after that succeeds. What the platform verifier checks beyond the
chain differs by OS: macOS checks the leaf's revocation and applies Apple's Certificate
Transparency policy, Windows checks the leaf's revocation and enforces no Certificate Transparency,
and Linux (webpki over the system CA bundle) checks neither.

A pin matches only a certificate on a path webpki verifies from the leaf to an OS root: the leaf,
each intermediate a valid CA for the certificate below it (CA basic constraints, `keyCertSign`, path
length, validity, a signature algorithm rustls accepts, so no SHA-1 and no RSA key under 2048 bits),
and the root that ends the path, which the server need not send. webpki tries every valid path before
it gives up, so a pin on either of two cross-signed paths matches. A certificate the server sends
that is not on a valid path never matches: neither a pinned intermediate appended to a foreign chain,
nor one placed above an end-entity certificate that names the leaf's issuer. A pin on an
intermediate or a root survives leaf renewal.

Staging pins the Google Trust Services WE1 intermediate and the GTS Root R4 key.

### Pin activation state

A host entry in `pins.rs` may hold placeholder hashes, which means pinning has not been activated
for that host yet (`PinPolicy::Placeholder`, `pins.rs:56`). This is a supported state, not a broken
one: the runtime falls back to standard TLS rather than failing the connection. A host with no
entry at all (`PinPolicy::Unlisted`) is treated the same way at runtime. Standard TLS here still
means full CA-chain validation plus hostname verification; only the extra SPKI pin comparison is
absent. A missing entry for the sync host is caught by the audit instead, where `pnpm cert:check`
fails.

The root `pnpm cert:check` runs `cargo run -p memry-desktop --example cert_check -- [hostname] [port]`
(`crates/memry-desktop/examples/cert_check.rs`). It connects with the platform verifier, prints each
presented certificate with its depth, subject, validity and SPKI hash, marks the ones on the verified
path, prints the OS root that ends the path, then prints the audit (`audit`, `pins.rs:129`):

| Host pin state                                     | Result                               |
| -------------------------------------------------- | ------------------------------------ |
| Real SPKI hashes                                   | passes                               |
| Placeholder hashes                                 | warns — build proceeds with TLS only |
| Placeholder hashes with `MEMRY_CERT_PINS_STRICT=1` | fails                                |
| No entry for the host, or a malformed pin          | fails                                |

It also fails when a host's real pins are on no verified path, and exits 1 on any error.

### Which host the check audits

Without a hostname, the check audits the host the build dials: `SYNC_SERVER_URL` from the
environment, else from `apps/desktop-tauri/.env.<MEMRY_ENV>` (default `production`), else
`sync.memrynote.com`.

To activate pinning for a host, run `pnpm cert:check -- <hostname>`, replace that host's
placeholders in `pins.rs` with the intermediate and root hashes on the verified path (two pins, so
one can rotate), and set `MEMRY_CERT_PINS_STRICT=1` so the host can never silently regress to
unpinned. Strict mode is opt-in. It is off by default because the production host still carries
placeholder pins.

### Pin rotation

A leaf renews every few months and a CDN can switch its issuing CA without notice. A table whose pins
all name certificates the host stops presenting makes every installed release build refuse to sync
until users update. So each pinned host keeps two pins at least: the certificate it presents now
(prefer the intermediate, which outlives the leaf) and a backup the host can move to, ideally from
another issuer. A root pin counts as a backup: it matches while the root is in the OS trust store,
whether the server sends it or not. Before every release, run `pnpm cert:check` for each pinned host
and confirm one pin is on the verified path.

## Webview Permission Policy

The app's windows get only the commands their capability grants
(`apps/desktop-tauri/src-tauri/capabilities/`). The main window holds `app-all`, every app command,
generated by `pnpm ipc:generate`. The quick-capture and sticky windows hold the `boot` commands plus
their own window permission.

Web permissions are deny by default. The decision is `memry_desktop::shell::permissions`
(`crates/memry-desktop-kernel/src/shell/permissions.rs`): only the app's own pages (the `tauri://localhost`
or `tauri.localhost` origin, and the dev server in a dev run) are trusted, and only for the
microphone (audio only, any camera request is denied), clipboard read and write, and notifications.
Everything else, and every request from embedded content, is denied.

Each webview engine reaches that decision differently
(`apps/desktop-tauri/src-tauri/src/shell/permissions.rs`):

- **Windows** (WebView2): every request is answered allow or deny, so none reaches WebView2's own
  prompt.
- **Linux** (WebKitGTK): the engine does not name the asking frame. Audio-only media for a trusted
  origin is allowed. Camera, screen capture, notifications and everything else are denied.
- **macOS** (WKWebView): the camera and everything except the microphone are denied. The microphone
  keeps the system prompt, which `Info.plist` names (`NSMicrophoneUsageDescription`).

## Tombstone Signing

The `deleted_at` field is included in the Ed25519-signed payload metadata (`deletedAt` in the
canonical field orders, `crates/memry-core/src/crypto/cbor.rs:46-49`). A hostile server cannot forge
a deletion because it would lack the signing key.

## Argon2id Parameters

The spec called for `parallelism = 4`. libsodium pins parallelism to `1` and memrynote documents `1`
as canonical. The core uses opslimit `3`, memlimit 64 MiB (`67108864`) and a 16-byte salt
(`crates/memry-core/src/crypto/keys.rs:16-20`).

## Recovery Phrase

24 BIP39 English words generated from 32 random bytes at account creation (`generate_phrase`,
`crates/memry-core/src/crypto/recovery.rs:53`). The phrase is the only input that re-creates the
master key, together with the account's `kdfSalt`. The user keeps it; it is never sent to the
server.

## No Key Rotation

The vault key cannot be rotated. It derives from the recovery phrase, and no code re-encrypts
existing data under a new key, so a leaked phrase stays valid for the account. Revoking a device
or logging out everywhere (`POST /auth/logout-all`) revokes devices and refresh tokens; it changes
no key. See [Known limitations](/architecture/security-white-paper#known-limitations).

## What the Server Never Sees

- Note titles, content, properties, attachments
- Task fields, project names, statuses
- Tags, links, search queries
- Recovery phrase, seed, master key, vault key

## Audit Surfaces

- `crypto_version` on every sync item enables post-hoc upgrades
- Ed25519 signatures over metadata catch tampering
- Content hashes catch silent corruption in R2

## Files Worth Knowing

```
crates/memry-core/src/crypto/
├─ sodium.rs           # libsodium wrappers: AEAD, Ed25519, Argon2id, KDF, random, memcmp
├─ keys.rs             # master key, subkeys, account and local vault key verifiers
├─ recovery.rs         # recovery phrase generation, normalisation, seed
├─ cbor.rs             # canonical CBOR for signed payloads
├─ agent_envelope.rs   # agent chat at-rest envelope
├─ agent_payload.rs    # which agent payload keys are sealed at rest
└─ vault_name.rs       # vault name and icon envelopes

crates/memry-desktop-kernel/src/
├─ seams/secure_store/ # OS keychain, keychain thread, device signing key
├─ seams/tls/          # pin table, verifier, SPKI matching
└─ session/at_rest_key.rs

crates/memry-desktop/src/
└─ account/keys.rs     # account key check, vault recovery prompt
```
