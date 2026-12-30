//! Recovery is pull-only. The old generation remains in force, with a durable hold,
//! until the inventory, record feed and body logs all agree.
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use rusqlite::Connection;
use serde::Deserialize;

use super::{BodyPull, PullLoop, StorageError, SyncError, VaultSync, now_ms, pass_gate};
use crate::storage::nested_tx;
use crate::sync::account_binding::{self, Target, VaultEligibility, refused};
use crate::sync::first_sync::META_FIRST_SYNC_COMPLETED;
use crate::sync::first_sync_store::write_meta;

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

impl VaultSync {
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

    fn restart_progress(
        &self,
        inventory: &RecordCursors,
        bodies: &HashSet<String>,
    ) -> Result<(), StorageError> {
        self.db.call_blocking(|conn| {
            let tx = nested_tx::begin(conn).map_err(failed)?;
            {
                let mut stmt = tx
                    .prepare(
                        "SELECT item_type, item_id, server_cursor FROM sync_items
                         WHERE deleted_at IS NULL AND (server_cursor IS NOT NULL OR signer_device_id IS NOT NULL)",
                    )
                    .map_err(failed)?;
                let rows = stmt
                    .query_map([], |row| Ok(((row.get(0)?, row.get(1)?), row.get::<_, Option<i64>>(2)?)))
                    .map_err(failed)?;
                for row in rows {
                    let (key, previous) = row.map_err(failed)?;
                    let restored = inventory.get(&key).ok_or_else(divergent)?;
                    if previous.is_some_and(|cursor| cursor > *restored) {
                        return Err(divergent());
                    }
                }
                let live = document_ids(&tx)?;
                let mut stmt = tx
                    .prepare(
                        "SELECT substr(scope, 6) FROM sync_cursors WHERE scope GLOB 'crdt:*'
                     UNION SELECT doc_id FROM yjs_snapshots WHERE server_revision IS NOT NULL",
                    )
                    .map_err(failed)?;
                for row in stmt
                    .query_map([], |row| row.get::<_, String>(0))
                    .map_err(failed)?
                {
                    let id = row.map_err(failed)?;
                    if live.contains(&id) && !bodies.contains(&id) {
                        return Err(divergent());
                    }
                }
            }
            tx.execute_batch(
                "DELETE FROM sync_cursors;
                 DELETE FROM meta WHERE key GLOB 'first_sync.*' OR key IN
                 ('sync.record_declaration','sync.cursor_skip_repair','sync.manifest_watermark');",
            )
            .map_err(failed)?;
            tx.commit().map_err(failed)
        })
    }

    pub(crate) async fn reconcile_restored_server(&self) -> Result<(), SyncError> {
        let _gate = pass_gate(&self.vault_id).lock_owned().await;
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
            if binding.generation == want.generation
                || binding
                    .reconciling
                    .as_ref()
                    .is_some_and(|g| g != &want.generation)
            {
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
        let body_ids = bodies.server_body_ids().await?.ok_or_else(divergent)?;
        self.restart_progress(&inventory, &body_ids)?;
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
        let documents = live.intersection(&body_ids).cloned().collect::<Vec<_>>();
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
            want.save(&tx)?;
            tx.commit().map_err(failed)
        })?;
        Ok(())
    }
}
