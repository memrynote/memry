//! The record manifest reconcile, chapter 08 §8.10 **Closing checks** (#5232).
//!
//! Record packs are a cache and the manifest is the truth. After the packs
//! and the feed tail, one `GET /sync/manifest` (read after the reader holds
//! the pack bytes) decides every item:
//!
//! 1. A listed item is held when the device holds it live at exactly the
//!    manifest's `serverCursor`. The cursor a row holds is the cursor of the
//!    write it applied: a pack entry's `sortKey`, or a feed ref's
//!    `serverCursor`. A by-id pull leaves none (`POST /sync/pull` names no
//!    cursor, and an item in `blobMissing` is no write), so that row matches
//!    nothing. Anything else is pulled by id. Each manifest item is checked
//!    on its own: one with no `serverCursor` (a mixed rollout) matches
//!    nothing, and a manifest with none at all means record packs only
//!    seeded, so every item is pulled (fail closed).
//! 2. A live row taken from a pack that the manifest does not list may have
//!    been deleted on the server. It is pulled by id, declaring
//!    `purged_tombstones`: a tombstone the server still holds arrives signed
//!    with its clock, and one whose payload it shed (§5.12.3) arrives as a
//!    marker, which deletes only when it names a row asked about, its cursor
//!    is past the row's and its attestation verifies ([`markers`]). A row the
//!    pull answers with nothing, a refused item or no envelope is kept and
//!    logged (§5.12.1): an omission is no evidence of a delete. A row the
//!    device changed locally is kept, rechecked in the transaction that
//!    deletes. The delete is local: a pulled tombstone queues no push.
//! 3. Packed tombstones already applied as pulled ones would.
//!
//! The manifest is paged (`GET /sync/manifest?limit=1000&cursor=...`),
//! bounding each response to one indexed page and deduplicating any item
//! rewritten between pages onto its latest cursor; an older server that omits
//! `nextCursor` completes in one request. The pulls are `ceil(k / 100)`
//! requests for the `k` items of rules 1 and 2 together.

use std::collections::{HashMap, HashSet};

use serde_json::Value as Json;

use crate::api::errors::ApiError;
use crate::protocol::http::RetryPolicy;
use crate::seams::diagnostics::CoreDiagnostic;
use crate::storage::nested_tx;

use super::super::apply::{self, Pending};
use super::super::delete_wins;
use super::super::first_sync_store::{HeldRow, forget_cursors, held_rows, read_meta, write_meta};
use super::super::hardening::purged;
use super::super::pull::{MAX_PULL_IDS, PullError, PullLoop, still_open};
use super::super::purged_markers as markers;
use super::super::store::{self, RECORD_CURSOR_SCOPE};
use super::{FirstSync, FirstSyncError, FirstSyncReport};
use super::{now_ms, sqlite_failed};

/// Set when the reconcile finished, so a resumed first sync does not pull
/// again what it already pulled.
pub const META_FIRST_SYNC_RECONCILED: &str = "first_sync.reconciled";

/// `MAX_MANIFEST_PAGE_LIMIT` (`apps/sync-server/src/services/sync.ts`).
const MANIFEST_PAGE_LIMIT: u32 = 1000;

/// Hard upper bound on manifest pages per reconcile (10M items, matching
/// `body_pull::manifest::MAX_MANIFEST_PAGES`), stopping a buggy server whose
/// cursor keeps advancing without terminating.
const MAX_MANIFEST_PAGES: usize = 10_000;

/// One `GET /sync/manifest` item.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Listed {
    item_type: String,
    item_id: String,
    server_cursor: Option<i64>,
    modified_at: i64,
}

