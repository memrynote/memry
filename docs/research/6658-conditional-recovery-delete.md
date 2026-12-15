# Conditional delete for repair recovery

Design for the server prerequisite of [#6658](https://github.com/memrynote/memry/issues/6658). It covers notes and journal days only. The client change remains in draft [#7640](https://github.com/memrynote/memry/pull/7640). This draft does not change or deploy the server.

## Check the exact record at commit

A repaired client can fetch an old copy and prepare its original offline delete. A peer can then delete and recreate the record while that push waits on R2. Today the server reads the version before the R2 write and later replaces the row without checking the version again (`apps/sync-server/src/services/sync.ts:781–808`, `:883–946`). A local route test reproduced the old delete replacing the recreation.

Add a dedicated authenticated `POST /sync/recovery-delete` route for one item. Require an ordinary signed `note` or `journal` tombstone and the exact signature of the verified live record returned by the existing by-ID pull. The client must establish that the live copy predates its original delete. It must not mint a new delete clock from the fetched copy. An opaque signature identifies the exact envelope without exposing content or extending the existing pull response.

Use the same vault authorization, rate limit, signature validation, clock checks, and storage limits as record push. Find the matching live row by authenticated user, vault, type, and ID. Use its `server_cursor` as the commit version, not `version`, which concurrent writes can share. The update must match that cursor, the expected signature, and the live state in the same SQL statement that publishes the tombstone. Never insert a row if the target is missing. Rechecking before the R2 upload is only an optimization, not the condition that makes the delete safe.

A zero-row update is a conflict, not an accepted push. Do not broadcast or publish a change for it. Apply old-blob cleanup and storage shrink only after a successful update. On a rejected update, refund the unused reservation and do not delete any referenced blob, including a candidate shared with an identical retry. Keep normal cursor allocation and commit ordering. Successful tombstones use the existing feed and envelope.

## Compatibility and migration

- Old clients continue to use `POST /sync/push`. Its request shape and behavior do not change. A new optional field on that route would be unsafe: an older server could ignore the field and delete unconditionally.
- The new route has no legacy alias or fallback to `/sync/push`. An old server does not handle it. An unsupported route, invalid response, or uncertain result keeps the intent queued. Only the dedicated response for a committed tombstone acknowledges that push. After conflict or lost acknowledgement, resolve through a fresh verified lookup without retargeting the intent to a recreation.
- No D1 migration, data backfill, new encryption format, or vault change. The commit uses existing row columns and the existing tombstone format. The server can ship first with no old-client behavior change. A server rollback makes recovery hold again. No deploy is part of this PR.
- Update the record sync protocol chapter and applicable contract tests with the implementation. The design draft does not yet change the protocol.

## Proof required before review

Drive the signed HTTP route against local D1 and R2. Verify success for the same live version. Pause the recovery between lookup and commit with the storage adapter, commit a peer delete and recreation, then resume the recovery. The recreation must remain live and pullable. The rejected recovery must emit no change, keep the live blob readable, and leave storage accounting correct. Exercise a wrong expected signature, absent and already deleted rows, cross-vault isolation, invalid signature, and malformed or unsupported requests.

Run an old push request unchanged against the new adapter. Run the dedicated request against the pre-change Worker, assert the request does not mutate the live row, and pin the client hold and no-fallback behavior in #7640. Use the local real-Worker sync harness for the compatibility round trip. Add no production data checks.

## Deferred project recovery

Serial M03b remains separate. An offline task move can be lost with its source row while the project delete survives. The server still has the task under the old project, so a project tombstone can cause orphan repair to delete it. See `crates/memry-core/tests/sync_repair_queued_delete.rs:417–484`, `crates/memry-core/src/sync/outbox/claim.rs:40–46`, and `crates/memry-core/src/sync/hardening/orphans.rs:202–235`. An atomic project version check would not establish task dependency coverage.
