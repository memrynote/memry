//! Unit tests for live CLI model discovery parsers, caching, and fake-CLI execution.

use serde_json::json;

use super::*;

#[test]
fn codex_parser_puts_default_first_and_skips_hidden_and_duplicates() {
    let response = json!({
        "jsonrpc": "2.0",
        "id": 2,
        "result": {
            "data": [
                { "id": "gpt-6.2-sol", "displayName": "GPT-6.2-Sol", "isDefault": false, "hidden": false },
                { "id": "gpt-reserve", "displayName": "GPT-Reserve", "isDefault": false, "hidden": true },
                { "id": "gpt-6.3-astra", "displayName": "GPT-6.3-Astra", "isDefault": true, "hidden": false },
                { "id": "gpt-6.2-sol", "displayName": "Duplicate", "isDefault": false, "hidden": false },
                { "id": "gpt-6.1-terra", "displayName": "GPT-6.1 Terra" }
            ]
        }
    });
    assert_eq!(
        parse_codex_model_list(&response),
        vec![
            AgentBackendModelOption {
                id: "gpt-6.3-astra".into(),
                label: "GPT-6.3-Astra".into(),
            },
            AgentBackendModelOption {
                id: "gpt-6.2-sol".into(),
                label: "GPT-6.2-Sol".into(),
            },
            AgentBackendModelOption {
                id: "gpt-6.1-terra".into(),
                label: "GPT-6.1 Terra".into(),
            },
        ]
    );
}

#[test]
fn agy_parser_handles_tsv_aligned_columns_ansi_and_spinner_prefixes() {
    let stdout = "\r\x1b[36m⠋ Fetching...\x1b[0m\rgemini-4-neon-high\tGemini Neon (High)\n\
                  gemini-4-carbon-medium   Gemini Carbon (Medium)\n\
                  gemini-4-neon-high\tDuplicate\n\
                  \n\
                  not a valid id line\n\
                  claude-opus-5-5-high\tClaude Opus 5.5 (High)\n";
    assert_eq!(
        parse_agy_models_output(stdout),
        vec![
            AgentBackendModelOption {
                id: "gemini-4-neon-high".into(),
                label: "Gemini Neon (High)".into(),
            },
            AgentBackendModelOption {
                id: "gemini-4-carbon-medium".into(),
                label: "Gemini Carbon (Medium)".into(),
            },
            AgentBackendModelOption {
                id: "claude-opus-5-5-high".into(),
                label: "Claude Opus 5.5 (High)".into(),
            },
        ]
    );
}

#[test]
fn claude_merge_enriches_aliases_preserves_gated_tiers_and_skips_overflow_and_default() {
    let response = json!({
        "type": "control_response",
        "request_id": "memry-models",
        "response": {
            "subtype": "success",
            "response": {
                "models": [
                    { "value": "default", "displayName": "Default (recommended)" },
                    { "value": "sonnet", "displayName": "Sonnet 5.6" },
                    { "value": "haiku", "displayName": "Haiku 5.5" },
                    { "value": "claude-sonnet-5-5", "displayName": "Sonnet 5.5" },
                    { "value": "claude-sonnet-5", "displayName": "Sonnet 5", "overflow": true }
                ]
            }
        }
    });
    assert_eq!(
        merge_claude_live_models(&response),
        Some(vec![
            AgentBackendModelOption {
                id: "fable".into(),
                label: "Fable".into(),
            },
            AgentBackendModelOption {
                id: "opus".into(),
                label: "Opus".into(),
            },
            AgentBackendModelOption {
                id: "sonnet".into(),
                label: "Sonnet 5.6".into(),
            },
            AgentBackendModelOption {
                id: "haiku".into(),
                label: "Haiku 5.5".into(),
            },
            AgentBackendModelOption {
                id: "claude-sonnet-5-5".into(),
                label: "Sonnet 5.5".into(),
            },
        ])
    );
    assert_eq!(
        merge_claude_live_models(
            &json!({ "type": "control_response", "response": { "subtype": "error" } })
        ),
        None
    );
}

#[cfg(unix)]
#[tokio::test]
async fn live_discovery_reads_fake_codex_agy_and_claude_clis_and_caches_until_invalidated() {
    use std::os::unix::fs::PermissionsExt as _;

    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path().join("bin");
    std::fs::create_dir(&bin).unwrap();
    let count_file = dir.path().join("agy-calls.txt");

    let write_script = |name: &str, body: &str| {
        let path = bin.join(name);
        std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    };

    write_script(
        "codex",
        r#"if [ "$1" = "--version" ]; then echo "codex-cli 0.179.0"; exit 0; fi
if [ "$1" = "app-server" ]; then
  while IFS= read -r line; do
    case "$line" in
      *'"initialize"'*) echo '{"jsonrpc":"2.0","id":1,"result":{"serverInfo":{"name":"codex"}}}' ;;
      *'"model/list"'*) echo '{"jsonrpc":"2.0","id":2,"result":{"data":[{"id":"gpt-6.3-astra","displayName":"GPT-6.3-Astra","isDefault":true},{"id":"gpt-6.2-sol","displayName":"GPT-6.2-Sol","isDefault":false}]}}'; exit 0 ;;
    esac
  done
