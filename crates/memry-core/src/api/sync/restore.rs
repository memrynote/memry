//! Recovery is pull-only. The old generation remains in force, with a durable hold,
//! until the attachment publications, inventory, record feed and body logs all agree.
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use rusqlite::Connection;
use serde::Deserialize;
use zeroize::Zeroizing;

use super::{
    BodyPull, DirectorySigners, PullLoop, StorageError, SyncError, VaultSync, attachment_error,
    now_ms, pass_gate,
};
use crate::api::errors::ApiError;
use crate::crdt::{Document, update_log};
use crate::crypto::keys;
use crate::protocol::attachment_manifest::AttachmentManifest;
use crate::protocol::{account, attachments};
use crate::storage::nested_tx;
use crate::sync::account_binding::{self, Target, VaultEligibility, refused};
use crate::sync::clock::{self, ClockOrder, VectorClock};
use crate::sync::first_sync::META_FIRST_SYNC_COMPLETED;
use crate::sync::first_sync_store::write_meta;
use crate::sync::pack_bootstrap::body_plan::{BodyCheck, ServerSnapshot};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Inventory {
    items: Vec<Item>,
    next_cursor: Option<i64>,
}

type RecordCursors = HashMap<(String, String), i64>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Item {
    server_cursor: i64,
    id: String,
    #[serde(rename = "type")]
    kind: String,
}

fn failed(error: rusqlite::Error) -> StorageError {
    StorageError::Failed {
        what: error.to_string(),
    }
}

fn divergent() -> StorageError {
    refused(
        "The restored server's history is incomplete. Sync is paused; local edits are retained.",
    )
}

fn document_ids(conn: &Connection) -> Result<HashSet<String>, StorageError> {
    let mut stmt = conn.prepare(
        "SELECT item_id FROM sync_items WHERE item_type IN ('note','journal') AND deleted_at IS NULL"
    ).map_err(failed)?;
    stmt.query_map([], |row| row.get(0))
        .map_err(failed)?
        .collect::<Result<_, _>>()
        .map_err(failed)
}

type RecordClocks = HashMap<(String, String), VectorClock>;

fn required_clocks(
    conn: &Connection,
    inventory: &RecordCursors,
) -> Result<RecordClocks, StorageError> {
    let mut required = RecordClocks::new();
    let mut stmt = conn
        .prepare(
            "SELECT item_type,item_id,server_cursor,clock,deleted_at IS NOT NULL,
                EXISTS(SELECT 1 FROM outbox o WHERE o.item_type=s.item_type
                       AND o.item_id=s.item_id AND op <> 'crdt-update')
         FROM sync_items s",
        )
        .map_err(failed)?;
    let mut rows = stmt.query([]).map_err(failed)?;
    while let Some(row) = rows.next().map_err(failed)? {
        let key = (
            row.get::<_, String>(0).map_err(failed)?,
            row.get::<_, String>(1).map_err(failed)?,
        );
        let previous: Option<i64> = row.get(2).map_err(failed)?;
        let clock: Option<String> = row.get(3).map_err(failed)?;
        let deleted: bool = row.get(4).map_err(failed)?;
        let pending: bool = row.get(5).map_err(failed)?;
        if let Some(cursor) = previous
            && inventory.get(&key).is_some_and(|now| *now < cursor)
        {
            return Err(divergent());
        }
        // A queued edit may have advanced the local clock beyond what the server accepted.
        if !pending && let Some(clock) = clock {
            let ticks: VectorClock = serde_json::from_str(&clock).map_err(|_| divergent())?;
            if !ticks.is_empty() {
                required.insert(key, ticks);
                continue;
            }
        }
        if previous.is_some() && !deleted && !inventory.contains_key(&key) {
            return Err(divergent());
        }
    }
    let mut stmt = conn
        .prepare("SELECT key,value FROM meta WHERE key GLOB ?1")
        .map_err(failed)?;
    let mut rows = stmt
        .query([format!("{}*", account_binding::history::ACK)])
        .map_err(failed)?;
    while let Some(row) = rows.next().map_err(failed)? {
        let key: String = row.get(0).map_err(failed)?;
        let (kind, id) = key
            .strip_prefix(account_binding::history::ACK)
            .and_then(|s| s.split_once(':'))
            .ok_or_else(divergent)?;
        let value: String = row.get(1).map_err(failed)?;
        let ticks: VectorClock = serde_json::from_str(&value).map_err(|_| divergent())?;
        let prior = required
            .entry((kind.to_owned(), id.to_owned()))
            .or_default();
        *prior = clock::merge(prior, &ticks);
    }
    Ok(required)
}

