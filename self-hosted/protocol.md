# Private sync protocol

One deployment has one owner. Each installation has at most one active sync target.
This is the contract for #8568, not a list of routes already implemented.
The [schemas](../packages/contracts/src/self-hosted.ts) and
[synthetic exchanges](../packages/contracts/test-vectors/self-hosted.json) pin the wire examples.
All times below are Unix seconds. The examples grant no access.

## Who can do what

Operator access means an interactive terminal on the server. A trusted device has a current
registration and has verified the owner's master key locally. A session alone is not an unlock.
A recovery phrase unlocks data, not the server. Never send it or a vault key to the server.

| Event                                            | Operator                                     | Device or phrase                                                                           | Result                                                                                                                                           |
| ------------------------------------------------ | -------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Open the operator page or scan its connection QR | None                                         | None                                                                                       | Propose an origin. Neither connect nor replace a session.                                                                                        |
| Claim the first owner                            | Fresh local credential                       | New device proves its own signing key                                                      | Register, create and confirm a recovery phrase on the device, then configure encryption once. No sync before confirmation.                       |
| Resume an interrupted claim                      | Live grant or fresh local credential         | Same device proof, or start again as that owner                                            | Read the durable key state. Finish setup only if unconfigured.                                                                                   |
| Reconnect a registered device                    | None while its session can refresh           | Check its stored key against the verifier                                                  | Resume only the same account, generation and vault. A lost session needs a fresh credential.                                                     |
| Join another device                              | Fresh local credential on the joining device | Trusted device approves after comparing codes, **or** the joiner verifies the phrase       | Unlock, then register the joiner's own signing key. Linking replaces the phrase, not sign-in.                                                    |
| Recover with no surviving device                 | Fresh local credential                       | Existing phrase                                                                            | Verify locally, register and revoke lost devices. With no key or phrase, existing ciphertext is unrecoverable. Never reset the verifier.         |
| Revoke a device                                  | None                                         | Another authorized device                                                                  | Revoke that registration and its grants, pending approvals and sockets. Other devices keep working. Offline copies cannot be recalled.           |
| Disconnect                                       | None                                         | None, even offline                                                                         | Stop work locally. Attempt logout only on the verified server. Keep the vault, binding and queued edits. Report if remote logout is unconfirmed. |
| Return to Cloud                                  | None                                         | Separate Cloud sign-in or valid Cloud session                                              | Explicitly disconnect first. Only Cloud credentials and Cloud-eligible vaults are available. Never upload, adopt or copy the private vault.      |
| Reconnect after restore                          | Fresh local credential for **each** device   | Verify an existing local key or phrase. After that device registers it can approve others. | Reconcile before any old progress or queued write can resume.                                                                                    |

## Connection and identity

The public page and its locally rendered QR use exactly
`memry://connect?origin=https%3A%2F%2Fa.example%3A8443`.
The only parameter is the canonical origin encoded once with `encodeURIComponent`.
Reject duplicates, extra parameters, fragments, invalid escapes and alternative encodings.
The link carries no instance ID, user, code, invitation or callback. Only this dedicated
entry proposes private sync. Do not change regular onboarding, pricing or upgrade screens.

1. Parse locally. Accept only the exact HTTPS origin serialization: lowercase ASCII DNS labels
   (use punycode), dotted decimal IPv4 or bracketed canonical IPv6, and an optional non-default
   port in 1 through 65535. No whitespace, trailing dot, user info, path, slash, query or fragment.
   Reject aliases such as `https://127.1` or an explicit `:443`, rather than silently rewriting them.
   A phone's localhost is that phone. Require platform-trusted TLS even on loopback and LAN.
2. Show the exact origin before **any** DNS, HTTP or socket attempt. On consent make an anonymous,
   uncached `GET /auth/instance` there, without cookies, tokens, vault headers or redirects.
   It returns only `{origin, instanceId, generation}`. The two IDs are independent lowercase
   random UUIDv4s. The origin comes from validated configuration, never a request header.
   Require the response origin to equal the proposal. Compare the displayed instance ID with
   the operator console before accepting a new binding. Cancel or failure leaves the active target intact.
3. Persist the confirmed identity in protected device-local storage. Show the origin while connected.
   Use only this HTTPS authority and its WSS equivalent. Do not follow redirects or accept
   alternate storage hosts. Recheck identity before restoring secrets, authenticating, resuming
   work or opening a new transport to the server. Never use an address supplied by an invitation.
   Offline or unable to verify means local editing only, not a switch to Cloud.

