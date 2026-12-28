//! Decoding a page's items and fetching its note bodies: the pull loop's
//! halves that touch neither the cursor nor the apply.

use std::collections::BTreeSet;
use std::sync::Arc;

use serde_json::{Value as Json, json};

use super::{PULL_PAGE_LIMIT, PullError, PullLoop, PullReport, now_ms};
use crate::api::errors::StorageError;
use crate::protocol::account::UNKNOWN_SIGNER;
use crate::protocol::envelope;
use crate::protocol::http::{ApiRequest, Auth, SYNC_TYPES_HEADER, VAULT_ID_HEADER};
use crate::storage::repositories::sync_items;
use crate::sync::apply::{self, Pending};
use crate::sync::changes_page::{ChangesPage, read_changes_page};
use crate::sync::crypto_batch;
use crate::sync::driver::observer::CorruptItem;
use crate::sync::hardening::purged;
use crate::sync::hardening::quarantine;
use crate::sync::note_body_feed::{self, FeedClient, FetchedBodies, NOTE_BODY_SYNC_TYPE};
use crate::sync::pull_decode::{self, DecodeError, Undecodable, server_cursor};
use crate::sync::unknown_signer;

/// One pulled item beside its decode: pending, corrupt, or hard `cryptoVersion` refusal.
pub(super) type Decoded = (Json, Result<Pending, DecodeError>);

/// A chunk of pulled items decoding on the blocking pool, started by
/// [`PullLoop::start_items`]. Large chunks fan out across up to
/// [`crypto_batch::MAX_WORKERS`] tasks and join in exact input order.
pub(super) struct Decoding(Vec<tokio::task::JoinHandle<Vec<Decoded>>>);

impl Decoding {
    async fn finish(self) -> Result<Vec<Decoded>, PullError> {
        let mut out = Vec::new();
        for handle in self.0 {
            let decoded = handle.await.map_err(|error| StorageError::Failed {
                what: format!("decoding a pulled page failed: {error}"),
            })?;
            out.extend(decoded);
        }
        Ok(out)
    }
}

impl PullLoop {
    /// Starts decoding pulled items on the blocking pool and answers at once,
    /// so the caller's next chunk request overlaps this chunk's crypto
    /// (#5231). A hardened pull first skips, undecoded, every item
    /// permanently quarantined ([`quarantine::blocked`]), as Electron's pull
    /// does (`pull-coordinator.ts:806`).
    pub(super) async fn start_items(
        &self,
        items: Vec<Json>,
        report: &mut PullReport,
    ) -> Result<Decoding, PullError> {
        let items = self.skip_quarantined(items, report).await?;
        Ok(self.spawn_decode(items))
    }

    /// Takes started chunks in arrival order, per item (§5.14): answers the
    /// pending items and records each corrupt one. A `cryptoVersion` refusal
    /// anywhere in the page fails the whole page before any corrupt mark is
    /// written or any item is applied, so the cursor holds (chapter 00 §0.2.1).
    pub(super) async fn take_decoded(
        &self,
        chunks: Vec<Decoding>,
        report: &mut PullReport,
    ) -> Result<Vec<Pending>, PullError> {
        let mut finished = Vec::with_capacity(chunks.len());
        for chunk in chunks {
            finished.push(chunk.finish().await?);
        }
        for chunk in &finished {
            for (_, decoded) in chunk {
                if let Err(DecodeError::CryptoVersion(error)) = decoded {
                    return Err(error.clone().into());
                }
            }
        }
        let mut pending = Vec::new();
        for chunk in finished {
            let mut marked = Vec::new();
            for (item, decoded) in chunk {
                match decoded {
                    Ok(decoded) => pending.push(decoded),
                    Err(error) => {
                        let corrupt = error.into_corrupt()?;
                        report.corrupt += 1;
                        marked.extend(self.record_corrupt(&item, &corrupt).await?);
                    }
                }
            }
            self.warn(marked).await;
        }
        Ok(pending)
    }

    /// Validates `cryptoVersion` on every incoming item (chapter 00 §0.2.1),
    /// then in a hardened pull drops every item permanently quarantined
    /// ([`quarantine::blocked`]) undecoded and counts it skipped.
    ///
    /// Checking `cryptoVersion` first ensures a record quarantined by an older
    /// build for an Ed25519 failure on v2 is never silently skipped once a
    /// v2 update arrives.
    pub(super) async fn skip_quarantined(
        &self,
        items: Vec<Json>,
        report: &mut PullReport,
    ) -> Result<Vec<Json>, PullError> {
        for item in &items {
            envelope::validate_crypto_version(item).map_err(PullError::from)?;
        }
        if !self.hardened {
            return Ok(items);
        }
        let blocked = self
            .db
            .call(|conn| quarantine::blocked(conn, now_ms()))
            .await?;
        let (skipped, kept): (Vec<Json>, Vec<Json>) = items
            .into_iter()
            .partition(|item| blocked.contains(&(field(item, "type"), field(item, "id"))));
        report.skipped += skipped.len();
        Ok(kept)
    }

