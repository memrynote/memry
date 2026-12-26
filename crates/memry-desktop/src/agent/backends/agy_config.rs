//! The Antigravity CLI config each turn needs: the port of `cli/agy-config.ts`.
//!
//! agy has no per-run MCP config and no per-run permission flag: it reads
//! `<root>/config/mcp_config.json` at start, and its tool permissions come from a project file
//! picked with `--project`. Header values in that file are not environment-expanded, so the
//! `memry` entry is static and runs this app as a stdio bridge (`--mcp-bridge`) that takes the
//! turn's capability from its environment. In headless mode a tool that would prompt is denied,
//! so the project file grants `mcp(memry/*)` up front.
//!
//! The merge keeps every other server and every field of ours this version does not know, and
//! writes nothing when the content already matches. A file it cannot read is never treated as
//! empty: that write would delete the user's other servers.

use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use serde_json::{Map, Value, json};

use crate::agent::chat::{AgentAccessMode, AgentTurnPermissions};
use crate::vault::fs_atomic::atomic_write;

/// `AGY_MCP_SERVER_NAME`.
pub const AGY_MCP_SERVER_NAME: &str = "memry";
pub const AGY_VAULT_PROJECT_ID: &str = "memry-agent-vault";
pub const AGY_COMPUTER_PROJECT_ID: &str = "memry-agent-computer";
/// The hidden argument that runs the app as agy's stdio MCP bridge ([`super::agy_bridge`]).
pub const MCP_BRIDGE_ARG: &str = "--mcp-bridge";
/// Marks the entry as app-managed, so an overwrite of the user's own `memry` is logged.
const MANAGED_MARKER: &str = "memryManaged";
/// A larger `mcp_config.json` is refused, untouched, before it is read whole.
pub const MAX_MCP_CONFIG_BYTES: u64 = 8 * 1024 * 1024;

/// One read-merge-write at a time: two turns starting together must not each write the file
/// from what they read before the other's write.
static CONFIG_LOCK: Mutex<()> = Mutex::new(());

/// Where agy's config lives and what its `memry` entry runs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgyPaths {
    /// `~/.gemini` (`agyConfigRoot`).
    pub config_root: PathBuf,
    /// This app's executable, run as `<bridge> --mcp-bridge`.
    pub bridge: PathBuf,
}

impl AgyPaths {
    /// The user's `~/.gemini` and this executable. On Linux an AppImage's `current_exe` is a
    /// path inside its mount, gone after the app quits, so `APPIMAGE` names the image instead.
    pub fn from_process() -> std::io::Result<Self> {
        let home = std::env::home_dir()
            .ok_or_else(|| std::io::Error::new(ErrorKind::NotFound, "no home folder"))?;
        #[cfg(target_os = "linux")]
        let appimage = std::env::var_os("APPIMAGE").filter(|path| !path.is_empty());
        #[cfg(not(target_os = "linux"))]
        let appimage: Option<std::ffi::OsString> = None;
        let bridge = match appimage {
            Some(path) => PathBuf::from(path),
            None => std::env::current_exe()?,
        };
        Ok(Self {
            config_root: home.join(".gemini"),
            bridge,
        })
    }
}

/// `ensureAgyConfig`: registers the bridge in `mcp_config.json`, writes the turn's project file
/// and returns the project to select.
pub fn ensure_agy_config(
    paths: &AgyPaths,
    permissions: AgentTurnPermissions,
) -> Result<&'static str, String> {
    let _one = CONFIG_LOCK.lock().unwrap_or_else(PoisonError::into_inner);
    let config_dir = paths.config_root.join("config");
    let projects = config_dir.join("projects");
    std::fs::create_dir_all(&projects).map_err(|error| write_failed(&projects, &error))?;

    let entry = json!({
        "command": paths.bridge.to_string_lossy(),
        "args": [MCP_BRIDGE_ARG],
        "env": {},
        MANAGED_MARKER: true,
    });
    ensure_server_entry(&config_dir.join("mcp_config.json"), entry)?;

    let computer = permissions.access_mode == AgentAccessMode::ComputerAccess;
    let project_id = if computer {
        AGY_COMPUTER_PROJECT_ID
    } else {
        AGY_VAULT_PROJECT_ID
    };
    let file = projects.join(format!("{project_id}.json"));
    write_if_changed(&file, &pretty(&project_file(project_id, permissions)))?;
    Ok(project_id)
}

