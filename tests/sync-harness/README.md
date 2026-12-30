# Sync protocol tests

Run from the repository root with Node 24.4 or later, pnpm, `openssl`, and the pinned Rust toolchain.

```sh
pnpm install --frozen-lockfile
CI=true pnpm test:sync-harness
```

The required CI job checks that the Rust `memry` binary is executable before running Vitest. The Worker cases still use Miniflare and their existing pack and fault controls. `withStandalone` starts the [#8569 portable host](scripts/portable/README.md) on `127.0.0.1` with an ephemeral port and a fresh SQLite database and object directory. `CoreDevice` connects directly to that listener. R2 response rewriting and Worker database controls do not run on this path.

To rerun just the overlapping standalone runs, build the Rust binary once. The test uses the same owner, vault, and record ID on both targets. Both own tokens work, both crossed tokens are rejected, and each Rust reader decrypts its own content. The test withholds a real body update on one target, checks that the semantic comparison fails, then publishes the update and checks that a fresh bootstrap recovers the body.

```sh
CI=true pnpm --filter @memry/sync-harness build:core
CI=true pnpm --filter @memry/sync-harness test tests/standalone.test.ts --reporter=verbose
```

Run the [Docker reproduction](scripts/portable/README.md) separately to check decrypted note text and attachment bytes before and after container replacement. It uses the same bundled host as the local test.

`CI=true pnpm --filter @memry/sync-harness test tests/private-protocol.test.ts` runs the driver under Node with `tsx`. A loopback HTTPS listener returns the frozen synthetic setup grant and rejects registration with HTTP 501. The test verifies the signed registration request, not private server enrollment. Only the child process trusts the temporary certificate.

Run `CI=true pnpm --filter @memry/sync-harness test tests/standalone-records.test.ts` after `build:core` for #8579. Two protocol clients read two records per change page and pull each page by ID. They use neither packs nor an elevated bootstrap session. The Worker uses local Miniflare grants. The private server uses operator login and recovery. Its test interrupts the first write after object publication, restarts and replays the signed request. It also checks a clean restart, concurrent retries, vault removal and re-registration.

Run `CI=true pnpm --filter @memry/sync-harness test tests/standalone-socket.test.ts` after `build:core` for #8582. Enrolled clients use a loopback HTTPS and WSS proxy. The proxy can hold a committed reply, stall a reader, drop a wake or refuse upgrades. The removal case reopens the same volume in process to pause a busy writer. A queued write must fail after removal, even though the earlier commit still succeeds.

## Standalone retention and removal

Run `CI=true pnpm --filter @memry/sync-harness test tests/standalone-retention.test.ts tests/standalone-pending-purge.test.ts` after `build:core` for #8583. The tests use disposable volumes, enrolled clients, a controlled clock and the bundled server. They interrupt a session refund, a vault purge, a record write, a document purge and owner removal. A fresh reader decrypts the surviving file and journal. These are local restart tests, not a Docker or backup restore rehearsal.

The server runs one pass before listening and then every minute. Passes do not overlap. A pass drains earlier sync requests and holds new ones until the object files and SQLite agree. Shutdown waits for the pass. For a cold backup, stop the writer, wait for exit, then copy the **whole** private volume together. Never copy a live database or start another writer. Restore activation remains #8594.

| Worker job                                                            | Standalone policy                                                                                                                                                                                                                                                                 |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OTP, Google Calendar channels, telemetry claims, daily release counts | Hosted only. No email, vendor requests or telemetry jobs.                                                                                                                                                                                                                         |
| Linking, consumed setup tokens, refresh rotation                      | The one in-memory invitation expires after 300 seconds and cannot survive restart. Retain consumed grants through renewal, expired operator digests for another day and rotated or expired refresh rows for a day. Keep device revocation and public keys.                        |
| Rate limits and bootstrap sessions                                    | Remove windows older than one hour. Private clients do not open elevated bootstrap sessions.                                                                                                                                                                                      |
| Upload expiry and orphan chunks                                       | Recover publication journals first. Release up to 20 unjournaled sessions past 24 hours with the same transaction as cancellation. Holds have no time limit. Explicit release refunds the last reference. Reap up to 300 unheld, unreferenced chunks.                             |
| Deleted bodies and tombstones                                         | Retry up to 100 missed purges across five vaults. Preserve sequence floors, purge cursors and exact retry receipts for the vault lifetime. Shed up to 200 expired payloads under the shared history policy, zero days without an entitlement. Keep the delete clocks and markers. |
| Pack backfill, compaction and orphan packs                            | Hosted only. No private packs or queues. Inspect up to 300 local objects per pass. After one hour, remove unreferenced record, snapshot and chunk objects. Never infer manifest liveness from missing SQLite rows.                                                                |

Disconnect stops local sync and keeps the binding and pending edits. Sign-out revokes a session, not server data. `DELETE /sync/vaults/:vaultId` removes that vault's server registration and data, not local copies. **Removal is not a permanent tombstone.** An authorized copy can register the same vault again and upload pending edits. Disconnect other copies first if the vault must stay off the server. This does not override the separate reconciliation rules after a restore.

A missed document purge can take several passes. Until the saved purge cursor covers this delete, the server keeps the signed tombstone. A fresh clock still faces the replay check. A newer clock or an already-shed marker cannot bypass an unfinished purge: a connection-local SQLite trigger aborts the record batch with `INTERNAL_ERROR`. Retry after the next cleanup pass.

While a purge is pending, a new incremental update would be lost in the next pass. The private writer returns HTTP 500 `INTERNAL_ERROR` and rolls back the entire update request, including sibling writes, cursors and charges. Retry the unacknowledged edits. Exact retries alone still return the original sequences for free.

The purge commits its cursor, sequence floor and exact retry receipts together. After that commit, incremental updates can arrive before the record. A timer pass or restart must keep them. Snapshots still require recreation while a delete marker exists. A later delete has a higher cursor and needs its own purge.

Private SQLite stays at v39. Both triggers last only for the writer connection. Older servers can read the same rows but lack the write protection during a pending purge. Object cleanup uses the existing record, snapshot and chunk indexes for each candidate and checks the full object key. No new persistent schema or wire format is required. The version 1 vault deletion intent uses the existing object format. After interruption, restart this build before downgrading. Older builds do not finish an outstanding intent. The server discards it if SQLite rolled back, or finishes deleting the prefix before listening if SQLite committed.

**Permanent owner removal destroys every vault, credential and server signing key on this volume.** It does not erase other devices or backups. There is no private HTTP account deletion route.

1. Stop the service and automatic restarts. Keep `MEMRY_SYNC_ORIGIN` and `MEMRY_SYNC_DATA_DIR` set to the original values.
2. Run `memry-sync remove-owner` from the operator terminal. Verify the origin and instance ID.
3. Type `DELETE ` followed by that exact instance ID. If interrupted, repeat on the same volume.

The command replaces `instance.json` with a public retirement receipt before erasing the files. Old and new readers refuse to boot that identity. Do not remove the receipt or reuse this volume for setup.

## Scenario status

**Prototype** means the portable test host ran the shared routes with synthetic Cloud-style grants. It is not proof of the private protocol. **Pending** means no passing standalone scenario yet. The [frozen protocol](../../self-hosted/protocol.md) defines the required behavior and error codes. Presign is optional. A private 501 `STORAGE_PRESIGN_UNAVAILABLE` must use same-origin chunks.

| Scenario                                                            | Standalone status                                                                                                                                                                                                                                                            | Delivery gate       |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| Shared HTTP handlers, SQLite batches, and filesystem objects        | [Boot](https://github.com/memrynote/memry/issues/8575#issuecomment-8202707354), [SQLite](https://github.com/memrynote/memry/issues/8573#issuecomment-8201485424), and [objects](https://github.com/memrynote/memry/issues/8574#issuecomment-8201630491) have local coverage. | #8572–#8575         |
| `GET /auth/instance`, `POST /auth/operator`, and `GET /auth/access` | `access.test.ts` uses seeded sessions. `owner.test.ts` uses `memry-sync login` and the HTTPS driver to claim, restart, retry, register and read access.                                                                                                                      | #8575–#8577         |
| `POST /auth/devices`, `/auth/setup`, and `/auth/recovery-info`      | `owner.test.ts` verifies first setup and new devices. The Rust core recovers the key before registration. The driver decrypts a signed record after restart.                                                                                                                 | #8577, #8578, #8586 |
| Device linking, setup renewal, refresh, and revocation              | `standalone-linking.test.ts` checks enrolled devices over HTTPS: linking, renewal, refresh retries, logout and revocation without a socket.                                                                                                                                  | #8578               |
| Vaults, record changes, item pulls, and deletions                   | `standalone-records.test.ts` checks private and Worker vaults, record cursors, encrypted reads, deletions, restore and storage charges.                                                                                                                                      | #8579               |
| CRDT changes, snapshots, and offline convergence                    | `standalone-bodies.test.ts` uses seeded private devices over HTTP for offline edits, snapshots, restart, missing objects and recreation. Native bootstrap runs on the Worker.                                                                                                | #8580               |
| Attachment manifests and proxied chunks                             | `standalone-attachments.test.ts` and `standalone-attachment-recovery.test.ts` use seeded private devices. The socket test checks enrolled manifest and chunk reads after removal.                                                                                            | #8581               |
| `/sync/ws` and revocation of live connections                       | `standalone-socket.test.ts` checks enrolled live records, body hints, pairing, slow readers, renewal and removal. HTTP recovers missed changes after proxy refusal or [restart](https://github.com/memrynote/memry/issues/8582#issuecomment-8228908479).                     | #8582               |
| Optional packs and elevated bootstrap                               | Enrolled clients catch up on records without packs. Seeded private HTTP clients recover bodies without packs. Worker cases cover packs.                                                                                                                                      | #8579, #8580, #8583 |
| Scheduled retention and removal                                     | `standalone-retention.test.ts` covers local cleanup, interruption, accounting, revocation and same-owner re-registration. `standalone-pending-purge.test.ts` checks replacement writes across the five-vault cleanup limit.                                                  | #8583               |
| Packaged Compose, restore, upgrades, and official clients           | Pending. Local restart is not restore activation or a packaged operator image.                                                                                                                                                                                               | #8584, #8587–#8597  |

Keep fixture credentials and data local. A missing required private route fails the operation; do not mark it successful based on a prototype run or retry it against Cloud.
