//! Filters provably self-authored refs out of a `GET /sync/changes` page so
//! multi-pass uploads never re-pull, re-verify, or re-decrypt their own pushes.

use std::collections::{HashMap, HashSet};

use rusqlite::{OptionalExtension as _, params};

use super::{PullError, PullLoop};
use crate::api::errors::StorageError;
use crate::sync::changes_page::ChangesPage;

type EchoEntry = (String, String, i64);
type CandidateGroup = (String, Vec<EchoEntry>);

/// Verified self-echoes for one `GET /sync/changes` page.
#[derive(Default)]
pub(super) struct SelfEchoPlan {
    /// Item ids safe to skip from both `page.inline` and `POST /sync/pull`.
    pub(super) skip_ids: HashSet<String>,
    /// `(item_type, item_id, server_cursor)` to stamp on local `sync_items`
    /// inside the page's commit transaction.
    pub(super) cursors: Vec<EchoEntry>,
}

impl PullLoop {
    /// Identifies refs on `page` that are 100% provably this device's own
    /// contiguous record pushes and still exist live and intact in local SQLite.
    ///
    /// Rules (all required for an id to be skipped):
    /// 1. `id` is not in `page.deleted` (tombstones are never skipped).
    /// 2. Every ref on `page` sharing `id` carries `(type, serverCursor)` and
    ///    matches a verified contiguous batch in [`Self::self_pushed`].
    /// 3. Every such `(type, id)` still exists in local `sync_items` with
    ///    `deleted_at IS NULL AND payload IS NOT NULL AND corrupt_at IS NULL`.
    pub(super) async fn plan_self_echoes(
        &self,
        page: &ChangesPage,
    ) -> Result<SelfEchoPlan, PullError> {
        let Some(tracker) = &self.self_pushed else {
            return Ok(SelfEchoPlan::default());
        };
        if page.refs.is_empty() || !tracker.has_ranges() {
            return Ok(SelfEchoPlan::default());
        }
        let deleted: HashSet<&str> = page.deleted.iter().map(String::as_str).collect();
        // Group refs by id because POST /sync/pull is untyped by id: if ANY
        // ref for an id is foreign or lacks a cursor, that id must be pulled.
        let mut by_id: HashMap<&str, Option<Vec<EchoEntry>>> = HashMap::new();
        for r in &page.refs {
            if deleted.contains(r.id.as_str()) {
                by_id.insert(r.id.as_str(), None);
                continue;
            }
            let matched = match (&r.item_type, r.server_cursor) {
                (Some(item_type), Some(cursor))
                    if tracker.is_self_echo(item_type, &r.id, cursor) =>
                {
                    Some((item_type.clone(), r.id.clone(), cursor))
                }
                _ => None,
            };
            match (by_id.entry(r.id.as_str()), matched) {
                (std::collections::hash_map::Entry::Occupied(mut e), Some(entry)) => {
                    if let Some(list) = e.get_mut() {
                        list.push(entry);
                    }
                }
                (std::collections::hash_map::Entry::Occupied(mut e), None) => {
                    e.insert(None);
                }
                (std::collections::hash_map::Entry::Vacant(e), Some(entry)) => {
                    e.insert(Some(vec![entry]));
                }
                (std::collections::hash_map::Entry::Vacant(e), None) => {
                    e.insert(None);
                }
            }
        }

        let candidates: Vec<CandidateGroup> = by_id
            .into_iter()
            .filter_map(|(id, entries)| entries.map(|list| (id.to_owned(), list)))
            .collect();
        if candidates.is_empty() {
            return Ok(SelfEchoPlan::default());
        }

        // Verify all candidates in ONE SQLite worker hop.
        // Never skip notes that reference attachments or a non-markdown own file
        // (`apply::feed` re-emits `AttachmentDownload` on identical skips, #2294),
        // nor `canvas` (`CanvasMirror::restore_images` restores missing images on
        // identical skips) or `inbox` (`attachments::Observer` notifies `inbox_due`
        // on applied inbox records including skips).
        let plan = self
            .db
            .call(move |conn| {
                let mut stmt = conn
                    .prepare_cached(
                        "SELECT item_type IN ('canvas', 'inbox')
                                OR (item_type = 'note'
                                    AND (
                                        (COALESCE(json_extract(payload, '$.fileType'), 'markdown') <> 'markdown'
                                         AND json_extract(payload, '$.attachmentId') IS NOT NULL)
                                        OR COALESCE(json_array_length(payload, '$.attachmentReferences'), 0) > 0
                                    ))
                           FROM sync_items
                          WHERE item_type = ?1 AND item_id = ?2
                            AND deleted_at IS NULL AND payload IS NOT NULL AND corrupt_at IS NULL",
                    )
                    .map_err(sqlite_failed)?;
                let mut skip_ids = HashSet::with_capacity(candidates.len());
                let mut cursors = Vec::with_capacity(candidates.len());
                for (id, entries) in candidates {
                    let mut all_skippable = true;
                    for (item_type, item_id, _) in &entries {
                        let row: Option<bool> = stmt
                            .query_row(params![item_type, item_id], |r| r.get(0))
                            .optional()
                            .map_err(sqlite_failed)?;
                        if !matches!(row, Some(false)) {
                            all_skippable = false;
                            break;
                        }
                    }
                    if all_skippable {
                        skip_ids.insert(id);
                        cursors.extend(entries);
                    }
                }
                Ok(SelfEchoPlan { skip_ids, cursors })
            })
            .await?;
        Ok(plan)
    }