    /// Pushes the purged tombstones that apply onto `pending`
    /// ([`purged::applicable`]) and answers every id an entry named, which
    /// the page never applies untyped (§5.12.1). `from_zero` skips them all
    /// (a run from cursor 0); a hardened pull also skips a permanently
    /// quarantined item, as Electron's page does (`pull-coordinator.ts:813-820`).
    pub(super) async fn take_markers(
        &self,
        entries: purged::Entries,
        from_zero: bool,
        pending: &mut Vec<Pending>,
    ) -> Result<BTreeSet<String>, PullError> {
        let named = entries.named.clone();
        if entries.markers.is_empty() && entries.refused.is_empty() {
            return Ok(named);
        }
        let blocked = if self.hardened && !from_zero {
            self.db
                .call(|conn| quarantine::blocked(conn, now_ms()))
                .await?
        } else {
            BTreeSet::new()
        };
        let skip = |marker: &purged::Marker| {
            from_zero || blocked.contains(&(marker.item_type.clone(), marker.item_id.clone()))
        };
        let keys = self.signer_keys.as_deref();
        pending.extend(
            purged::applicable(entries, skip, self.vault_id(), keys, &self.http, &self.db).await?,
        );
        Ok(named)
    }

    /// Tells the observers each corrupt record this pull marked, and its
    /// quarantine.
    pub(super) async fn warn(&self, marked: Vec<CorruptItem>) {
        if let Some(observers) = &self.observers {
            observers.corrupt(marked).await;
        }
    }

    /// Opens and decodes `items`, in order, on `spawn_blocking`: a page's
    /// envelope opens and signature checks are CPU work that must not hold a
    /// runtime worker (#3534).
    pub(super) async fn decode_batch(&self, items: Vec<Json>) -> Result<Vec<Decoded>, PullError> {
        self.spawn_decode(items).finish().await
    }

    fn spawn_decode(&self, items: Vec<Json>) -> Decoding {
        if items.is_empty() {
            return Decoding(Vec::new());
        }
        let workers = crypto_batch::worker_count(items.len());
        let slice = items.len().div_ceil(workers).max(1);
        let mut iter = items.into_iter().peekable();
        let mut handles = Vec::with_capacity(workers);
        while iter.peek().is_some() {
            let part: Vec<Json> = iter.by_ref().take(slice).collect();
            let declaration = self.declaration.clone();
            let cipher = Arc::clone(&self.cipher);
            handles.push(tokio::task::spawn_blocking(move || {
                part.into_iter()
                    .map(|item| {
                        let decoded = pull_decode::decode(&declaration, cipher.as_ref(), &item);
                        (item, decoded)
                    })
                    .collect()
            }));
        }
        Decoding(handles)
    }

    /// The `items` array of a `POST /sync/pull` body, taken out of it; `None`
    /// when the body is not a pull envelope (§5.14).
    pub(super) fn pulled_items(body: &mut Json) -> Option<Vec<Json>> {
        match body.get_mut("items").map(Json::take) {
            Some(Json::Array(items)) => Some(items),
            _ => None,
        }
    }

    /// [`note_body_feed::fetch`] for this page, when bodies are declared.
    ///
    /// The bodies dropped unfetched are those of a note or journal this page
    /// deletes: a typed tombstone of a document type. An id in `deleted` with
    /// no typed item deletes nothing (§5.12.1), so its note stays alive and
    /// its bodies apply, as Electron fetches them (`note-body-feed.ts:168-176`).
    /// A tag that shares a note's id deletes no body.
    pub(super) async fn fetch_note_bodies(
        &self,
        page: &ChangesPage,
        pending: &[Pending],
    ) -> Result<FetchedBodies, PullError> {
        let Some(cipher) = self.bodies.clone() else {
            return Ok(FetchedBodies::default());
        };
        let dropped: Vec<String> = page
            .deleted
            .iter()
            .filter(|id| {
                let typed: Vec<&Pending> = pending
                    .iter()
                    .filter(|item| item.item_id() == *id)
                    .collect();
                typed.iter().any(|item| {
                    matches!(item, Pending::Tombstone { .. })
                        && apply::DOCUMENT_TYPES.contains(&item.item_type())
                })
            })
            .cloned()
            .collect();
        let entries = page.note_bodies.clone();
        let held = self
            .db
            .call(move |conn| note_body_feed::held_bodies(conn, entries.as_deref()))
            .await?;
        let request = |method: &str, path: &str| self.request(method, path);
        let client = FeedClient {
            http: &self.http,
            request: &request,
            cipher,
        };
        Ok(note_body_feed::fetch(&client, page.note_bodies.as_deref(), &dropped, &held).await)
    }