fi"#,
    );

    write_script(
        "agy",
        &format!(
            r#"if [ "$1" = "--version" ]; then echo "1.6.1"; exit 0; fi
if [ "$1" = "models" ]; then
  echo x >> "{}"
  printf 'gemini-4-neon-high\tGemini Neon (High)\n'
  printf 'gemini-4-carbon-medium\tGemini Carbon (Medium)\n'
fi"#,
            count_file.display()
        ),
    );

    write_script(
        "claude",
        r#"if [ "$1" = "--version" ]; then echo "2.1.354 (Claude Code)"; exit 0; fi
while IFS= read -r line; do
  case "$line" in
    *'"initialize"'*)
      echo '{"type":"control_response","request_id":"memry-models","response":{"response":{"models":[{"value":"sonnet","displayName":"Sonnet 5.6"},{"value":"opus","displayName":"Opus 5.6"}]}}}'
      exit 0
      ;;
  esac
done"#,
    );

    let path_var = bin.into_os_string();
    let catalog = ModelCatalog::default();
    let processes = CliProcesses::default();
    let codex_detector = Detector::new(CODEX);
    let agy_detector = Detector::new(AGY);
    let claude_detector = Detector::new(CLAUDE);

    let codex = catalog
        .list(
            AgentCliBackendId::CodexCli,
            &codex_detector,
            path_var.clone(),
            false,
            &processes,
        )
        .await;
    assert_eq!(
        codex.models,
        vec![
            AgentBackendModelOption {
                id: "gpt-6.3-astra".into(),
                label: "GPT-6.3-Astra".into(),
            },
            AgentBackendModelOption {
                id: "gpt-6.2-sol".into(),
                label: "GPT-6.2-Sol".into(),
            },
        ]
    );

    let agy_first = catalog
        .list(
            AgentCliBackendId::AntigravityCli,
            &agy_detector,
            path_var.clone(),
            false,
            &processes,
        )
        .await;
    let agy_second = catalog
        .list(
            AgentCliBackendId::AntigravityCli,
            &agy_detector,
            path_var.clone(),
            false,
            &processes,
        )
        .await;
    assert_eq!(agy_first, agy_second);
    assert_eq!(agy_first.models.len(), 2);
    assert_eq!(
        std::fs::read_to_string(&count_file)
            .unwrap()
            .lines()
            .count(),
        1
    );

    catalog.invalidate(AgentCliBackendId::AntigravityCli);
    let _ = catalog
        .list(
            AgentCliBackendId::AntigravityCli,
            &agy_detector,
            path_var.clone(),
            false,
            &processes,
        )
        .await;
    assert_eq!(
        std::fs::read_to_string(&count_file)
            .unwrap()
            .lines()
            .count(),
        2
    );

    let claude = catalog
        .list(
            AgentCliBackendId::ClaudeCli,
            &claude_detector,
            path_var,
            false,
            &processes,
        )
        .await;
    assert_eq!(claude.models[0].id, "fable");
    assert_eq!(claude.models[1].label, "Opus 5.6");
    assert_eq!(claude.models[2].label, "Sonnet 5.6");
    assert_eq!(claude.models[3].id, "haiku");
}

#[test]
fn parser_rejects_option_like_ids_and_strips_osc_sequences() {
    use super::super::model_discovery_parse::{is_valid_model_id, strip_ansi};

    assert!(!is_valid_model_id("--dangerously-skip-permissions"));
    assert!(!is_valid_model_id("-x"));
    assert!(is_valid_model_id("gpt-6.3-astra"));
    assert_eq!(
        strip_ansi("\x1b]8;;https://example.com\x07Gemini\x1b]8;;\x1b\\\x00"),
        "Gemini"
    );
    let response = json!({
        "result": {
            "data": [
                { "id": "--bad-flag", "displayName": "Bad" },
                { "id": "gpt-6.3-astra", "displayName": "GPT-6.3\x07-Astra" }
            ]
        }
    });
    assert_eq!(
        parse_codex_model_list(&response),
        vec![AgentBackendModelOption {
            id: "gpt-6.3-astra".into(),
            label: "GPT-6.3-Astra".into(),
        }]
    );
}
