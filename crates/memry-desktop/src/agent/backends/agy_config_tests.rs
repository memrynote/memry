//! Ported from `cli/__tests__/agy-config.test.ts`, plus the guards of a file the user owns:
//! an oversized, too deep or unreadable `mcp_config.json` is left as it is.

use memry_test_kit::{on_small_stack, proptest_config};
use proptest::prelude::*;
use serde_json::{Value, json};

use super::*;

const BRIDGE: &str = "/Applications/MemryNote.app/Contents/MacOS/MemryNote";

struct Root {
    dir: tempfile::TempDir,
}

impl Root {
    fn new() -> Self {
        Self {
            dir: tempfile::tempdir().unwrap(),
        }
    }

    fn paths(&self) -> AgyPaths {
        AgyPaths {
            config_root: self.dir.path().to_path_buf(),
            bridge: PathBuf::from(BRIDGE),
        }
    }

    fn mcp(&self) -> PathBuf {
        self.dir.path().join("config").join("mcp_config.json")
    }

    fn project(&self, id: &str) -> PathBuf {
        self.dir
            .path()
            .join("config")
            .join("projects")
            .join(format!("{id}.json"))
    }

    fn write_mcp(&self, content: &str) {
        std::fs::create_dir_all(self.mcp().parent().unwrap()).unwrap();
        std::fs::write(self.mcp(), content).unwrap();
    }

    fn ensure(&self, access_mode: AgentAccessMode, web: bool) -> Result<&'static str, String> {
        ensure_agy_config(
            &self.paths(),
            AgentTurnPermissions {
                access_mode,
                web_search_enabled: web,
            },
        )
    }

    fn vault_turn(&self) -> Result<&'static str, String> {
        self.ensure(AgentAccessMode::VaultOnly, false)
    }
}

