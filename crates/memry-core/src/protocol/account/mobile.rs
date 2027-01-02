use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use super::HttpClient;
use super::{ApiError, ApiRequest, Auth, Json, VAULTS_PATH, VaultSummary, read_vaults};

#[derive(uniffi::Record)]
pub struct MobileVaultDirectory {
    pub vaults: Vec<VaultSummary>,
    pub local_only_ids: Vec<String>,
    pub history: Option<String>,
    pub after_reset: bool,
}

#[derive(Default, Deserialize, Serialize)]
struct Membership {
    reset_at: u64,
    active: BTreeSet<String>,
    retired: BTreeSet<String>,
}

pub async fn mobile_vaults(
    http: &HttpClient,
    history: Option<String>,
) -> Result<MobileVaultDirectory, ApiError> {
    let body: Json = http
        .send_json(ApiRequest::get("/sync/vaults?includeReset=1").auth(Auth::Session))
        .await?;
    reconcile(&body, history)
}

/// Only an account identified by a previous directory response can gain a
/// verified local copy. A registration alone on an older server lacks that proof.
pub(crate) fn registered_history(
    history: Option<String>,
    owner: &str,
    vault_id: String,
) -> Result<Option<String>, ApiError> {
    let Some(history) = history else {
        return Ok(None);
    };
    let storage = |error: serde_json::Error| ApiError::Storage {
        what: format!("mobile vault membership: {error}"),
    };
    let mut accounts: BTreeMap<String, Membership> =
        serde_json::from_str(&history).map_err(storage)?;
    let Some(entry) = accounts.get_mut(owner) else {
        return Ok(Some(history));
    };
    entry.active.insert(vault_id);
    serde_json::to_string(&accounts).map(Some).map_err(storage)
}

fn reconcile(body: &Json, history: Option<String>) -> Result<MobileVaultDirectory, ApiError> {
    let malformed = || ApiError::MalformedResponse {
        path: VAULTS_PATH.into(),
        what: "invalid mobile vault directory".into(),
    };
    let vaults = read_vaults(body).ok_or_else(malformed)?;
    // Servers before reset support return just the list. It proves no local ownership.
    let (Some(owner), Some(epoch)) = (
        body["owner"].as_str().filter(|id| !id.is_empty()),
        body["resetAt"].as_u64(),
    ) else {
        return Ok(MobileVaultDirectory {
            vaults,
            local_only_ids: vec![],
            history,
            after_reset: false,
        });
    };
    let mut accounts: BTreeMap<String, Membership> = history
        .as_deref()
        .map(serde_json::from_str)
        .transpose()
        .map_err(|_| malformed())?
        .unwrap_or_default();
    let entry = accounts.entry(owner.into()).or_default();
    if epoch < entry.reset_at {
        return Err(malformed());
    }
    if epoch > entry.reset_at {
        entry.retired.append(&mut entry.active);
        entry.reset_at = epoch;
    }
    entry.active = vaults.iter().map(|v| v.id.clone()).collect();
    let local_only_ids = entry.retired.difference(&entry.active).cloned().collect();
    Ok(MobileVaultDirectory {
        vaults,
        local_only_ids,
        history: Some(serde_json::to_string(&accounts).map_err(|_| malformed())?),
        after_reset: epoch != 0,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_previous_members_of_this_account_survive_a_reset_locally() {
        let before = reconcile(
            &json!({"owner":"a","resetAt":0,"vaults":[{"id":"old"},{"id":"deleted"}]}),
            None,
        )
        .unwrap();
        let deleted = reconcile(
            &json!({"owner":"a","resetAt":0,"vaults":[{"id":"old"}]}),
            before.history,
        )
        .unwrap();
        assert!(deleted.local_only_ids.is_empty());
        let other = reconcile(
            &json!({"owner":"b","resetAt":8,"vaults":[]}),
            deleted.history,
        )
        .unwrap();
        assert!(other.local_only_ids.is_empty());
        let empty =
            reconcile(&json!({"owner":"a","resetAt":9,"vaults":[]}), other.history).unwrap();
        assert!(empty.after_reset);
        assert_eq!(empty.local_only_ids, ["old"]);
        let created = reconcile(
            &json!({"owner":"a","resetAt":9,"vaults":[{"id":"new"}]}),
            empty.history,
        )
        .unwrap();
        assert_eq!(created.vaults[0].id, "new");
        assert_eq!(created.local_only_ids, ["old"]);
        let other = reconcile(
            &json!({"owner":"b","resetAt":8,"vaults":[]}),
            created.history,
        )
        .unwrap();
        assert!(other.local_only_ids.is_empty());
    }
}