fn verify_positions(
    conn: &Connection,
    bodies: &HashMap<String, BodyCheck>,
) -> Result<(), StorageError> {
    let live = document_ids(conn)?;
    let mut stmt = conn.prepare(
                    "SELECT substr(scope,6),cursor FROM sync_cursors WHERE scope GLOB 'crdt:*'
                     UNION ALL SELECT substr(scope,14),cursor FROM sync_cursors WHERE scope GLOB 'restore:crdt:*'
                     UNION ALL SELECT doc_id,CAST(last_seq AS TEXT) FROM yjs_snapshots WHERE server_revision IS NOT NULL"
                ).map_err(failed)?;
    let mut rows = stmt.query([]).map_err(failed)?;
    while let Some(row) = rows.next().map_err(failed)? {
        let id: String = row.get(0).map_err(failed)?;
        if !live.contains(&id) {
            continue;
        }
        let known = row
            .get::<_, String>(1)
            .map_err(failed)?
            .parse::<i64>()
            .map_err(|_| divergent())?;
        let Some(check) = bodies.get(&id) else {
            if known == 0 {
                continue;
            }
            return Err(divergent());
        };
        let snapshot = match &check.snapshot {
            ServerSnapshot::Some { sequence_num, .. } => *sequence_num,
            ServerSnapshot::None => 0,
            ServerSnapshot::Unknown => return Err(divergent()),
        };
        if known > snapshot.max(check.max_sequence_num.ok_or_else(divergent)?) {
            return Err(divergent());
        }
    }

    Ok(())
}

