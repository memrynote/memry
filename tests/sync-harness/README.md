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

## Scenario status

**Prototype** means the portable test host ran the shared routes with synthetic Cloud-style grants. It is not proof of the private protocol. **Pending** means no passing standalone scenario yet. The [frozen protocol](../../self-hosted/protocol.md) defines the required behavior and error codes.

| Scenario                                                             | Standalone status                                                                                                                                                                 | Delivery gate            |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| Shared HTTP handlers, SQLite batches, and filesystem objects         | Prototype. Durable boot, crash recovery, and storage contracts pending.                                                                                                           | #8572–#8575              |
| `GET /auth/instance`, `POST /auth/operator`, and `GET /auth/access`  | `access.test.ts` uses seeded sessions. `owner.test.ts` uses `memry-sync login` and the HTTPS driver to claim, restart, retry, register and read access.                           | #8575–#8577              |
| `POST /auth/devices`, `/auth/setup`, and `/auth/recovery-info`       | `owner.test.ts` verifies first setup and new devices. The Rust core recovers the key before registration. The driver decrypts a signed record after restart.                      | #8577, #8578, #8586      |
| Device linking, setup renewal, refresh, and revocation               | Signed renewal during first setup and recovery. Private linking, refresh and device revocation pending.                                                                           | #8578                    |
| Vaults, record changes, item pulls, and deletions                    | `standalone-records.test.ts` checks private and Worker vaults, record cursors, encrypted reads, deletions, restore and storage charges.                                           | #8579                    |
| CRDT changes, snapshots, and offline convergence                     | Prototype encrypted body update and native bootstrap. Private snapshots and offline convergence pending.                                                                          | #8580                    |
| Attachment manifests and proxied chunks                              | Prototype Docker round trip. Private filenames, resume, and range behavior pending. Presign is optional. A private 501 `STORAGE_PRESIGN_UNAVAILABLE` must use same-origin chunks. | #8581                    |
| `/sync/ws` and revocation of live connections                        | Pending. The portable host polls; it does not implement sockets. Live delivery is required for the finished product.                                                              | #8582                    |
| Optional packs and elevated bootstrap                                | #8579 checks pack-free record bootstrap and catch-up. The Worker cases cover packs. Private body and retention checks remain pending.                                             | #8579, #8580, #8583      |
| Retention, packaged Compose, restore, upgrades, and official clients | Pending. The prototype is not an operator image.                                                                                                                                  | #8583–#8584, #8586–#8597 |

Keep fixture credentials and data local. A missing required private route fails the operation; do not mark it successful based on a prototype run or retry it against Cloud.
