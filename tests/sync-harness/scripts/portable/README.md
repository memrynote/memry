# Portable sync proof

Run the attachment test from the repository root with Node 24, pnpm, the pinned Rust toolchain and a local Linux Docker engine. Docker must be able to mount the host temporary directory.

```sh
pnpm install --frozen-lockfile
docker pull node:24-bookworm-slim
cd crates
cargo test -p memry-desktop --features harness --test attachments_harness -- \
  --ignored --exact fresh::portable_sync_survives_container_recreation --nocapture
```

Require one passing test, two different container IDs, and two matches for the note body and file bytes. Zero tests is not a pass. The default Worker suite does not require Docker.

The Rust test starts `serve.ts` over a private pipe. The driver builds a disposable image from the bundled HTTP host only. It applies the existing D1 migrations to a new SQLite file, seeds one synthetic account with an entitlement and two signing identities, and signs short-lived access tokens. The run needs no external account service, OTP or Cloud bindings. The driver keeps the client secrets outside the image. Only the public verifier, SQLite and object files live on the private bind mount. Docker publishes a random port on 127.0.0.1.

Device A writes a paragraph and uploads a file note through the desktop transport. A goes away. Device B opens an empty vault, pulls and verifies the decrypted body, Markdown file and attachment bytes. The driver stops and removes the container, reports the remaining rows and files, then runs the same image on the same mount without seeding again. B uses the same identity with another empty vault. Closing the pipe removes the container, image and temporary directory.

## What runs unchanged

| Path under `apps/sync-server/src`                                                         | Required behavior                                                                                                                                                                                                                                                                                                          |
| ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `routes/auth.ts`, `middleware/auth.ts`, `client-gate.ts`, `paid-sync.ts`, `sync-types.ts` | Verify the JWT and active device, resolve signer keys through `GET /auth/devices`, enforce client policy, entitlement, vault scope and declared types. The Cloud quota SQL also checks the entitlement.                                                                                                                    |
| `routes/sync.ts`, `services/sync.ts`, `cursor.ts`, `record-upsert.ts`                     | Verify signed envelopes and clocks, reserve quota, put immutable `items-v3` ciphertext, then commit the cursor reservation, conditional metadata writes and pack dirty mark in one batch. A rejected write needs its quota refund. Pull resolves objects by stored key.                                                    |
| `services/crdt.ts`, `crdt-updates-batch.ts`, `change-feed.ts`                             | Deduplicate encrypted updates by hash. Commit sequence, update BLOB and cursor together. Read record, update and snapshot rows in one transaction before advancing the page cursor. Separate reads can skip a concurrent commit. Snapshot bytes use immutable objects.                                                     |
| `routes/blob.ts`, `services/blob.ts`                                                      | Initiate reserves storage and creates a session. A proxied PUT writes a ciphertext chunk by hash, updates its reference count and appends the session index. Completion validates the chunks, stores the encrypted manifest and removes the session. The client fetches the manifest and chunks without presigned R2 URLs. |

## What to replace

Keep the Rust comparison and the subprocess bootstrap for step 03. Replace the fixture host as the standalone target lands. This is not an operator image.

- **HTTP.** Bundle the Hono routes, not `index.ts`. Node supplies Fetch, streams, Web Crypto and base64. The Worker entry point owns Cloud secrets, body limits, CORS, scheduled events, queues and Durable Object exports. A production host needs its own limits, trusted origin, configuration and shutdown policy.
- **Storage.** `sqlite.ts` implements only the prepared statements, binds, results and synchronous transactions used here. Files use hashed keys, temporary writes and rename for buffered put, head and get. Production needs versioned migrations, concurrent reads and rollback tests, durable rename, streaming, ranges, conditional writes, list and deletion, crash recovery and orphan cleanup. The current upload session stores the supplied filename. Resolve that privacy gap before shipping.
- **Access.** Replace the fixture grant with owner authorization at both middleware and quota checks. Replace test signing with enrollment, device login, linking, renewal and revocation. The proof uses the existing desktop test master key. It does not test recovery.
- **Background work.** The prototype drains `waitUntil` promises, counts rate windows in SQLite and serves no socket subscribers. Replace `RateLimiter`, `LinkingSession` and `UserSyncState` at their owners, including alarms, WebSocket upgrades, broadcasts and revocation. Keep notification failure separate from HTTP commit. Cron retention and pack queues need local scheduling or explicit omission of optional acceleration.

A Worker runtime would retain its globals but still need D1, R2, Durable Object storage, alarms and queue delivery. Hosting the routes directly keeps the sync rules and removes that runtime dependency. This proof does not establish production durability, upgrades, enrollment, or live delivery.