/// `projectFile` (`agy-config.ts:98-127`). Vault-only turns get no shell; computer-access
/// turns run with `--dangerously-skip-permissions`, so a deny list there would mislead.
/// `read_url` is the documented rule for fetching a URL.
fn project_file(project_id: &str, permissions: AgentTurnPermissions) -> Value {
    let computer = permissions.access_mode == AgentAccessMode::ComputerAccess;
    let mut allow = vec![format!("mcp({AGY_MCP_SERVER_NAME}/*)")];
    if permissions.web_search_enabled || computer {
        allow.push("read_url(*)".to_owned());
    }
    let mut grants = Map::new();
    grants.insert("allow".to_owned(), json!(allow));
    if !computer {
        grants.insert("deny".to_owned(), json!(["command(*)"]));
    }
    json!({
        "id": project_id,
        "name": if computer { "Memry Agent (computer access)" } else { "Memry Agent (vault only)" },
        "projectResources": {},
        "permissionGrants": { "permissionGrants": grants },
        "settings": {
            "fileAccessPolicy": if computer { "AGENT_SETTING_POLICY_ALLOW" } else { "AGENT_SETTING_POLICY_DENY" },
            "sandboxMode": !computer,
        },
        "isWorkspaceOnly": false,
    })
}

/// `ensureMcpServerEntry` (`agy-config.ts:129-146`).
fn ensure_server_entry(file: &Path, entry: Value) -> Result<(), String> {
    let mut root = match read_mcp_config(file)? {
        Some(Value::Object(root)) => root,
        _ => Map::new(),
    };
    // `insert` over an existing key keeps its place, so the user's key order survives.
    let mut servers = match root.get("mcpServers") {
        Some(Value::Object(servers)) => servers.clone(),
        _ => Map::new(),
    };
    let Value::Object(entry) = entry else {
        unreachable!("the entry is an object literal")
    };
    let merged = match servers.get(AGY_MCP_SERVER_NAME) {
        Some(Value::Object(current)) => {
            if same_entry(current, &entry) {
                return Ok(());
            }
            if current.get(MANAGED_MARKER) != Some(&Value::Bool(true)) {
                tracing::warn!(
                    scope = "AgentCli",
                    file = %file.display(),
                    "Replacing an existing \"memry\" MCP server with the app-managed bridge"
                );
            }
            // Keep what agy (or a newer Memry) wrote on our entry that this version does not know.
            let mut merged = current.clone();
            merged.extend(entry);
            merged
        }
        _ => entry,
    };
    servers.insert(AGY_MCP_SERVER_NAME.to_owned(), Value::Object(merged));
    root.insert("mcpServers".to_owned(), Value::Object(servers));
    write_if_changed(file, &pretty(&Value::Object(root)))
}

/// `sameEntry`: the command and arguments match and the entry's env is a subset of the file's.
fn same_entry(current: &Map<String, Value>, entry: &Map<String, Value>) -> bool {
    let env = current.get("env").and_then(Value::as_object);
    current.get("command") == entry.get("command")
        && current.get("args").is_some_and(Value::is_array)
        && current.get("args") == entry.get("args")
        && entry
            .get("env")
            .and_then(Value::as_object)
            .into_iter()
            .flatten()
            .all(|(key, value)| env.and_then(|env| env.get(key)) == Some(value))
}

/// `JSON.stringify(value, null, 2)` plus a newline.
fn pretty(value: &Value) -> String {
    let mut text = serde_json::to_string_pretty(value).unwrap_or_default();
    text.push('\n');
    text
}