impl FirstSync {
    pub(super) async fn reconcile(
        &self,
        report: &mut FirstSyncReport,
    ) -> Result<(), FirstSyncError> {
        if self
            .db
            .call(|conn| read_meta(conn, META_FIRST_SYNC_RECONCILED))
            .await?
            .is_some()
        {
            return Ok(());
        }
        let listed = self.fetch_manifest(report).await?;
        let held = self.db.call(|conn| held_rows(conn)).await?;
        let plan = plan(&listed, &held, &self.pull);

        let forget = plan.forget;
        self.db
            .call(move |conn| forget_cursors(conn, &forget))
            .await?;
        // One pull for both rules, declaring `purged_tombstones` for rule 2's
        // stale rows: a listed item is live, so no marker names it, and a
        // stale row shares the request rule 1 already makes (#5405).
        let mut seen: HashSet<&str> = plan.pull.iter().map(String::as_str).collect();
        let stale_ids: Vec<&String> = plan
            .stale
            .iter()
            .map(|row| &row.item_id)
            .filter(|id| seen.insert(id.as_str()))
            .collect();
        let ids: Vec<String> = plan.pull.iter().chain(stale_ids).cloned().collect();
        let mut verdicts = markers::Verdicts::default();
        let mut dropped_pages = 0;
        for chunk in ids.chunks(MAX_PULL_IDS) {
            let (page, entries) = self.pull.fetch_ids_with_markers(chunk).await?;
            report.reconcile_requests += 1;
            report.reconcile_pulled += page.applied + page.deleted + page.skipped;
            dropped_pages += page.dropped_pages;
            let keys = self.marker_signer_keys(&entries).await?;
            markers::sort(&entries, &plan.stale, &self.pull, &keys, &mut verdicts);
            self.records_progress(true).await?;
        }
        let (removed, kept, remembered) = self.remove_attested(plan.stale, verdicts).await?;
        report.reconcile_removed += removed;
        report.reconcile_kept += kept;
        if kept > 0 {
            let cursor = self
                .db
                .call(|conn| store::read_cursor(conn, RECORD_CURSOR_SCOPE))
                .await?;
            eprintln!(
                "memry-core: first sync reconcile: kept {kept} stale id(s) at cursor {cursor:?} with no verified delete or attested marker, {remembered} of them against a remembered unattested marker ({dropped_pages} non-envelope answer(s))"
            );
            self.diagnostics.emit(CoreDiagnostic::ReconcileKept {
                kept: CoreDiagnostic::count(kept),
                remembered: CoreDiagnostic::count(remembered),
                non_envelope: dropped_pages,
                cursor: CoreDiagnostic::cursor(cursor.as_deref()),
            });
        }
        self.db
            .call(|conn| write_meta(conn, META_FIRST_SYNC_RECONCILED, "1"))
            .await?;
        Ok(())
    }

    /// Reads every page of `GET /sync/manifest?limit=1000&cursor=...`,
    /// deduplicating items updated between pages onto their latest cursor.
    /// Older servers that omit `nextCursor` (or send `null`) finish after the
    /// first response. Fails closed on non-integer `nextCursor`, stalled or
    /// regressed cursors, or exceeding [`MAX_MANIFEST_PAGES`], so
    /// [`FirstSync::passes`] never marks the first sync complete on a partial
    /// manifest.
    async fn fetch_manifest(
        &self,
        report: &mut FirstSyncReport,
    ) -> Result<Vec<Listed>, FirstSyncError> {
        let mut listed: Vec<Listed> = Vec::new();
        let mut index: HashMap<(String, String), usize> = HashMap::new();
        let mut cursor: i64 = 0;
        for _ in 0..MAX_MANIFEST_PAGES {
            let path = format!("/sync/manifest?limit={MANIFEST_PAGE_LIMIT}&cursor={cursor}");
            let request = self
                .elevate(self.pull.request("GET", &path).retry(RetryPolicy::walk()))
                .await;
            let body: Json = self
                .http_send(request)
                .await
                .map_err(|source| FirstSyncError::Pull { source })?;
            report.reconcile_requests += 1;
            for item in read_manifest(&body) {
                let key = (item.item_type.clone(), item.item_id.clone());
                if let Some(&slot) = index.get(&key) {
                    if listed[slot].server_cursor <= item.server_cursor {
                        listed[slot] = item;
                    }
                } else {
                    index.insert(key, listed.len());
                    listed.push(item);
                }
            }
            match next_cursor(&body, &path)? {
                Some(next) if next > cursor => cursor = next,
                Some(next) => {
                    return Err(FirstSyncError::Pull {
                        source: PullError::Api {
                            source: ApiError::MalformedResponse {
                                path,
                                what: format!(
                                    "manifest cursor did not advance ({cursor} to {next})"
                                ),
                            },
                        },
                    });
                }
                None => return Ok(listed),
            }
        }
        Err(FirstSyncError::Pull {
            source: PullError::Api {
                source: ApiError::MalformedResponse {
                    path: "/sync/manifest".to_owned(),
                    what: format!("manifest pagination exceeded {MAX_MANIFEST_PAGES} pages"),
                },
            },
        })
    }

