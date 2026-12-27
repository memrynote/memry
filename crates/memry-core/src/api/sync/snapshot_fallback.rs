//! The snapshot push behind an update too large for the incremental route,
//! chapter 07 §7.4.2.
//!
//! The pass hands the push wave this seam: [`crate::sync::push::PushCoordinator`]
//! decides *that* a batch needs a snapshot, and this decides *whether one may
//! go*. The document is replayed from its durable log, which holds every
//! update the outbox does, so the snapshot covers the rows the wave then acks.
//! The gate is closed unless this pass's pull finished cleanly, because a
//! snapshot is destructive on the server (§7.7).

use std::sync::{Arc, PoisonError, RwLock};

use async_trait::async_trait;

use crate::api::errors::{ApiError, StorageError};
use crate::crdt::epoch::{self, Epoch};
use crate::crdt::errors::CrdtError;
use crate::crdt::registry::{Document, UpdateSink};
use crate::crdt::resident::LogMark;
use crate::crdt::snapshots::SnapshotError;
use crate::crdt::{Refusal, SnapshotGate, SnapshotOutcome, SnapshotPusher};
use crate::storage::{Db, nested_tx};
use crate::sync::admission::CrdtAdmission;
use crate::sync::engine::PullSink;
use crate::sync::outbox;
use crate::sync::pull::PullReport;
use crate::sync::push::{SnapshotFallback, SnapshotFallbackOutcome};

// TODO(#3664): a snapshot refused with 413 `STORAGE_QUOTA_EXCEEDED` is
// deferred with the reason on its outbox row's `last_error` and tells no one,
// where desktop pauses the body outbox and shows the quota status
// (`emitQuotaExceeded`, `apps/desktop/src/main/sync/runtime.ts:674-677`).
// A refused `Refusal::TooLarge` already reaches the shells through
// `Observers::too_large` (`crate::sync::push`).
pub(crate) struct PassSnapshots {
    pub(crate) pusher: SnapshotPusher,
    pub(crate) db: Db,
    pub(crate) device_id: String,
    /// The pull the snapshot gate reads: this pass's, set before its push
    /// wave (on desktop's driver through [`PullSink`]).
    pub(crate) pull: Arc<RwLock<LastPull>>,
    /// The driver's shared CRDT admission; iOS paces nothing.
    pub(crate) admission: Option<Arc<CrdtAdmission>>,
}

/// §7.13.2 condition 1 as a pull left it.
#[derive(Debug, Clone, Default)]
pub(crate) struct LastPull {
    /// The pull ran to its end with nothing refused, dropped or left undecoded.
    pub(crate) clean: bool,
    pub(crate) purged: Vec<String>,
}

impl LastPull {
    /// What `pull` left; `failed` when it ended in an error.
    pub(crate) fn of(pull: &PullReport, failed: bool) -> Self {
        Self {
            clean: !failed
                && !pull.has_more
                && !pull.refused
                && pull.corrupt == 0
                && pull.dropped_pages == 0,
            purged: pull.purged_documents.clone(),
        }
    }
}

/// Desktop's driver: each pass's pull, before its push wave.
impl PullSink for PassSnapshots {
    fn pulled(&self, pull: &PullReport, failed: bool) {
        *self.pull.write().unwrap_or_else(PoisonError::into_inner) = LastPull::of(pull, failed);
    }
}

impl PassSnapshots {
    /// The gate for `doc_id` from the last pull. False until a pull finished.
    pub(crate) fn gate(&self, doc_id: &str) -> SnapshotGate {
        let pull = self.pull.read().unwrap_or_else(PoisonError::into_inner);
        SnapshotGate {
            pull_completed_clean: pull.clean,
            purged: pull.purged.iter().any(|purged| purged == doc_id),
        }
    }

    /// The document replayed from its durable log with the epoch and [`LogMark`]
    /// read in the same transaction (a purge since refuses the push, #5356, and
    /// any concurrent update advances the mark), or the class of why not.
    pub(crate) async fn replay(
        &self,
        doc_id: &str,
    ) -> Result<Result<(Arc<Document>, Epoch, LogMark), SnapshotFallbackOutcome>, ApiError> {
        let id = doc_id.to_owned();
        let device_id = self.device_id.clone();
        let opened = self
            .db
            .call(move |conn| {
                // The replay is durable, so the sink sees nothing. Opened
                // under the write lock `open_for_write` asks for (#5734); it
                // writes nothing, so the transaction commits empty.
                let sink: UpdateSink = Arc::new(|_, _| {});
                let tx = nested_tx::begin(conn).map_err(|error| StorageError::Failed {
                    what: error.to_string(),
                })?;
                let opened = (|| {
                    let mark = LogMark::read(&tx, &id)?;
                    let opened_at = mark.epoch();
                    let doc = epoch::open_for_write(&tx, &device_id, &id, sink)?;
                    Ok((doc, opened_at, mark))
                })();
                tx.commit().map_err(|error| StorageError::Failed {
                    what: error.to_string(),
                })?;
                Ok(opened)
            })
            .await
            .map_err(local)?;
        Ok(match opened {
            Ok(document) => Ok(document),
            Err(error) => Err(crdt_class(
                error,
                "could not replay the document's update log",
            )?),
        })
    }

