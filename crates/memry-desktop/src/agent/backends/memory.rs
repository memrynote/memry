//! Clearing what the agent CLIs remember about one vault: `clearAgentMemory` of Electron's
//! `agent/cli/workdir.ts:51-65`. Claude Code keeps its project memory under its config folder,
//! keyed by the physical path of the folder it ran in; the vault's agent folder holds the rest.

use std::ffi::OsString;
use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

use super::{CliBackends, agent_workdir};

/// Claude Code hashes project keys past this length, and the hash is internal to the CLI
/// (`CLAUDE_PROJECT_KEY_MAX_LENGTH`).
pub const CLAUDE_PROJECT_KEY_MAX_LENGTH: usize = 200;

/// Windows keeps a folder busy for a moment after the process inside it exits, so one removal
/// can fail; Node's `rm` retries 5 times, 200 ms apart (`REMOVE_DIR_OPTIONS`).
const REMOVE_RETRIES: u32 = 5;
const REMOVE_RETRY_DELAY: Duration = Duration::from_millis(200);

/// Claude Code's config folder: `CLAUDE_CONFIG_DIR`, else `~/.claude`.
pub fn claude_config_dir() -> Option<PathBuf> {
    claude_config_dir_from(std::env::var_os("CLAUDE_CONFIG_DIR"), std::env::home_dir())
}

fn claude_config_dir_from(configured: Option<OsString>, home: Option<PathBuf>) -> Option<PathBuf> {
    configured
        .filter(|dir| !dir.is_empty())
        .map(PathBuf::from)
        .or_else(|| home.map(|home| home.join(".claude")))
}

/// The name Claude Code files a project under: every character of the physical path that is
/// not an ASCII letter or digit becomes `-`, one per UTF-16 unit as the CLI's JavaScript
/// counts them.
pub fn claude_project_key(physical_dir: &Path) -> String {
    let text = physical_dir.to_string_lossy();
    let text = text
        .strip_prefix(r"\\?\UNC\")
        .map(|rest| format!(r"\\{rest}"))
        .unwrap_or_else(|| text.strip_prefix(r"\\?\").unwrap_or(&text).to_owned());
    let mut key = String::with_capacity(text.len());
    for c in text.chars() {
        if c.is_ascii_alphanumeric() {
            key.push(c);
        } else {
            key.extend(std::iter::repeat_n('-', c.len_utf16()));
        }
    }
    key
}

impl CliBackends {
    /// Deletes Claude Code's project memory for the vault's agent folder, then the folder. A
    /// folder path too long to name its project leaves that memory in place, with a warning.
    pub async fn clear_memory(&self, vault_id: &str) -> io::Result<()> {
        let root = &self.env.config.workdirs;
        let dir = agent_workdir(root, vault_id);
        // The folder is deleted recursively, so it must never resolve outside its root.
        if dir.parent() != Some(root.as_path()) {
            return Err(io::Error::other(
                "Agent folder resolves outside agent-workdirs",
            ));
        }
        let physical = tokio::fs::canonicalize(&dir)
            .await
            .unwrap_or_else(|_| dir.clone());
        let key = claude_project_key(&physical);
        if key.encode_utf16().count() > CLAUDE_PROJECT_KEY_MAX_LENGTH {
            tracing::warn!(
                scope = "AgentCli:Workdir",
                "Agent folder path is too long to locate its Claude Code project memory"
            );
        } else if let Some(config) = &self.env.config.claude_config {
            remove_dir(&config.join("projects").join(key)).await?;
        } else {
            tracing::warn!(
                scope = "AgentCli:Workdir",
                "No home folder; Claude Code project memory left in place"
            );
        }
        remove_dir(&dir).await
    }
}

/// `rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })`.
async fn remove_dir(dir: &Path) -> io::Result<()> {
    let mut attempt = 0;
    loop {
        match tokio::fs::remove_dir_all(dir).await {
            Ok(()) => return Ok(()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(error) if attempt < REMOVE_RETRIES && retryable(&error) => {
                attempt += 1;
                tokio::time::sleep(REMOVE_RETRY_DELAY).await;
            }
            Err(error) => return Err(error),
        }
    }
}

fn retryable(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::PermissionDenied
            | io::ErrorKind::ResourceBusy
            | io::ErrorKind::DirectoryNotEmpty
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_project_key_dashes_every_non_alphanumeric_utf16_unit() {
        assert_eq!(
            claude_project_key(Path::new("/Users/k/Library/agent-workdirs/ab_c")),
            "-Users-k-Library-agent-workdirs-ab-c"
        );
        // An astral character is two UTF-16 units in Claude Code's JavaScript.
        assert_eq!(claude_project_key(Path::new("/a/\u{1F600}é")), "-a----");
        // std's verbatim prefix is not part of the path Node's realpath gives.
        assert_eq!(
            claude_project_key(Path::new(r"\\?\C:\Users\k\agent-workdirs\x")),
            "C--Users-k-agent-workdirs-x"
        );
        assert_eq!(
            claude_project_key(Path::new(r"\\?\UNC\srv\share\x")),
            "--srv-share-x"
        );
    }

    #[test]
    fn the_config_folder_is_the_env_override_else_dot_claude_in_home() {
        let home = Some(PathBuf::from("/home/k"));
        assert_eq!(
            claude_config_dir_from(Some("/cfg".into()), home.clone()),
            Some(PathBuf::from("/cfg"))
        );
        assert_eq!(
            claude_config_dir_from(Some("".into()), home.clone()),
            Some(PathBuf::from("/home/k/.claude"))
        );
        assert_eq!(claude_config_dir_from(None, None), None);
    }
}