    /// The keys of the marker signers [`PullLoop::signing_key`] does not
    /// know, looked up once each through the loop's [`purged::SignerKeys`]
    /// (Electron's `resolveDeviceKey`: the directory, then one refetch). A
    /// lookup that cannot complete fails the reconcile, which runs again.
    async fn marker_signer_keys(
        &self,
        entries: &[Json],
    ) -> Result<markers::SignerKeyMap, FirstSyncError> {
        let signers: Vec<String> = entries
            .iter()
            .filter_map(|entry| entry.get("signerDeviceId").and_then(Json::as_str))
            .filter(|signer| self.pull.signing_key(signer).is_none())
            .map(str::to_owned)
            .collect();
        if signers.is_empty() {
            return Ok(markers::SignerKeyMap::new());
        }
        purged::resolve_signers(signers, self.pull.signer_keys(), self.pull.http())
            .await
            .map_err(|source| FirstSyncError::Pull {
                source: source.into(),
            })
    }

    /// Rule 2's last step (§5.12.1): the pull by id already applied every
    /// signed delete it returned. A stale row an attested marker names is
    /// deleted here with the marker's clock. Every other stale row the pull
    /// left live at its cursor got no answer, a refused one, or no envelope,
    /// and is kept; a kept row an unattested marker names remembers it for
    /// the push wave (#5406). Answers `(removed, kept, remembered)`.
    async fn remove_attested(
        &self,
        stale: Vec<HeldRow>,
        verdicts: markers::Verdicts,
    ) -> Result<(usize, usize, usize), FirstSyncError> {
        if stale.is_empty() {
            return Ok((0, 0, 0));
        }
        let at_rest = self.pull.at_rest_key();
        let vault_files = self.pull.vault_files();
        let (counts, feed) = self
            .db
            .call(move |conn| {
                // #5849: stamped inside the hold that writes the rows.
                let now = now_ms();
                let txn = nested_tx::begin(conn).map_err(sqlite_failed)?;
                // An edit made while the pull was in flight keeps its row.
                let still: HashSet<(String, String, Option<i64>)> = held_rows(&txn)?
                    .into_iter()
                    .filter(|row| row.held && !row.local_change)
                    .map(|row| (row.item_type, row.item_id, row.server_cursor))
                    .collect();
                let unanswered: HashMap<(String, String), Option<i64>> = stale
                    .into_iter()
                    .filter(|row| {
                        still.contains(&(
                            row.item_type.clone(),
                            row.item_id.clone(),
                            row.server_cursor,
                        ))
                    })
                    .map(|row| ((row.item_type, row.item_id), row.server_cursor))
                    .collect();
                // One marker per row: a repeated entry applies once.
                let mut named = HashSet::new();
                let gone: Vec<Pending> = verdicts
                    .attested
                    .into_iter()
                    .filter(|marker| {
                        let key = (marker.item_type().to_owned(), marker.item_id().to_owned());
                        unanswered.contains_key(&key) && named.insert(key)
                    })
                    .collect();
                let mut totals = apply::ApplyTotals::default();
                apply::apply_page_into(
                    &txn,
                    gone,
                    now,
                    None,
                    vault_files.as_ref(),
                    &at_rest,
                    &mut totals,
                )?;
                still_open(&txn)?;
                let mut remembered = HashSet::new();
                for (item_type, item_id, marker) in &verdicts.unattested {
                    let key = (item_type.clone(), item_id.clone());
                    if unanswered.contains_key(&key) && !named.contains(&key) {
                        delete_wins::remember(&txn, item_type, item_id, marker)?;
                        remembered.insert(key);
                    }
                }
                still_open(&txn)?;
                txn.commit().map_err(sqlite_failed)?;
                Ok((
                    (
                        totals.deleted,
                        unanswered.len() - totals.deleted,
                        remembered.len(),
                    ),
                    totals.feed,
                ))
            })
            .await?;
        // Told after the commit, as the pull does: an observer reads the row.
        self.pull.tell(feed).await;
        Ok(counts)
    }
}

