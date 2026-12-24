//! The manifest check's question about the rows its manifest lacks
//! ([`super::manifest`], #4785): `POST /sync/pull` by id, read without applying.

use std::collections::BTreeMap;

use serde_json::{Value as Json, json};

use crate::protocol::envelope::{self, RecordEnvelope, SyncOperation};
use crate::sync::clock::VectorClock;
use crate::sync::pull::{MAX_PULL_IDS, PullError, PullLoop};

use super::purged;

/// What `POST /sync/pull` said about one asked id.
#[derive(Debug)]
pub(super) enum Answer {
    /// A tombstone or a marker of `item_type`, with its clock only when a
    /// device signed it (an attested marker, a verified tombstone).
    Deleted {
        item_type: String,
        clock: Option<VectorClock>,
    },
    /// A live row, a lost blob, or an entry this check cannot read.
    Held,
}

/// `POST /sync/pull` for `asked`, by id (§5.11.1). Nothing is applied: a
/// marker read here is never a delete of the local row (`fetch_ids` would
/// apply it). A body without `items` names every id it was asked about. A
/// marker keeps its clock only when [`purged::Entries::read`] admits it and
/// [`purged::attest`] attests it, the pull's own checks; a tombstone only when
/// its envelope verifies under its signer's key. A signer lookup that cannot
/// complete fails the question.
pub(super) async fn ask(
    pull: &PullLoop,
    asked: &[(String, String)],
) -> Result<BTreeMap<String, Vec<Answer>>, PullError> {
    let ids: Vec<String> = asked.iter().map(|(_, id)| id.clone()).collect();
    let mut answers: BTreeMap<String, Vec<Answer>> = BTreeMap::new();
    for chunk in ids.chunks(MAX_PULL_IDS) {
        let request = pull
            .request("POST", "/sync/pull")
            .json(&json!({ "itemIds": chunk }));
        let body: Json = pull.http().send_json(request).await?;
        let Some(items) = body.get("items").and_then(Json::as_array) else {
            for id in chunk {
                answers.entry(id.clone()).or_default().push(Answer::Held);
            }
            continue;
        };
        let entries = |key: &str| body.get(key).and_then(Json::as_array).into_iter().flatten();
        let id_of = |entry: &Json| entry.get("id").and_then(Json::as_str).map(str::to_owned);
        let mut tombstones: Vec<RecordEnvelope> = Vec::new();
        for item in items {
            envelope::validate_crypto_version(item).map_err(PullError::from)?;
            match envelope::from_json(item) {
                Ok(read)
                    if read.deleted_at.is_some() || read.operation == SyncOperation::Delete =>
                {
                    tombstones.push(read);
                }
                _ => {
                    if let Some(id) = id_of(item) {
                        answers.entry(id).or_default().push(Answer::Held);
                    }
                }
            }
        }
        let signers = tombstones
            .iter()
            .map(|read| read.signer_device_id.clone())
            .collect();
        let signed = purged::resolve_signers(signers, pull.signer_keys(), pull.http()).await?;
        for read in tombstones {
            let verified = signed
                .get(&read.signer_device_id)
                .and_then(Option::as_deref)
                .is_some_and(|key| envelope::verify(&read, key).is_ok());
            answers.entry(read.id).or_default().push(Answer::Deleted {
                item_type: read.item_type,
                clock: read.clock.filter(|_| verified),
            });
        }
        for marker in entries("purgedTombstones") {
            if let Some(id) = id_of(marker) {
                let item_type = marker
                    .get("type")
                    .and_then(Json::as_str)
                    .unwrap_or_default();
                answers.entry(id).or_default().push(Answer::Deleted {
                    item_type: item_type.to_owned(),
                    clock: None,
                });
            }
        }
        let mut markers = purged::Entries::default();
        markers.read(&body, chunk);
        let attested = purged::attest(
            markers.markers,
            pull.vault_id(),
            pull.signer_keys(),
            pull.http(),
            &mut markers.refused,
        )
        .await?;
        for marker in attested {
            answers
                .entry(marker.item_id)
                .or_default()
                .push(Answer::Deleted {
                    item_type: marker.item_type,
                    clock: Some(marker.clock),
                });
        }
        for lost in entries("blobMissing") {
            if let Some(id) = id_of(lost) {
                answers.entry(id).or_default().push(Answer::Held);
            }
        }
    }
    Ok(answers)
}