    /// Classifies a snapshot push result for `doc_id`, demoting a stale
    /// `Refusal::Purged` from `LastPull.purged` to `Transient` when live
    /// SQLite state shows the document is not purged (e.g., revived on a later
    /// pull page or locally after the pull).
    pub(crate) async fn classify_for(
        &self,
        doc_id: &str,
        pushed: Result<SnapshotOutcome, SnapshotError>,
    ) -> Result<SnapshotFallbackOutcome, ApiError> {
        let outcome = classify(pushed)?;
        if outcome != SnapshotFallbackOutcome::Purged {
            return Ok(outcome);
        }
        let id = doc_id.to_owned();
        let purged = self
            .db
            .call(move |conn| outbox::is_document_purged(conn, &id))
            .await
            .map_err(local)?;
        if purged {
            Ok(SnapshotFallbackOutcome::Purged)
        } else {
            Ok(SnapshotFallbackOutcome::Transient(
                "stale pull purge after document revive".to_owned(),
            ))
        }
    }
}

#[async_trait]
impl SnapshotFallback for PassSnapshots {
    fn batch_gate(&self, doc_id: &str) -> Option<SnapshotGate> {
        Some(self.gate(doc_id))
    }

    async fn push_snapshot(&self, doc_id: &str) -> Result<SnapshotFallbackOutcome, ApiError> {
        let (document, opened_at, loaded_at) = match self.replay(doc_id).await? {
            Ok(opened) => opened,
            Err(outcome) => return Ok(outcome),
        };
        let gate = self.gate(doc_id);
        let _permit = match &self.admission {
            Some(admission) => match admission.admit().await {
                Ok(permit) => Some(permit),
                Err(left) => {
                    return Ok(SnapshotFallbackOutcome::Transient(format!(
                        "crdt pushes are rate limited for {} ms",
                        left.as_millis()
                    )));
                }
            },
            None => None,
        };
        let pushed = self
            .pusher
            .push_at_mark(&document, opened_at, &loaded_at, gate)
            .await;
        if let (Some(admission), Err(SnapshotError::Api { source })) = (&self.admission, &pushed) {
            admission.note(source);
        }
        self.classify_for(doc_id, pushed).await
    }
}

/// The class of every way a snapshot push ends (chapter 07 §7.4.2), and the
/// one place that decides which of them fail the pass. Only these do, and each
/// is a failure of the device or the session rather than of one document:
/// a network error, a 401, 402, 403, 426 or 429, and a local storage error,
/// including one under the document's log
/// (the database is unreadable, and the pass cannot go on without it).
/// Everything about one document defers that document's batch alone.
pub(crate) fn classify(
    pushed: Result<SnapshotOutcome, SnapshotError>,
) -> Result<SnapshotFallbackOutcome, ApiError> {
    use SnapshotFallbackOutcome::{Parked, Purged, Pushed, QuotaExceeded, Rejected, Transient};
    Ok(match pushed {
        Ok(SnapshotOutcome::Pushed { .. }) => Pushed,
        Ok(SnapshotOutcome::Refused(refusal)) => {
            let reason = refusal.reason().to_owned();
            match refusal {
                // A purge since the replay: the next pass replays it again.
                Refusal::UnmergedRemoteState | Refusal::PurgedSinceLoad => Transient(reason),
                Refusal::Purged => Purged,
                Refusal::LocalOnly | Refusal::EmptyState | Refusal::TooLarge => Parked(reason),
            }
        }
        Err(SnapshotError::Rejected { reason }) => Rejected(reason),
        Err(SnapshotError::Crdt { source }) => return crdt_class(source, "could not encode"),
        Err(error @ SnapshotError::Seal { .. }) => Transient(error.to_string()),
        Err(SnapshotError::Storage { source }) => return Err(local(source)),
        Err(SnapshotError::Api { source }) => match source {
            ApiError::Status {
                status: 413,
                code: Some(ref code),
                ..
            } if code == QUOTA_EXCEEDED => QuotaExceeded(format!("{QUOTA_EXCEEDED}: {source}")),
            ApiError::Status { status, .. } if status >= 500 => Transient(source.to_string()),
            // 401, 402 (`SYNC_PAYMENT_REQUIRED`, `SYNC_VAULT_LIMIT_EXCEEDED`),
            // 403 and 426 are the account's or the client's state, not this
            // document's: the pass fails, whatever shape the answer arrives in.
            // (A 429 arrives as `RateLimited`, never as a `Status`.)
            ApiError::Status { status, .. }
                if (400..500).contains(&status) && !matches!(status, 401 | 402 | 403 | 426) =>
            {
                Rejected(source.to_string())
            }
            other => return Err(other),
        },
    })
}