/// `writeIfChanged`, atomically: a crash mid-write leaves the old file, never a torn one. A
/// symlinked file (a dotfiles checkout) is written at its target, so the link stays.
fn write_if_changed(file: &Path, content: &str) -> Result<(), String> {
    if std::fs::read_to_string(file).is_ok_and(|current| current == content) {
        return Ok(());
    }
    let target = match std::fs::symlink_metadata(file) {
        Ok(meta) if meta.file_type().is_symlink() => {
            std::fs::canonicalize(file).map_err(|error| write_failed(file, &error))?
        }
        _ => file.to_path_buf(),
    };
    atomic_write(&target, content.as_bytes())
        .map_err(|error| write_failed(file, &std::io::Error::other(error.to_string())))?;
    tracing::info!(scope = "AgentCli", file = %file.display(), "Updated agy config");
    Ok(())
}

fn write_failed(file: &Path, error: &std::io::Error) -> String {
    tracing::warn!(scope = "AgentCli", file = %file.display(), %error, "agy config write failed");
    format!(
        "Antigravity CLI failed to start: could not write {}: {error}",
        file.display()
    )
}

fn unreadable(file: &Path) -> String {
    format!(
        "Antigravity CLI's MCP config could not be read ({}). Fix or remove that file, then try again.",
        file.display()
    )
}

/// `readMcpConfig` (`agy-config.ts:172-202`): `None` for a missing or blank file. agy accepts
/// line and block comments and trailing commas, so both are stripped before the parse. Unlike
/// Electron, which reads any read failure as a missing file, only a missing file is one.
fn read_mcp_config(file: &Path) -> Result<Option<Value>, String> {
    let fail = |error: &dyn std::fmt::Display| {
        tracing::error!(scope = "AgentCli", file = %file.display(), %error, "Could not read agy MCP config");
        unreadable(file)
    };
    match std::fs::metadata(file) {
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(fail(&error)),
        Ok(meta) if meta.len() > MAX_MCP_CONFIG_BYTES => {
            return Err(fail(&format!("{} bytes", meta.len())));
        }
        Ok(_) => {}
    }
    let raw = match std::fs::read_to_string(file) {
        Ok(raw) => raw,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(fail(&error)),
    };
    if raw.trim().is_empty() {
        return Ok(None);
    }
    serde_json::from_str(&strip_jsonc(&raw))
        .map(Some)
        .map_err(|error| fail(&error))
}

/// Drops the line and block comments and the trailing commas agy accepts, outside strings only,
/// in one pass each. Electron's three regexes also cut a `//` inside a string value (`"a//b"`),
/// which corrupts the user's entry on the rewrite. An unterminated block comment is kept, so
/// the parse fails and the file stays as it is.
pub fn strip_jsonc(raw: &str) -> String {
    remove_trailing_commas(&remove_comments(raw))
}

fn remove_comments(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars().peekable();
    let mut in_string = false;
    while let Some(c) = chars.next() {
        if in_string {
            out.push(c);
            if c == '\\' {
                out.extend(chars.next());
            } else if c == '"' {
                in_string = false;
            }
            continue;
        }
        match (c, chars.peek()) {
            ('/', Some('/')) => {
                while chars
                    .next_if(|next| *next != '\n' && *next != '\r')
                    .is_some()
                {}
            }
            ('/', Some('*')) => {
                chars.next();
                let mut comment = String::new();
                let mut closed = false;
                while let Some(next) = chars.next() {
                    if next == '*' && chars.next_if_eq(&'/').is_some() {
                        closed = true;
                        break;
                    }
                    comment.push(next);
                }
                if !closed {
                    out.push_str("/*");
                    out.push_str(&comment);
                }
            }
            _ => {
                in_string = c == '"';
                out.push(c);
            }
        }
    }
    out
}

fn remove_trailing_commas(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut in_string = false;
    let mut rest = text.char_indices().peekable();
    while let Some((index, c)) = rest.next() {
        if in_string {
            out.push(c);
            if c == '\\' {
                out.extend(rest.next().map(|(_, escaped)| escaped));
            } else if c == '"' {
                in_string = false;
            }
            continue;
        }
        if c == ',' {
            let after = text[index + 1..].trim_start();
            if after.starts_with('}') || after.starts_with(']') {
                continue;
            }
        }
        in_string = c == '"';
        out.push(c);
    }
    out
}

#[cfg(test)]
#[path = "agy_config_tests.rs"]
mod tests;