TLS authenticates the configured origin. The public IDs detect replacement and restore, not a
malicious operator impersonating a known instance. They are neither credentials nor a version handshake.
Create identity and signing material once on an empty volume. A restart preserves both IDs.
Incomplete identity on a populated volume, a configured origin change or partial migration blocks readiness.

### Isolation and progress

The stable scope is `(private, origin, instanceId, userId)`. Add the server vault ID for a vault.
The generation scopes grants and progress, **not** ownership. Keep Cloud and local state distinct.
Key the secure store, device keys, cached authorization, sign-out markers, requests, approvals and sockets
by their target. Key cursors, first sync, record and CRDT queues and resumable transfers by their vault.
Keep server addresses out of shared settings. Before a switch, stop scheduling, cancel old work and
close sockets. Reject callbacks and acknowledgements unless both their captured scope and local session
epoch still match, even after switching back to the same target. On disconnect persist a sign-out
marker before clearing grants. An interrupted sign-out must not restore the session. Keep the original
vault binding and unfinished work separate from the session.

In the [fixture](../packages/contracts/test-vectors/self-hosted.json), installation A has a pending
upload at cursor 90. B also names `owner-1` and vault `eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee`.
Compare in this order, before loading a grant, accepting a pairing secret or sending any upload bytes.

| Observation against A                                                | Decision       | Session, invitation and pending work                                                                  |
| -------------------------------------------------------------------- | -------------- | ----------------------------------------------------------------------------------------------------- |
| B at `https://b.example:8443`, even with both IDs copied             | `wrong-origin` | No A credentials or links at B. Keep A's queue at A.                                                  |
| A's address, different instance ID                                   | `replaced`     | Stop. No automatic repin. A newly confirmed installation starts separately and cannot take A's vault. |
| Same origin and instance, different generation                       | `restored`     | Reject old grants, links and cursors. Retain ownership and take the restore path below.               |
| All three match                                                      | `current`      | Still require the same owner, active device, verified key and matching vault binding for sync.        |
| Missing, corrupt or unreadable identity, or mismatched user or vault | Refuse         | Do not guess a target, unlock or transmit. Report the mismatch.                                       |

### Vault consent and downgrade

Allow a new vault for the confirmed owner, or an explicitly selected and confirmed local vault
with positive evidence it has never synced. Cancel keeps it local. Resume a previously bound vault
only under its original scope. A Cloud binding, foreign history, a copied folder with uncertain
provenance or conflicting registry and folder state blocks attachment. Empty content, an absent
registry entry or a matching remote UUID is not proof. Apply the same rule to adoption, merge,
open, background sync and transfer retries. Never dual-write or rebind.

No storage changes ship with this contract. Later migrations are additive. Keep legacy Cloud
credentials in their own namespace and preserve existing Cloud and local behavior. Read old
Cloud state only when its provenance is known. Never write private secrets to legacy slots.
Before enabling a private folder, atomically persist its new scope reference and a legacy
`sync.account-binding.v1` with `mode: "sync"` and a reserved non-Cloud user ID such as
`private:<instanceId>`. The [legacy decision](../crates/memry-desktop/src/account/binding.rs)
must see a foreign account **before** it can match the vault UUID. A new marker alone fails this test.
Mirror the guard to the registry, but keep it in the folder through sign-out. If migration stops,
resume from the durable folder record with sync disabled until both agree. Missing private state
never becomes unbound local data. #8587 and #8596 must prove the guard with the registry absent.

## Sign-in and recovery exchanges

The only new private routes are the anonymous identity read above, the operator exchange below
and an authenticated access read. Use the existing device proof, key, linking and sync protocols
for everything else. The deployment selects policy. Neither a request field nor a client preference
grants access.

1. Run `memry-sync login` interactively inside the container. Show the configured origin,
   instance ID and a fresh 32-byte random credential as 64 lowercase hex digits once, on the
   operator terminal only. Never put it in arguments, URLs, QR codes, startup output, logs or config.
   Store only a digest, purpose, current instance and generation, expiration and consumption state.
   Bind issuance to claim if unclaimed, otherwise to that owner. A credential expires at
   `now >= issuedAt + 300`. Rate-limit attempts. No public issue or signup route.
2. Send `POST /auth/operator` with `{credential, sessionNonce, devicePublicKey}` to the confirmed
   instance. Use a fresh UUIDv4 nonce and the device's Ed25519 public key in standard padded base64.
   In one transaction check scope, purpose, expiry and single use, claim the sole owner if necessary,
   consume the credential and invalidate competing claims. A stale claim never becomes a login.
   On success return `{userId, setupToken, encryptionKeyState}`, not an access or refresh token.
   A lost response requires a fresh local credential. The next exchange resumes the same owner.
