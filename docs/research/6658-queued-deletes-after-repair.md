# Queued deletes after database repair

Design for [#6658](https://github.com/memrynote/memry/issues/6658). Scope: notes, journal days, and projects. Task behavior stays unchanged.

An offline delete can survive a `data.db` repair in the outbox even when repair loses its `sync_items` row. The next push retires that rowless delete for these three types. The following pull can then restore the copy the user deleted.

## Recovery decisions

Use the existing held-delete and by-ID lookup path in `crates/memry-core/src/sync/push/tombstone_intent.rs`. Do not retire an outbox entry merely because its local row is missing.

- Send an ordinary tombstone only when existing evidence identifies the fetched copy as the one the queued delete targets. Do not use a matching ID alone as proof after a recreation. Keep the normal project deletion checks.
- Preserve a proven newer recreation. A stale delete must not replace it, including when it arrives while a recovery lookup is in flight.
- Retire an intent as already satisfied only when a complete lookup proves the server no longer has a live copy. A failed or incomplete lookup, missing payload, or unverified record is not proof. Keep the intent when the result is ambiguous.

Electron uses the queued payload for deletes rather than rebuilding them from a local row (`apps/desktop/src/main/sync/engine/push-coordinator.ts:880`). The Rust design preserves that intent without introducing a SQLite, vault, or wire format change. The implementation must establish what evidence existing records retain before deciding when a tombstone is safe.

## Proof before review

For each type, drive an offline delete, repair with the outbox entry intact and its row gone, then push and pull through the real adapters. Verify that the old copy does not return, that a newer recreation survives on both devices, and that an incomplete lookup neither retires the intent nor sends a tombstone. Show the regression fail before the production change and pass after it.
