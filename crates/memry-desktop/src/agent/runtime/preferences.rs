//! The agent preferences Settings > AI and the chat composer read and change: the port of
//! Electron's `getAgentPreferences` and `setAgentPreferences` (`agent/settings.ts:15-22,58-65`).
//! They live in the app config under `agent.accessMode` and `agent.toolApprovalMode`, the keys
//! Electron's store wrote, never synced. Absent means nobody has chosen, and reads as the
//! defaults of `AgentPreferencesSchema` (`ipc-agent.ts:214`).

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::gate::ToolApprovalMode;
use crate::agent::chat::AgentAccessMode;
use crate::registry::{AppConfig, ConfigError};

/// `AgentPreferencesSchema`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AgentPreferences {
    pub access_mode: AgentAccessMode,
    pub tool_approval_mode: ToolApprovalMode,
}

/// `AgentPreferencesUpdateSchema`: strict, so an unknown key is refused as Electron's parse does.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AgentPreferencesUpdate {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub access_mode: Option<AgentAccessMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub tool_approval_mode: Option<ToolApprovalMode>,
}

/// A stored value this build cannot read falls back to its default, the most restrictive
/// choice, which is also what the write gate enforces for it.
fn parse<T: serde::de::DeserializeOwned + Default>(stored: Option<String>) -> T {
    stored
        .and_then(|value| serde_json::from_value(Value::String(value)).ok())
        .unwrap_or_default()
}

pub fn agent_preferences(config: &AppConfig) -> AgentPreferences {
    let agent = config.agent();
    AgentPreferences {
        access_mode: parse(agent.access_mode),
        tool_approval_mode: parse(agent.tool_approval_mode),
    }
}

/// Writes the keys the update names in one config write, leaves every other `agent` key alone,
/// and returns the preferences as read back.
pub fn set_agent_preferences(
    config: &AppConfig,
    update: AgentPreferencesUpdate,
) -> Result<AgentPreferences, ConfigError> {
    let mut fields = Vec::new();
    if let Some(mode) = update.access_mode {
        fields.push(("accessMode", json!(mode)));
    }
    if let Some(mode) = update.tool_approval_mode {
        fields.push(("toolApprovalMode", json!(mode)));
    }
    config.set_agent_fields(fields)?;
    Ok(agent_preferences(config))
}

#[cfg(test)]
mod tests {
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
    fn nothing_chosen_reads_as_the_electron_defaults() {
        let (config, _dir) = config("{}");
        let preferences = agent_preferences(&config);
        assert_eq!(
            serde_json::to_value(preferences).expect("json"),
            json!({ "accessMode": "vault_only", "toolApprovalMode": "ask" })
        );
    }

    #[test]
    fn electron_written_values_are_read() {
        let (config, _dir) = config(
            r#"{"agent":{"accessMode":"computer_access","toolApprovalMode":"always_accept"}}"#,
        );
        assert_eq!(
            agent_preferences(&config),
            AgentPreferences {
                access_mode: AgentAccessMode::ComputerAccess,
                tool_approval_mode: ToolApprovalMode::AlwaysAccept,
            }
        );
    }

    #[test]
    fn an_unreadable_stored_value_falls_back_to_its_default() {
        let (config, _dir) =
            config(r#"{"agent":{"accessMode":"everything","toolApprovalMode":7}}"#);
        assert_eq!(agent_preferences(&config), AgentPreferences::default());
    }

    #[test]
    fn a_set_round_trips_in_electrons_keys_and_keeps_the_others() {
        let (config, dir) = config(
            r#"{"agent":{"disclosureAccepted":true,"alwaysAllowedTools":{"v":["t"]}},"other":1}"#,
        );
        let saved = set_agent_preferences(
            &config,
            AgentPreferencesUpdate {
                tool_approval_mode: Some(ToolApprovalMode::AlwaysAccept),
                ..AgentPreferencesUpdate::default()
            },
        )
        .expect("set");
        assert_eq!(
            saved,
            AgentPreferences {
                access_mode: AgentAccessMode::VaultOnly,
                tool_approval_mode: ToolApprovalMode::AlwaysAccept,
            }
        );
        let saved = set_agent_preferences(
            &config,
            AgentPreferencesUpdate {
                access_mode: Some(AgentAccessMode::ComputerAccess),
                ..AgentPreferencesUpdate::default()
            },
        )
        .expect("set");
        assert_eq!(saved, agent_preferences(&config));
        assert_eq!(
            on_disk(&dir),
            json!({
                "agent": {
                    "disclosureAccepted": true,
                    "alwaysAllowedTools": { "v": ["t"] },
                    "accessMode": "computer_access",
                    "toolApprovalMode": "always_accept"
                },
                "other": 1
            })
        );
    }

    #[test]
    fn the_update_takes_electrons_shape_and_refuses_unknown_keys() {
        let update: AgentPreferencesUpdate =
            serde_json::from_value(json!({ "accessMode": "computer_access" })).expect("parse");
        assert_eq!(update.access_mode, Some(AgentAccessMode::ComputerAccess));
        assert_eq!(update.tool_approval_mode, None);
        assert!(
            serde_json::from_value::<AgentPreferencesUpdate>(json!({ "mode": "ask" })).is_err()
        );
        assert!(
            serde_json::from_value::<AgentPreferencesUpdate>(json!({ "accessMode": "all" }))
                .is_err()
        );
    }
}