3. Bind the setup grant to the committed key, nonce, owner, instance and generation. Retain the
   existing five-minute setup lifetime and signed `POST /auth/setup-token/renew` within the original
   24-hour window. Renewal cannot revive a consumed or revoked grant. `POST /auth/devices`
   consumes the grant once. Require the same nonce and signing key, and verify the existing
   signature over `challengeNonce:jti`. Issue the device's own access and refresh tokens.
   Use instance-specific signing material. Verify the instance and generation on setup, access,
   refresh and renewal, including cached authorization. A new registration cannot revive a
   previous registration's grants, even with the same device key.
4. `GET /auth/access` with an active device token returns
   `{access:"self-hosted",userId,encryptionKeyState}`. It is not a paid plan. Server authorization,
   configured encryption and a locally verified key are separate requirements. Never infer any
   of them from the other two.

The example `private.claimed` is an incomplete owner with `unconfigured` encryption. Register
first, then use `POST /auth/setup` with the existing salt and verifier format and `confirmed:true`.
Permit one atomic first setup only. Until then block sync and approval. Invalidate competing
incomplete grants on configuration. On interruption reread state before retry. A conflicting
setup returns `409 VALIDATION_ERROR`. Recheck the verifier instead of overwriting it.

For `private.returning`, `configured` means unlock **before** registration. Use the setup token
on `GET /auth/recovery-info` for the salt and verifier. Check a retained key, derive the key locally
from the 24 words, or obtain it through trusted approval. Verify it before adoption.
A wrong phrase, mismatched key or missing verifier stops here. A registered session uses
`GET /auth/key-verifier`. Neither operator access nor a backup can reconstruct a lost key.

### Device invitation

The trusted device calls `POST /auth/linking/initiate`. Its private QR is the literal ASCII prefix
`MEMRY-PRIVATE-LINK/1 ` (one final space) followed by a UTF-8 JSON object:

```text
{server: {origin, instanceId, generation}, userId, expiresAt,
 link: {sessionId, ephemeralPublicKey, linkingSecret}}
```

See `private.invitation` for the exact bytes. Never render it on the public page.
The Cloud scanner parses JSON first, so the prefix fails before any field access or request.
Adding an origin to Cloud's four-field JSON would **not** work. Cloud ignores extra fields.
Leave Cloud invitations, including the legacy read path, unchanged.

1. The signed-in joiner checks the exact prefix, identity, owner and expiry **before** decoding
   either key field or making any linking request. Reject Cloud, public, malformed and unknown formats.
   Use the existing expiry rule: reject when `expiresAt < now`, not at equality. Both key fields
   decode to 32 bytes of standard padded base64. The session ID is a UUID.
2. Use the existing scan proofs, encrypted transfer and confirmation checks. For private
   `POST /auth/linking/scan` and `POST /auth/linking/complete`, require the joining device's
   live setup grant. Bind the scan to that grant's device and owner. No anonymous fallback.
   Scope every transition to the same instance and generation. The initiator checks
   `GET /auth/linking/session/:id` and approves with `POST /auth/linking/approve` only after
   the user compares the six digits on both devices. No open socket is required.
3. Complete at most once for that joiner. Verify the confirmation before decryption.
   Allow only the owner's private vault transfer. Never transfer provider credentials or Cloud
   selections. Cancel, expiry, restart, revocation or a mismatched proof ends an unfinished link.
   Discard transient keys. A lost completion needs a new link, not a second successful completion.

Use existing refresh rotation and lost-response rules within the active generation.
`GET /devices` lists devices. `DELETE /devices/:id`, `POST /auth/logout` and
`POST /auth/logout-all` end the corresponding grants. Recheck revocation on protected requests,
refresh and approval. Keep historical public keys for signature verification, not authorization.

## Restore a stale snapshot

1. Stop the old writer. Verify the coherent database, objects, identity and protected server material
   in an empty target. Only explicit restore activation may serve this snapshot. Keep the origin and
   instance ID. Generate a fresh random generation, **never** a counter derived from the backup.
2. Before readiness, atomically publish the new generation and invalidate **all** previous
   authorizations, including restored devices, operator credentials, setup grants, renewals, refresh
   grace, access tokens, sockets, cached grants, approvals and transfer sessions. Verify the generation
   on every grant, including stateless tokens. A crash during activation stays offline until complete.
   A device revoked after the snapshot has no usable grant. Never infer authorization from a signing key.