impl VaultSync {
    async fn verify_publications(&self) -> Result<(), SyncError> {
        // A live reference requires a published manifest even before its record is pushed.
        // A queued local upload has a cache row but no reference yet.
        let required = self.db.call_blocking(|conn| {
            let mut stmt = conn.prepare(
                "WITH live(id) AS (
                    SELECT ref.value FROM notes n, json_each(n.attachment_references) ref
                    WHERE n.deleted_at IS NULL
                    UNION SELECT attachment_id FROM notes WHERE deleted_at IS NULL
                    UNION SELECT attachment_id FROM inbox_view WHERE deleted_at IS NULL AND filed_at IS NULL
                )
                SELECT live.id, a.manifest FROM live LEFT JOIN attachments a ON a.attachment_id = live.id
                WHERE live.id <> ''",
            ).map_err(failed)?;
            stmt.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?)))
                .map_err(failed)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(failed)
        })?;
        if required.is_empty() {
            return Ok(());
        }
        let http = self.session.http();
        let master = Zeroizing::new(self.session.master_key()?.ok_or(SyncError::Locked)?);
        let key = keys::derive_vault_key(&master)?;
        let signers = DirectorySigners(account::device_directory(&http).await?);
        for group in required.chunks(attachments::MANIFEST_BATCH_CAP) {
            let ids = group.iter().map(|(id, _)| id.clone()).collect::<Vec<_>>();
            let batch = attachments::fetch_manifests_batch(&http, &self.vault_id, &ids)
                .await
                .map_err(attachment_error)?;
            for (id, cached) in group {
                let (manifest, _) = match &batch {
                    Some(found) => {
                        let envelope = found.get(id).ok_or_else(divergent)?;
                        attachments::open_manifest(envelope, id, &key, &signers)
                    }
                    None => {
                        attachments::fetch_manifest(&http, &self.vault_id, id, &key, &signers).await
                    }
                }
                .map_err(|error| match error {
                    attachments::AttachmentError::Api(ApiError::Status { status: 404, .. }) => {
                        divergent().into()
                    }
                    other => attachment_error(other),
                })?;
                if let Some(json) = cached
                    && serde_json::from_str::<AttachmentManifest>(json).map_err(|_| divergent())?
                        != manifest
                {
                    return Err(divergent().into());
                }
            }
        }
        Ok(())
    }

    async fn inventory(&self, pull: &PullLoop) -> Result<RecordCursors, SyncError> {
        let mut keys = RecordCursors::new();
        let mut cursor = 0;
        for _ in 0..10_000 {
            let path = format!("/sync/manifest?limit=1000&cursor={cursor}");
            let page: Inventory = self
                .session
                .http()
                .send_json(pull.request("GET", &path))
                .await?;
            for item in page.items {
                if item.id.is_empty() || item.kind.is_empty() {
                    return Err(divergent().into());
                }
                keys.insert((item.kind, item.id), item.server_cursor);
            }
            match page.next_cursor {
                None => return Ok(keys),
                Some(next) if next > cursor => cursor = next,
                _ => return Err(divergent().into()),
            }
        }
        Err(divergent().into())
    }

    async fn verify_records(
        &self,
        pull: &PullLoop,
        inventory: &RecordCursors,
    ) -> Result<(), SyncError> {
        let mut required = self.db.read_blocking(|conn| {
            let tx = nested_tx::begin_read(conn).map_err(failed)?;
            required_clocks(&tx, inventory)
        })?;
        let ids = required
            .keys()
            .map(|(_, id)| id.clone())
            .collect::<Vec<_>>();
        for chunk in ids.chunks(100) {
            let mut response = pull.fetch_bodies(chunk).await?;
            let records = PullLoop::pulled_items(&mut response).ok_or_else(divergent)?;
            let markers = response["purgedTombstones"]
                .as_array()
                .into_iter()
                .flatten();
            for item in records.iter().chain(markers) {
                let kind = item["type"].as_str().ok_or_else(divergent)?;
                let id = item["id"].as_str().ok_or_else(divergent)?;
                if let Some(expected) = required.remove(&(kind.to_owned(), id.to_owned())) {
                    let observed: VectorClock =
                        serde_json::from_value(item["clock"].clone()).map_err(|_| divergent())?;
                    if !matches!(
                        clock::compare(&observed, &expected),
                        ClockOrder::Equal | ClockOrder::After
                    ) {
                        return Err(divergent().into());
                    }
                }
            }
        }
        if !required.is_empty() {
            return Err(divergent().into());
        }
        Ok(())
    }

    // An author's last accepted append is not necessarily in its pull cursor.
    // Replaying its log must add nothing to the server body plus still-queued edits.
    async fn verify_bodies(
        &self,
        bodies: &BodyPull,
        checks: &HashMap<String, BodyCheck>,
    ) -> Result<(), SyncError> {
        let live = self.db.read_blocking(document_ids)?;
        for id in live {
            let (plan, pending) = self.db.read_blocking(|conn| {
                let tx = nested_tx::begin_read(conn).map_err(failed)?;
                let plan = update_log::load_plan(&tx, &id).map_err(|_| divergent())?;
                let mut stmt = tx.prepare(
                    "SELECT payload FROM outbox WHERE op='crdt-update' AND item_id=?1 ORDER BY id"
                ).map_err(failed)?;
                let pending = stmt
                    .query_map([&id], |row| row.get::<_, Vec<u8>>(0))
                    .map_err(failed)?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(failed)?;
                Ok((plan, pending))
            })?;
            if plan.is_empty() {
                continue;
            }
            let mut updates = if checks.contains_key(&id) {
                bodies
                    .read_server_body(&id, &mut 0)
                    .await?
                    .ok_or_else(divergent)?
            } else {
                Vec::new()
            };
            updates.extend(pending);
            let doc =
                Document::open_unshared(&id, 0, Arc::new(|_, _| {})).map_err(|_| divergent())?;
            doc.apply_durable_updates(updates.iter().map(Vec::as_slice))
                .map_err(|_| divergent())?;
            if doc.has_missing_updates().map_err(|_| divergent())? {
                return Err(divergent().into());
            }
            for update in plan.blobs() {
                if doc
                    .apply_durable_update_changed(update)
                    .map_err(|_| divergent())?
                {
                    return Err(divergent().into());
                }
            }
        }
        Ok(())
    }

    fn restart_progress(&self, bodies: &HashMap<String, BodyCheck>) -> Result<(), StorageError> {
        // A later activation must still prove the original body positions
        // if this pull stops after the cursors have been reset.
        const RESTART_PROGRESS: &str = "
            INSERT OR IGNORE INTO sync_cursors(scope,cursor,revision,updated_at)
            SELECT 'restore:'||scope,cursor,revision,updated_at FROM sync_cursors WHERE scope GLOB 'crdt:*';
            DELETE FROM sync_cursors WHERE scope NOT GLOB 'restore:crdt:*';
            DELETE FROM meta WHERE key GLOB 'first_sync.*' OR key IN
            ('sync.record_declaration','sync.cursor_skip_repair','sync.manifest_watermark');";
        self.db.call_blocking(|conn| {
            let tx = nested_tx::begin(conn).map_err(failed)?;
            verify_positions(&tx, bodies)?;
            tx.execute_batch(RESTART_PROGRESS).map_err(failed)?;
            tx.commit().map_err(failed)
        })
    }

    pub(crate) async fn reconcile_restored_server(&self) -> Result<(), SyncError> {
        let _gate = pass_gate(&self.directory).lock_owned().await;
        let target = Target::for_session(&self.session, &self.vault_id)?;
        let Target::Private(want) = &target else {
            return Err(divergent().into());
        };
        let held = self.db.call_blocking(|conn| {
            let tx = nested_tx::begin(conn).map_err(failed)?;
            if account_binding::decide(&tx, &target, &self.vault_id, &self.db)?
                != VaultEligibility::ReconciliationRequired
            {
                return Err(divergent());
            }
            let mut binding = account_binding::private(&tx)?.ok_or_else(divergent)?;
            if binding.generation == want.generation {
                return Err(divergent());
            }
            binding.reconciling = Some(want.generation.clone());
            binding.save(&tx)?;
            tx.commit().map_err(failed)?;
            Ok(binding)
        })?;
        if !self
            .session
            .vaults()
            .await?
            .iter()
            .any(|row| row.id == self.vault_id)
        {
            return Err(divergent().into());
        }
        self.verify_publications().await?;
        let cipher = self.cipher().await?;
        let http = self.session.http();
        let pull = PullLoop::new(
            Arc::clone(&http),
            self.db.clone(),
            self.declaration.clone(),
            cipher.clone(),
        )
        .with_vault(&self.vault_id)
        .with_clock_device(&self.session.device_id()?)
        .with_at_rest_key(self.at_rest.clone());
        let bodies = BodyPull::new(http, self.db.clone(), self.declaration.clone(), cipher)
            .with_vault(&self.vault_id);
        let inventory = self.inventory(&pull).await?;
        self.verify_records(&pull, &inventory).await?;
        let checks = bodies
            .read_body_manifest(&mut 0)
            .await?
            .map_err(|_| divergent())?;
        self.verify_bodies(&bodies, &checks).await?;
        self.restart_progress(&checks)?;
        // A resumed upload belongs to the old server generation. Keep the bytes for recovery,
        // but do not offer the old upload session to the restored server.
        let directory = std::path::Path::new(&self.directory);
        for name in ["upload-resume", "images/.partial", "pack-spill"] {
            let path = directory.join(name);
            let retired = path.with_file_name(format!(
                "{}.retired-{}",
                path.file_name().unwrap().to_string_lossy(),
                want.generation
            ));
            match std::fs::rename(path, retired) {
                Ok(()) => (),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
                Err(error) => {
                    return Err(StorageError::Failed {
                        what: format!("Cannot retire previous sync checkpoints: {error}"),
                    }
                    .into());
                }
            }
        }
        let ids: Vec<_> = inventory.into_keys().map(|(_, id)| id).collect();
        for chunk in ids.chunks(100) {
            let report = pull.fetch_ids(chunk).await?;
            if report.refused
                || report.corrupt != 0
                || report.dropped_pages != 0
                || report.uncovered != 0
            {
                return Err(divergent().into());
            }
        }
        let report = pull.run(10_000).await?;
        if report.has_more || report.refused || report.corrupt != 0 || report.dropped_pages != 0 {
            return Err(divergent().into());
        }
        let live = self.db.call_blocking(|conn| document_ids(conn))?;
        let documents = live
            .into_iter()
            .filter(|id| checks.contains_key(id))
            .collect::<Vec<_>>();
        let report = bodies.pull_documents(&documents).await?;
        if !report.stopped.is_empty() || !report.incomplete.is_empty() {
            return Err(divergent().into());
        }
        if !matches!(Target::for_session(&self.session, &self.vault_id)?, Target::Private(ref current) if current == want)
        {
            return Err(divergent().into());
        }
        self.db.call_blocking(|conn| {
            let tx = nested_tx::begin(conn).map_err(failed)?;
            if account_binding::private(&tx)?.as_ref() != Some(&held) {
                return Err(divergent());
            }
            write_meta(&tx, META_FIRST_SYNC_COMPLETED, &now_ms().to_string())?;
            tx.execute(
                "DELETE FROM sync_cursors WHERE scope GLOB 'restore:crdt:*'",
                [],
            )
            .map_err(failed)?;
            want.save(&tx)?;
            tx.commit().map_err(failed)
        })?;
        Ok(())
    }
}
