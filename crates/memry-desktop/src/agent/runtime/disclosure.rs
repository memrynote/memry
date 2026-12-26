//! The Agent chat disclosure the user accepts once before the first chat: the port of Electron's
//! `agent/runtime/disclosure-state.ts:8-14`. It lives in the app config under
//! `agent.disclosureAccepted`, the key Electron's store wrote, never synced. Only a stored `true`
//! counts as accepted, as Electron's `=== true` reads it.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::registry::{AppConfig, ConfigError};

/// `{ accepted }`, the reply of `agent:getDisclosureState` and `agent:acceptDisclosure`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct DisclosureState {
    pub accepted: bool,
}

pub fn disclosure_state(config: &AppConfig) -> DisclosureState {
    DisclosureState {
        accepted: config.agent().disclosure_accepted,
    }
}

/// Writes `disclosureAccepted: true` and leaves every other `agent` key alone.
pub fn accept_disclosure(config: &AppConfig) -> Result<DisclosureState, ConfigError> {
    config.set_agent_field("disclosureAccepted", Some(Value::Bool(true)))?;
    Ok(DisclosureState { accepted: true })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn config(json: &str) -> (AppConfig, tempfile::TempDir) {
        let dir = tempfile::tempdir().expect("tmp");
        let path = dir.path().join("memry-config.json");
        std::fs::write(&path, json).expect("seed");
        (AppConfig::load(path), dir)
    }

    fn on_disk(dir: &tempfile::TempDir) -> Value {
        let text = std::fs::read_to_string(dir.path().join("memry-config.json")).expect("read");
        serde_json::from_str(&text).expect("json")
    }

    #[test]
    fn nothing_stored_is_not_accepted() {
        let (config, _dir) = config("{}");
        assert_eq!(
            serde_json::to_value(disclosure_state(&config)).expect("json"),
            json!({ "accepted": false })
        );
    }

    #[test]
    fn only_an_electron_written_true_is_accepted() {
        let (accepted, _a) = config(r#"{"agent":{"disclosureAccepted":true}}"#);
        assert!(disclosure_state(&accepted).accepted);
        let (declined, _b) = config(r#"{"agent":{"disclosureAccepted":false}}"#);
        assert!(!disclosure_state(&declined).accepted);
        let (text, _c) = config(r#"{"agent":{"disclosureAccepted":"true"}}"#);
        assert!(!disclosure_state(&text).accepted);
    }

    #[test]
    fn accept_writes_electrons_key_and_keeps_the_others() {
        let (config, dir) = config(
            r#"{"agent":{"accessMode":"computer_access","alwaysAllowedTools":{"v":["t"]}},"other":1}"#,
        );
        assert_eq!(
            accept_disclosure(&config).expect("accept"),
            DisclosureState { accepted: true }
        );
        assert!(disclosure_state(&config).accepted);
        assert_eq!(
            on_disk(&dir),
            json!({
                "agent": {
                    "accessMode": "computer_access",
                    "alwaysAllowedTools": { "v": ["t"] },
                    "disclosureAccepted": true
                },
                "other": 1
            })
        );
    }

    #[test]
    fn accept_survives_a_reload() {
        let (config, dir) = config("{}");
        accept_disclosure(&config).expect("accept");
        drop(config);
        let reloaded = AppConfig::load(dir.path().join("memry-config.json"));
        assert!(disclosure_state(&reloaded).accepted);
    }
}