3. On generation mismatch, stop work and fence late replies. Keep local data, pending record edits,
   CRDT updates, tombstones and attachment bytes. Require fresh enrollment and unlock. Mark each
   vault as reconciling durably before using new progress. Do not restore an old session or replay a
   partial upload. Restart the reconciliation after interruption. A snapshot that predates the owner
   or verified key cannot authorize a fresh setup for an existing bound vault.
4. Read a complete authoritative inventory and bodies for the original vault, then catch up from
   that snapshot's own watermark. Discard old feed, body, bootstrap and transfer checkpoints, not
   the outbox. A snapshot at 40 with a new change at 41 must deliver that change even if the old
   cursor was 90. Use the existing merge and deletion rules. Missing vaults, unreadable keys,
   conflicting histories or unexplained omissions require visible resolution, not automatic deletion,
   resurrection or registration. Commit reconciled state and generation together before resuming
   writes. Revalidate queued work against that state and acknowledge only current-generation commits.

Changes since the backup may be gone if no client retains them. Copying a live database or
rolling back an entire volume outside activation is unsupported and cannot reliably signal a restore.

## Failures, data visibility and version skew

Use the existing `{error:{code,message}}` envelope. Branch on codes, never message text.

| Result                                                                                   | Action                                                                                                  |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| 400 `VALIDATION_ERROR`, missing trust field, bad certificate or invalid proposal         | Stop. Correct the input or operator configuration. Never trust a partial identity.                      |
| 401 `AUTH_CREDENTIAL_INVALID`, 410 `AUTH_CREDENTIAL_EXPIRED`, 409 `AUTH_CREDENTIAL_USED` | Discard the credential and request a new one locally. Do not reuse a claim.                             |
| 409 `INSTANCE_MISMATCH` or `INSTANCE_RESTORED`                                           | Stop. Follow replacement or restore rules. Local mismatches stop before sending secrets.                |
| 401 `AUTH_INVALID_TOKEN` or `AUTH_TOKEN_EXPIRED`, 403 `AUTH_DEVICE_REVOKED`              | Renew only a valid renewable grant. Otherwise sign in again. Never retry a revoked device's grant.      |
| 403 `LINKING_ACCOUNT_MISMATCH`, 410 `LINKING_SESSION_EXPIRED` or canceled link           | Discard the link. Check both origins and the owner before starting a new one.                           |
| 429 or transport failure                                                                 | Respect backoff. Keep local edits. Never automatically retry a one-use exchange with uncertain outcome. |
| 413 `STORAGE_QUOTA_EXCEEDED` or `STORAGE_FILE_TOO_LARGE`                                 | Keep pending work. Explain the operator limit, not a purchase.                                          |
| 501 `STORAGE_PRESIGN_UNAVAILABLE`                                                        | Use same-origin proxied chunks. Do not follow public object URLs.                                       |
| 426 `CLIENT_UPGRADE_REQUIRED` or 403 `PLATFORM_WRITES_DISABLED`                          | Keep authorized reads and local edits. Update the app or wait for writes to resume.                     |

The private server supports same-owner vaults, encrypted records, CRDT bodies, attachments,
deletions and live updates. It sees routing IDs, device labels and public keys, platform and
version, IP and timing, item types, clocks, sizes, ciphertext hashes, cursors, salts and verifiers.
It must not receive plaintext content, titles, filenames, phrases or client private keys.
Do not log bodies, credentials, QR text, keys or full identifiers.

For #8581, `POST /sync/attachments/upload/initiate` keeps the existing required `filename` field.
Send exactly `"attachment"` in private mode. Reject any other value **before** storage or logging.
Deletion cannot erase a name from raw SQLite pages or journals. Only the signed, encrypted
`AttachmentManifest.filename` carries the original to another client. Use opaque IDs for paths.
Cloud initiation retains its current filename semantics.

Private sync makes no Cloud calls. OTP, email recovery and change, Cloud OAuth, account deletion,
checkout, billing, receipts and subscription calls remain Cloud-only. Do not send provider tokens
to a private server. Keep unrelated services, the build channel, updates and telemetry independent.
No private preference changes Cloud entitlement checks.

Use `x-memry-client` and the existing per-platform write floor, never a version exchange.
The example `ios/1.0.0+7` can read status at a `1.1.0` floor. Writes return 426 with
`error.minVersion`. Keep legacy Cloud handling of absent headers and optional fields.
Ignore unknown additive JSON fields. Missing required fields, unknown required formats or a missing
required private route stop that operation with an update message. Never downgrade to Cloud.
Retain existing per-format versions. Skip unavailable optimizations only where the existing
protocol permits. An older compatible image can read additive data. Never run an incompatible
image on migrated storage. Resume interrupted migrations forward or use verified restore.