    /// Records a corrupt item against its row when the wire told us enough to
    /// find one (§5.14, chapter 13 §13.2 rule 5). In a hardened pull a
    /// signature that did not verify is also one failure in the quarantine,
    /// in the same writer call, and its warning is returned with the mark.
    ///
    /// An item so malformed that neither its id nor its type is readable is
    /// counted and nothing else: there is no row to flag, and inventing a key
    /// for it would put an unaddressable row in `sync_items` forever.
    pub(super) async fn record_corrupt(
        &self,
        item: &Json,
        corrupt: &Undecodable,
    ) -> Result<Option<CorruptItem>, PullError> {
        let (Some(item_id), Some(item_type)) = (
            item.get("id").and_then(Json::as_str),
            item.get("type").and_then(Json::as_str),
        ) else {
            return Ok(None);
        };
        let item_id = item_id.to_owned();
        let item_type = item_type.to_owned();
        let reason = corrupt.reason.clone();
        let cursor = server_cursor(item);
        let quarantined =
            (self.hardened && corrupt.signature_invalid).then(|| field(item, "signerDeviceId"));
        let now = now_ms();
        let eviction_logged = Arc::clone(&self.eviction_logged);
        let mut marked = CorruptItem {
            item_type: item_type.clone(),
            item_id: item_id.clone(),
            reason: reason.clone(),
            warning: None,
        };
        marked.warning = self
            .db
            .call(move |conn| {
                sync_items::upsert_metadata_only(conn, &item_type, &item_id, now, cursor)?;
                sync_items::mark_corrupt(conn, &item_type, &item_id, &reason, now)?;
                if reason.ends_with(UNKNOWN_SIGNER) {
                    unknown_signer::refused(conn, &item_type, &item_id)?;
                }
                quarantined
                    .map(|signer| {
                        quarantine::record_failure(
                            conn,
                            quarantine::Failure {
                                item_type: &item_type,
                                item_id: &item_id,
                                signer_device_id: &signer,
                                error: &reason,
                            },
                            now,
                            &eviction_logged,
                        )
                    })
                    .transpose()
            })
            .await?;
        Ok(Some(marked))
    }

    pub(super) async fn fetch_changes(
        &self,
        cursor: Option<&str>,
        inline: bool,
    ) -> Result<ChangesPage, PullError> {
        let mut path = format!("/sync/changes?limit={PULL_PAGE_LIMIT}");
        if let Some(cursor) = cursor {
            path.push_str("&cursor=");
            path.push_str(cursor);
        }
        if inline {
            path.push_str("&inline=1");
        }
        let mut request = self.request("GET", &path);
        if self.bodies.is_some() {
            let declared = self
                .declaration
                .header_value_with(Some(NOTE_BODY_SYNC_TYPE));
            request = request.header(SYNC_TYPES_HEADER, &declared);
        }
        let body: Json = self.http.send_json(request).await?;
        Ok(read_changes_page(&body))
    }

    pub(super) async fn fetch_bodies(&self, ids: &[String]) -> Result<Json, PullError> {
        let mut request = self
            .request("POST", "/sync/pull")
            .json(&json!({ "itemIds": ids })); // §5.11.1, defect 50
        if let Some(bootstrap) = &self.bootstrap {
            request = bootstrap.elevate(request, now_ms() / 1_000);
        }
        Ok(self.http.send_json(request).await?)
    }

    /// The request every record call is built from: session auth plus §5.3's
    /// negotiation header plus the vault. Public so the first-sync
    /// sub-sequence ([`super::first_sync`]) drives `/sync/changes` with the
    /// identical header set rather than a second, drifting copy of it.
    pub fn request(&self, method: &str, path: &str) -> ApiRequest {
        let mut request = ApiRequest::new(method, path)
            .auth(Auth::Session)
            // §5.3: negotiation is a header, not a query parameter.
            .header(SYNC_TYPES_HEADER, &self.declaration.header_value());
        if let Some(vault_id) = &self.vault_id {
            request = request.header(VAULT_ID_HEADER, vault_id);
        }
        request
    }
}

/// A string field of a wire item, empty when absent.
pub(super) fn field(item: &Json, key: &str) -> String {
    item.get(key)
        .and_then(Json::as_str)
        .unwrap_or_default()
        .to_owned()
}