/// A document's own log or state that did not replay or encode. Only bytes that
/// cannot decode or apply wait for an edit; a busy document is retried, and a
/// storage failure is the device's, so it fails the pass.
fn crdt_class(error: CrdtError, doing: &str) -> Result<SnapshotFallbackOutcome, ApiError> {
    match error {
        CrdtError::Undecodable { .. } | CrdtError::NotApplicable { .. } => {
            Ok(SnapshotFallbackOutcome::Parked(format!("{doing}: {error}")))
        }
        // A sync step never asks a lock, so this does not reach here.
        #[cfg(feature = "markdown")]
        CrdtError::Locked { .. } => {
            Ok(SnapshotFallbackOutcome::Parked(format!("{doing}: {error}")))
        }
        CrdtError::DocumentBusy { .. } => Ok(SnapshotFallbackOutcome::Transient(format!(
            "{doing}: {error}"
        ))),
        CrdtError::Storage { source } => Err(local(source)),
    }
}

/// `ErrorCodes.STORAGE_QUOTA_EXCEEDED` (`apps/sync-server/src/lib/errors.ts:79`),
/// answered with a 413 by `reserveStorage` (`services/quota.ts:12`, `:44`).
const QUOTA_EXCEEDED: &str = "STORAGE_QUOTA_EXCEEDED";