    /// Updates [`Self::self_pushed`] after a feed page finishes committing.
    pub(super) fn note_page_committed(&self, report: &super::PullReport) {
        let Some(tracker) = &self.self_pushed else {
            return;
        };
        if report.refused {
            tracker.reset();
        } else if let Some(cur) = report.cursor.as_deref().and_then(|s| s.parse::<i64>().ok()) {
            if report.has_more {
                tracker.evict_through(cur);
            } else {
                tracker.note_pull_head(cur);
            }
        }
    }
}

fn sqlite_failed(error: rusqlite::Error) -> StorageError {
    StorageError::Failed {
        what: error.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use crate::api::errors::TransportError;
    use crate::protocol::envelope::{EnvelopeError, RecordEnvelope};
    use crate::protocol::http::{ClientIdentity, HttpClient};
    use crate::protocol::types::Declaration;
    use crate::seams::transport::{
        HttpRequest, HttpResponse, SocketHandle, SocketListener, SocketRequest, Transport,
    };
    use crate::storage::{open_data, test_support::temp_dir};
    use crate::sync::changes_page::{ChangeRef, ChangesPage};
    use crate::sync::pull::{PullLoop, RecordCipher};
    use crate::sync::self_pushed::SelfPushedCursors;

    use super::*;

    struct UnusedTransport;
    struct UnusedCipher;

    impl RecordCipher for UnusedCipher {
        fn open(&self, _envelope: &RecordEnvelope) -> Result<Vec<u8>, EnvelopeError> {
            unreachable!("plan_self_echoes decrypts nothing")
        }
    }

    #[async_trait::async_trait]
    impl Transport for UnusedTransport {
        async fn send(&self, _req: HttpRequest) -> Result<HttpResponse, TransportError> {
            unreachable!("plan_self_echoes makes no HTTP requests")
        }

        fn open_socket(
            &self,
            _req: SocketRequest,
            _listener: Arc<dyn SocketListener>,
        ) -> Result<Arc<dyn SocketHandle>, TransportError> {
            unreachable!("no sockets")
        }
    }

    #[tokio::test]
    async fn skips_plain_notes_but_never_skips_canvas_inbox_or_notes_with_attachments() {
        let dir = temp_dir("self-echo-filter");
        let db = open_data(&dir.path().join("data.db")).expect("open data.db");
        db.call_blocking(|conn| {
            let rows = [
                (
                    "note",
                    "n-plain",
                    r#"{"title":"Plain","fileType":"markdown"}"#,
                ),
                (
                    "note",
                    "n-ref",
                    r#"{"title":"Embed","fileType":"markdown","attachmentReferences":["att-1"]}"#,
                ),
                (
                    "note",
                    "n-pdf",
                    r#"{"title":"Scan","fileType":"pdf","attachmentId":"att-2"}"#,
                ),
                ("canvas", "c-1", r#"{"title":"Board"}"#),
                ("inbox", "i-1", r#"{"title":"Clip"}"#),
            ];
            for (item_type, item_id, payload) in rows {
                conn.execute(
                    "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at)
                     VALUES (?1, ?2, ?3, 'full', 1)",
                    params![item_type, item_id, payload],
                )
                .map_err(sqlite_failed)?;
            }
            Ok(())
        })
        .expect("seed sync_items");

        let tracker = Arc::new(SelfPushedCursors::default());
        tracker.note_pull_head(0);
        let accepted: HashSet<(String, String)> = [
            ("note", "n-plain"),
            ("note", "n-ref"),
            ("note", "n-pdf"),
            ("canvas", "c-1"),
            ("inbox", "i-1"),
        ]
        .into_iter()
        .map(|(t, id)| (t.to_owned(), id.to_owned()))
        .collect();
        tracker.note_record_push(5, 5, accepted);

        let http = Arc::new(HttpClient::new(
            Arc::new(UnusedTransport),
            "https://sync.example",
            ClientIdentity::new("desktop", "1.0.0").expect("identity"),
        ));
        let pull = PullLoop::new(http, db, Declaration::subscribed(), Arc::new(UnusedCipher))
            .with_self_pushed(tracker);
        let page = ChangesPage {
            refs: vec![
                ChangeRef {
                    id: "n-plain".into(),
                    item_type: Some("note".into()),
                    server_cursor: Some(1),
                },
                ChangeRef {
                    id: "n-ref".into(),
                    item_type: Some("note".into()),
                    server_cursor: Some(2),
                },
                ChangeRef {
                    id: "n-pdf".into(),
                    item_type: Some("note".into()),
                    server_cursor: Some(3),
                },
                ChangeRef {
                    id: "c-1".into(),
                    item_type: Some("canvas".into()),
                    server_cursor: Some(4),
                },
                ChangeRef {
                    id: "i-1".into(),
                    item_type: Some("inbox".into()),
                    server_cursor: Some(5),
                },
            ],
            ref_ids: vec![
                "n-plain".into(),
                "n-ref".into(),
                "n-pdf".into(),
                "c-1".into(),
                "i-1".into(),
            ],
            deleted: Vec::new(),
            has_more: false,
            next_cursor: Some("5".into()),
            inline: Vec::new(),
            note_bodies: None,
        };

        let plan = pull.plan_self_echoes(&page).await.expect("plan");
        assert!(plan.skip_ids.contains("n-plain"));
        assert!(!plan.skip_ids.contains("n-ref"));
        assert!(!plan.skip_ids.contains("n-pdf"));
        assert!(!plan.skip_ids.contains("c-1"));
        assert!(!plan.skip_ids.contains("i-1"));
        assert_eq!(plan.cursors, vec![("note".into(), "n-plain".into(), 1)]);
    }
}