#[derive(Debug, Default)]
struct Plan {
    /// Ids to pull, newest first.
    pull: Vec<String>,
    /// The listed `(type, id)` items behind `pull`.
    forget: Vec<(String, String)>,
    /// Pack-held live rows the manifest does not list.
    stale: Vec<HeldRow>,
}

fn plan(listed: &[Listed], held: &[HeldRow], pull: &PullLoop) -> Plan {
    let trusted = listed.iter().any(|item| item.server_cursor.is_some());
    let by_key: HashMap<(&str, &str), &HeldRow> = held
        .iter()
        .map(|row| ((row.item_type.as_str(), row.item_id.as_str()), row))
        .collect();
    let mut wanted: Vec<&Listed> = listed
        .iter()
        .filter(|item| {
            let row = by_key.get(&(item.item_type.as_str(), item.item_id.as_str()));
            let exact = trusted
                && item.server_cursor.is_some()
                && row.is_some_and(|row| row.held && row.server_cursor == item.server_cursor);
            !exact
        })
        .collect();
    wanted.sort_by_key(|item| std::cmp::Reverse(item.modified_at));
    let forget = wanted
        .iter()
        .map(|item| (item.item_type.clone(), item.item_id.clone()))
        .collect();
    let mut seen = HashSet::new();
    let pull_ids: Vec<String> = wanted
        .into_iter()
        .filter(|item| seen.insert(item.item_id.as_str()))
        .map(|item| item.item_id.clone())
        .collect();

    let listed_keys: HashSet<(&str, &str)> = listed
        .iter()
        .map(|item| (item.item_type.as_str(), item.item_id.as_str()))
        .collect();
    // Keyed on (type, id): a listed item of another type that shares the id
    // does not stand for this row.
    let stale = held
        .iter()
        .filter(|row| {
            row.held
                && row.server_cursor.is_some()
                && !row.local_change
                && pull.declares(&row.item_type)
                && !listed_keys.contains(&(row.item_type.as_str(), row.item_id.as_str()))
        })
        .cloned()
        .collect();
    Plan {
        pull: pull_ids,
        forget,
        stale,
    }
}

fn next_cursor(body: &Json, path: &str) -> Result<Option<i64>, FirstSyncError> {
    match body.get("nextCursor") {
        None | Some(Json::Null) => Ok(None),
        Some(value) => value
            .as_i64()
            .map(Some)
            .ok_or_else(|| FirstSyncError::Pull {
                source: PullError::Api {
                    source: ApiError::MalformedResponse {
                        path: path.to_owned(),
                        what: format!("manifest nextCursor is not an integer: {value}"),
                    },
                },
            }),
    }
}

fn read_manifest(body: &Json) -> Vec<Listed> {
    body.get("items")
        .and_then(Json::as_array)
        .into_iter()
        .flatten()
        .filter_map(|item| {
            Some(Listed {
                item_id: item.get("id").and_then(Json::as_str)?.to_owned(),
                item_type: item.get("type").and_then(Json::as_str)?.to_owned(),
                server_cursor: item.get("serverCursor").and_then(Json::as_i64),
                modified_at: item.get("modifiedAt").and_then(Json::as_i64).unwrap_or(0),
            })
        })
        .collect()
}