fn local(error: StorageError) -> ApiError {
    ApiError::Storage {
        what: error.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crdt::errors::CrdtError;
    use crate::protocol::envelope::EnvelopeError;
    use SnapshotFallbackOutcome::{Parked, Purged, Pushed, QuotaExceeded, Rejected, Transient};

    fn status(status: u16, code: Option<&str>) -> Result<SnapshotOutcome, SnapshotError> {
        Err(SnapshotError::Api {
            source: ApiError::Status {
                status,
                code: code.map(str::to_owned),
                message: "refused".to_owned(),
            },
        })
    }

    fn class(pushed: Result<SnapshotOutcome, SnapshotError>) -> SnapshotFallbackOutcome {
        classify(pushed).expect("a class, not a failed pass")
    }

    #[test]
    fn every_refusal_is_transient_or_parked() {
        for (refusal, transient) in [
            (Refusal::UnmergedRemoteState, true),
            (Refusal::PurgedSinceLoad, true),
            (Refusal::LocalOnly, false),
            (Refusal::EmptyState, false),
            (Refusal::TooLarge, false),
        ] {
            let label = format!("{refusal:?}");
            let got = class(Ok(SnapshotOutcome::Refused(refusal)));
            assert_eq!(matches!(got, Transient(_)), transient, "{label}");
            assert!(transient || matches!(got, Parked(_)), "{label}");
        }
        // N3 (case 1): Refusal::Purged maps to Purged so outbox rows are dropped.
        assert_eq!(class(Ok(SnapshotOutcome::Refused(Refusal::Purged))), Purged);
    }

    #[test]
    fn each_server_answer_has_one_class() {
        assert!(matches!(class(status(500, None)), Transient(_)));
        assert!(matches!(class(status(503, None)), Transient(_)));
        assert!(matches!(
            class(status(413, Some("STORAGE_QUOTA_EXCEEDED"))),
            QuotaExceeded(_)
        ));
        // A 413 that is not the quota is the server refusing this document.
        assert!(matches!(
            class(status(413, Some("VALIDATION_BODY_TOO_LARGE"))),
            Rejected(_)
        ));
        for refused in [400, 404, 409, 422] {
            assert!(
                matches!(class(status(refused, None)), Rejected(_)),
                "{refused}"
            );
        }
        assert!(matches!(
            class(Err(SnapshotError::Rejected {
                reason: "no".to_owned()
            })),
            Rejected(_)
        ));
        assert_eq!(
            class(Ok(SnapshotOutcome::Pushed {
                sequence_num: 1,
                pruned: 0
            })),
            Pushed
        );
    }

    #[test]
    fn a_local_failure_of_one_document_defers_it_and_does_not_fail_the_pass() {
        let undecodable = SnapshotError::Crdt {
            source: CrdtError::Undecodable {
                doc_id: "d".to_owned(),
                what: "garbage".to_owned(),
            },
        };
        assert!(matches!(class(Err(undecodable)), Parked(_)));
        // A busy document is retried: it is not damaged.
        let busy = SnapshotError::Crdt {
            source: CrdtError::DocumentBusy {
                doc_id: "d".to_owned(),
                what: "transaction alive".to_owned(),
            },
        };
        assert!(matches!(class(Err(busy)), Transient(_)));
        let seal = SnapshotError::Seal {
            source: EnvelopeError::Malformed {
                what: "no key".to_owned(),
            },
        };
        assert!(matches!(class(Err(seal)), Transient(_)));
    }

    #[test]
    fn only_a_failure_of_the_device_or_the_session_fails_the_pass() {
        let storage_under_the_log = SnapshotError::Crdt {
            source: CrdtError::Storage {
                source: StorageError::Failed {
                    what: "disk".to_owned(),
                },
            },
        };
        for failing in [
            status(401, None),
            status(402, Some("SYNC_PAYMENT_REQUIRED")),
            status(402, Some("SYNC_VAULT_LIMIT_EXCEEDED")),
            status(403, None),
            status(426, None),
            Err(storage_under_the_log),
            Err(SnapshotError::Storage {
                source: StorageError::Failed {
                    what: "disk".to_owned(),
                },
            }),
            Err(SnapshotError::Api {
                source: ApiError::WritesDisabled {
                    message: "off".to_owned(),
                },
            }),
            Err(SnapshotError::Api {
                source: ApiError::Unauthorized {
                    code: "AUTH".to_owned(),
                    message: "no".to_owned(),
                },
            }),
        ] {
            assert!(classify(failing).is_err());
        }
    }

    /// Finding 1: when `LastPull.purged` still names a journal day that was
    /// purged earlier and then revived locally, `PassSnapshots` must return
    /// `Transient` (not `Purged`), keep all CRDT outbox rows intact, and
    /// converge once a fresh pull clears `LastPull.purged`.
    #[tokio::test]
    async fn stale_last_pull_purged_after_revive_is_transient_and_converges_on_next_pass() {
        use std::collections::HashMap;
        use std::sync::Mutex;

        use crate::api::errors::TransportError;
        use crate::crdt::snapshots::SnapshotSealer;
        use crate::crdt::update_log;
        use crate::domain::journal;
        use crate::protocol::crdt_envelope::MAX_UPDATE_PAYLOAD_CHARS;
        use crate::protocol::http::{ClientIdentity, HttpClient};
        use crate::protocol::types::Declaration;
        use crate::seams::transport::{
            HttpRequest, HttpResponse, SocketHandle, SocketListener, SocketRequest, Transport,
        };
        use crate::storage::{open_data, test_support::temp_dir};
        use crate::sync::outbox::{self, Change};
        use crate::sync::push::{PendingRecord, PushCoordinator, PushSealer};
        use yrs::{ReadTxn as _, StateVector, Text as _, Transact as _};

        struct SnapshotServer(Mutex<Vec<String>>);

        #[async_trait]
        impl Transport for SnapshotServer {
            async fn send(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
                self.0.lock().unwrap().push(request.url.clone());
                Ok(HttpResponse {
                    status: 200,
                    headers: HashMap::new(),
                    body: br#"{"sequenceNum":1,"revision":"rev-revived"}"#.to_vec(),
                })
            }

            fn open_socket(
                &self,
                _request: SocketRequest,
                _listener: Arc<dyn SocketListener>,
            ) -> Result<Arc<dyn SocketHandle>, TransportError> {
                Err(TransportError::Failed {
                    what: "no sockets".to_owned(),
                })
            }
        }

        struct RawSealer;

        impl SnapshotSealer for RawSealer {
            fn seal_snapshot(&self, _doc_id: &str, state: &[u8]) -> Result<Vec<u8>, EnvelopeError> {
                Ok(state.to_vec())
            }
        }

        impl PushSealer for RawSealer {
            fn seal_record(
                &self,
                _item: &PendingRecord,
            ) -> Result<serde_json::Value, EnvelopeError> {
                unreachable!("CRDT rows only")
            }

            fn seal_crdt_update(
                &self,
                _doc_id: &str,
                update: &[u8],
            ) -> Result<Vec<u8>, EnvelopeError> {
                Ok(update.to_vec())
            }
        }

        let dir = temp_dir("stale-purge-revive");
        let db = open_data(&dir.path().join("data.db")).expect("open data.db");
        let doc_id = "j2026-06-09";
        let oversized_len = MAX_UPDATE_PAYLOAD_CHARS / 4 * 3 + 3;
        let author = yrs::Doc::with_client_id(7);
        let body = author.get_or_insert_text("body");
        body.insert(&mut author.transact_mut(), 0, &"x".repeat(oversized_len));
        let update = author
            .transact()
            .encode_state_as_update_v1(&StateVector::default());
        assert!(update.len() > MAX_UPDATE_PAYLOAD_CHARS / 4 * 3);

        // Create day, delete & purge it, then revive locally with an oversized edit.
        db.call_blocking(move |conn| {
            journal::open_day(conn, "2026-06-09", "device-a", 1)?;
            journal::delete_day(conn, "2026-06-09", "device-a", 2)?;
            update_log::purge_in(conn, doc_id).map_err(|e| StorageError::Failed {
                what: e.to_string(),
            })?;
            let opened = journal::open_day(conn, "2026-06-09", "device-a", 3)?;
            assert!(opened.revived);
            conn.execute("DELETE FROM outbox", [])
                .map_err(|e| StorageError::Failed {
                    what: e.to_string(),
                })?;
            outbox::commit(
                conn,
                &Change::crdt_update(journal::ITEM_TYPE, doc_id, update.clone()),
                4,
                |tx| {
                    update_log::append_local_update_in(tx, doc_id, &update, 4).map_err(|e| {
                        StorageError::Failed {
                            what: e.to_string(),
                        }
                    })
                },
            )?;
            Ok(())
        })
        .expect("seed revived day");

        let server = Arc::new(SnapshotServer(Mutex::new(Vec::new())));
        let http = Arc::new(HttpClient::new(
            server.clone(),
            "https://sync.example",
            ClientIdentity::new("desktop", "1.2.3").expect("identity"),
        ));
        let snapshots = Arc::new(PassSnapshots {
            pusher: SnapshotPusher::new(
                Arc::clone(&http),
                db.clone(),
                Arc::new(RawSealer),
                Declaration::subscribed(),
            )
            .with_single_attempt(),
            db: db.clone(),
            device_id: "device-a".to_owned(),
            pull: Arc::new(RwLock::new(LastPull {
                clean: true,
                purged: vec![doc_id.to_owned()],
            })),
            admission: None,
        });

        let direct = snapshots
            .push_snapshot(doc_id)
            .await
            .expect("push_snapshot");
        assert!(
            matches!(direct, Transient(_)),
            "stale LastPull.purged on a revived doc must be Transient, got {direct:?}"
        );

        let push = PushCoordinator::new(
            http,
            db.clone(),
            Declaration::subscribed(),
            Arc::new(RawSealer),
            "device-a",
        )
        .with_snapshot_fallback(Arc::clone(&snapshots) as Arc<dyn SnapshotFallback>);

        // Pass 1: stale LastPull.purged defers transiently and drops ZERO rows.
        let wave1 = push.drain_wave().await.expect("wave 1");
        assert_eq!((wave1.accepted, wave1.rejected, wave1.retired), (0, 1, 0));
        assert_eq!(
            db.call_blocking(|conn| outbox::depth(conn)).expect("depth"),
            1,
            "revived document CRDT row must NOT be dropped"
        );
        assert!(server.0.lock().unwrap().is_empty());

        // Pass 2: fresh clean pull clears LastPull.purged, backoff expires -> snapshot pushes.
        snapshots.pulled(&PullReport::default(), false);
        db.call_blocking(|conn| {
            conn.execute("UPDATE outbox SET next_attempt_at = 0", [])
                .map(drop)
                .map_err(|e| StorageError::Failed {
                    what: e.to_string(),
                })
        })
        .expect("advance backoff");
        let wave2 = push.drain_wave().await.expect("wave 2");
        assert_eq!((wave2.accepted, wave2.crdt_updates), (1, 1));
        assert_eq!(
            db.call_blocking(|conn| outbox::depth(conn)).expect("depth"),
            0
        );
        assert_eq!(
            *server.0.lock().unwrap(),
            vec!["https://sync.example/sync/crdt/snapshot"]
        );
    }
}