fn read_json(path: &Path) -> Value {
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

#[test]
fn registers_the_bridge_without_secrets_and_selects_the_vault_only_project() {
    let root = Root::new();
    assert_eq!(root.vault_turn().unwrap(), AGY_VAULT_PROJECT_ID);

    let raw = std::fs::read_to_string(root.mcp()).unwrap();
    assert!(!raw.contains("MEMRY_AGENT_TOKEN") && !raw.contains("MEMRY_AGENT_TURN"));
    assert!(!raw.contains("Bearer"));
    assert_eq!(
        read_json(&root.mcp()),
        json!({ "mcpServers": { "memry": {
            "command": BRIDGE, "args": ["--mcp-bridge"], "env": {}, "memryManaged": true
        } } })
    );
    assert_eq!(
        read_json(&root.project(AGY_VAULT_PROJECT_ID)),
        json!({
            "id": "memry-agent-vault",
            "name": "Memry Agent (vault only)",
            "projectResources": {},
            "permissionGrants": { "permissionGrants": { "allow": ["mcp(memry/*)"], "deny": ["command(*)"] } },
            "settings": { "fileAccessPolicy": "AGENT_SETTING_POLICY_DENY", "sandboxMode": true },
            "isWorkspaceOnly": false
        })
    );
}

#[test]
fn keeps_every_other_server_and_the_key_order_the_user_wrote() {
    let root = Root::new();
    root.write_mcp(
        r#"{"zeta":1,"mcpServers":{"linter":{"command":"npx","args":["-y","linter-mcp"],"enabledTools":["lint"]}},"alpha":2}"#,
    );
    root.vault_turn().unwrap();

    let config = read_json(&root.mcp());
    assert_eq!(
        config["mcpServers"]["linter"],
        json!({ "command": "npx", "args": ["-y", "linter-mcp"], "enabledTools": ["lint"] })
    );
    assert_eq!(config["mcpServers"]["memry"]["command"], BRIDGE);
    let keys: Vec<&String> = config.as_object().unwrap().keys().collect();
    assert_eq!(keys, ["zeta", "mcpServers", "alpha"]);
}

#[test]
fn preserves_fields_a_newer_client_wrote_on_our_own_entry_and_replaces_electrons_bridge() {
    let root = Root::new();
    // The entry Electron writes: its own binary run as node on the bridge script.
    root.write_mcp(
        &json!({ "mcpServers": { "memry": {
            "command": "/Applications/MemryNote.app/Contents/MacOS/MemryNote",
            "args": ["/Applications/MemryNote.app/out/main/agy-mcp-bridge.js"],
            "env": { "ELECTRON_RUN_AS_NODE": "1" },
            "memryManaged": true,
            "timeoutSeconds": 120
        } } })
        .to_string(),
    );
    root.vault_turn().unwrap();

    assert_eq!(
        read_json(&root.mcp())["mcpServers"]["memry"],
        json!({
            "command": BRIDGE,
            "args": ["--mcp-bridge"],
            "env": {},
            "memryManaged": true,
            "timeoutSeconds": 120
        })
    );
}

#[test]
fn reads_a_config_that_uses_comments_and_trailing_commas() {
    let root = Root::new();
    root.write_mcp(
        "{\n  // agy tolerates comments here\n  /* and blocks */\n  \"mcpServers\": {\n    \"linter\": { \"command\": \"npx\", \"args\": [\"http://x\"] },\n  }\n}",
    );
    root.vault_turn().unwrap();

    let servers = &read_json(&root.mcp())["mcpServers"];
    assert_eq!(servers["linter"]["args"], json!(["http://x"]));
    assert_eq!(servers["memry"]["command"], BRIDGE);
}

#[test]
fn refuses_to_clobber_a_config_it_cannot_parse() {
    let root = Root::new();
    root.write_mcp(r#"{ "mcpServers": { "linter": "#);

    let error = root.vault_turn().unwrap_err();

    assert!(error.contains("could not be read"), "{error}");
    assert!(error.contains("mcp_config.json"), "{error}");
    assert_eq!(
        std::fs::read_to_string(root.mcp()).unwrap(),
        r#"{ "mcpServers": { "linter": "#
    );
}

#[test]
fn refuses_an_oversized_config_untouched() {
    let root = Root::new();
    let big = format!(
        r#"{{"mcpServers":{{}},"pad":"{}"}}"#,
        "x".repeat(usize::try_from(MAX_MCP_CONFIG_BYTES).unwrap())
    );
    root.write_mcp(&big);

    assert!(root.vault_turn().unwrap_err().contains("could not be read"));
    assert_eq!(
        std::fs::read_to_string(root.mcp()).unwrap().len(),
        big.len()
    );
}

#[test]
fn a_deeply_nested_config_fails_closed_on_a_small_stack() {
    let root = Root::new();
    let deep = format!(
        r#"{{"mcpServers":{{}},"x":{}{}}}"#,
        "[".repeat(100_000),
        "]".repeat(100_000)
    );
    root.write_mcp(&deep);
    let paths = root.paths();

    let outcome =
        on_small_stack(move || ensure_agy_config(&paths, AgentTurnPermissions::default()));

    assert!(outcome.unwrap_err().contains("could not be read"));
    assert_eq!(std::fs::read_to_string(root.mcp()).unwrap(), deep);
}

#[test]
fn an_unreadable_config_is_never_treated_as_empty() {
    let root = Root::new();
    // A folder where the file should be cannot be read as a file: Electron's `readFile` fails
    // and its catch treats that as a missing file.
    std::fs::create_dir_all(root.mcp()).unwrap();
    std::fs::write(root.mcp().join("keep"), "x").unwrap();
    assert!(root.vault_turn().unwrap_err().contains("could not be read"));
    assert!(root.mcp().join("keep").exists());
}

#[cfg(unix)]
#[test]
fn a_symlinked_config_is_updated_at_its_target() {
    let root = Root::new();
    let dotfiles = tempfile::tempdir().unwrap();
    let target = dotfiles.path().join("mcp_config.json");
    std::fs::write(&target, r#"{"mcpServers":{"linter":{"command":"npx"}}}"#).unwrap();
    std::fs::create_dir_all(root.mcp().parent().unwrap()).unwrap();
    std::os::unix::fs::symlink(&target, root.mcp()).unwrap();

    root.vault_turn().unwrap();

    assert!(
        std::fs::symlink_metadata(root.mcp())
            .unwrap()
            .file_type()
            .is_symlink()
    );
    assert_eq!(read_json(&target)["mcpServers"]["memry"]["command"], BRIDGE);
    assert_eq!(read_json(&target)["mcpServers"]["linter"]["command"], "npx");
}

#[test]
fn leaves_the_files_untouched_on_a_second_identical_call() {
    let root = Root::new();
    root.vault_turn().unwrap();
    let mcp = std::fs::metadata(root.mcp()).unwrap().modified().unwrap();
    let first = std::fs::read_to_string(root.mcp()).unwrap();
    std::thread::sleep(std::time::Duration::from_millis(20));

    root.vault_turn().unwrap();

    assert_eq!(std::fs::read_to_string(root.mcp()).unwrap(), first);
    assert_eq!(
        std::fs::metadata(root.mcp()).unwrap().modified().unwrap(),
        mcp
    );
}

#[test]
fn computer_access_selects_its_own_project_with_no_shell_deny_rule() {
    let root = Root::new();
    assert_eq!(
        root.ensure(AgentAccessMode::ComputerAccess, false).unwrap(),
        AGY_COMPUTER_PROJECT_ID
    );
    let project = read_json(&root.project(AGY_COMPUTER_PROJECT_ID));
    assert_eq!(
        project["permissionGrants"]["permissionGrants"],
        json!({ "allow": ["mcp(memry/*)", "read_url(*)"] })
    );
    assert_eq!(project["settings"]["sandboxMode"], false);
    assert_eq!(
        project["settings"]["fileAccessPolicy"],
        "AGENT_SETTING_POLICY_ALLOW"
    );
}

#[test]
fn grants_url_reads_only_when_web_search_is_enabled() {
    let root = Root::new();
    root.ensure(AgentAccessMode::VaultOnly, true).unwrap();
    assert_eq!(
        read_json(&root.project(AGY_VAULT_PROJECT_ID))["permissionGrants"]["permissionGrants"]["allow"],
        json!(["mcp(memry/*)", "read_url(*)"])
    );
}

#[test]
fn strips_comments_and_trailing_commas_outside_strings_only() {
    assert_eq!(
        strip_jsonc("{\"a\": \"http://x\", // c\n \"b\": [1,], /* d */ }"),
        "{\"a\": \"http://x\", \n \"b\": [1]  }"
    );
    // Inside a string nothing is a comment or a trailing comma.
    let kept = r#"{"a": "x//y", "b": "/* z */", "c": ",]", "d": "\"//"}"#;
    assert_eq!(strip_jsonc(kept), kept);
    // An unterminated block comment stays, so the parse fails and the file is left alone.
    assert_eq!(strip_jsonc("{} /* open"), "{} /* open");
}

fn server() -> impl Strategy<Value = Value> {
    (
        "[a-z]{1,8}",
        prop::collection::vec("[ -~]{0,12}", 0..4),
        any::<bool>(),
    )
        .prop_map(
            |(command, args, flag)| json!({ "command": command, "args": args, "disabled": flag }),
        )
}

proptest! {
    #![proptest_config(proptest_config(64))]

    /// Whatever servers the user has, a turn adds ours, keeps theirs as they were, and a second
    /// turn writes nothing.
    #[test]
    fn the_merge_keeps_user_servers_and_is_idempotent(
        servers in prop::collection::btree_map("[a-zA-Z0-9_-]{1,10}", server(), 0..6),
    ) {
        let root = Root::new();
        let mut servers: Map<String, Value> = servers.into_iter().collect();
        servers.remove(AGY_MCP_SERVER_NAME);
        root.write_mcp(&json!({ "mcpServers": servers }).to_string());

        root.vault_turn().unwrap();
        let first = std::fs::read_to_string(root.mcp()).unwrap();
        root.vault_turn().unwrap();

        prop_assert_eq!(&std::fs::read_to_string(root.mcp()).unwrap(), &first);
        let written: Value = serde_json::from_str(&first).unwrap();
        for (name, server) in &servers {
            prop_assert_eq!(&written["mcpServers"][name], server);
        }
        prop_assert_eq!(&written["mcpServers"]["memry"]["command"], BRIDGE);
    }
}
