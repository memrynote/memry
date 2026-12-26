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
    use std::sync::Arc;

    use super::*;
    use crate::agent::mcp::{McpEndpoint, McpEndpoints};

    const VAULT_A: &str = "35401a5e-46ce-49ce-a18f-88a6f58d2678";
    const VAULT_B: &str = "0b7c2f4e-1d2a-4c3b-9e8f-7a6b5c4d3e2f";

    struct NoMcp;

    impl McpEndpoints for NoMcp {
        fn endpoint(&self) -> Option<McpEndpoint> {
            None
        }
    }

    /// The backends of an app whose data folder is `user_data`, with Claude Code's config in
    /// `claude`.
    fn backends(user_data: &Path, claude: &Path) -> CliBackends {
        let config = crate::agent::backends::CliConfig {
            workdirs: user_data.join("agent-workdirs"),
            path: None,
            claude_config: Some(claude.to_path_buf()),
            agy: None,
        };
        CliBackends::new(config, Arc::new(NoMcp))
    }

    /// `ensureAgentWorkdir`: the folder a turn's `prepare` creates.
    fn ensure(user_data: &Path, vault_id: &str) -> PathBuf {
        let dir = agent_workdir(&user_data.join("agent-workdirs"), vault_id);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn names(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }

    fn project_key(dir: &Path) -> String {
        claude_project_key(&std::fs::canonicalize(dir).unwrap())
    }

    // workdir.test.ts:84
    #[tokio::test]
    async fn clear_deletes_one_vaults_folder_and_claude_project_memory_and_nothing_else() {
        let root = tempfile::tempdir().unwrap();
        let user_data = root.path().join("user-data");
        let claude = root.path().join("claude");
        let own = ensure(&user_data, VAULT_A);
        let other = ensure(&user_data, VAULT_B);
        assert_eq!(own, user_data.join("agent-workdirs").join(VAULT_A));
        for dir in [&own, &other] {
            std::fs::write(dir.join("CLAUDE.md"), "remembered").unwrap();
            let memory = claude
                .join("projects")
                .join(project_key(dir))
                .join("memory");
            std::fs::create_dir_all(&memory).unwrap();
            std::fs::write(memory.join("MEMORY.md"), "remembered").unwrap();
        }
        let other_key = project_key(&other);

        backends(&user_data, &claude)
            .clear_memory(VAULT_A)
            .await
            .unwrap();

        assert_eq!(names(&user_data.join("agent-workdirs")), [VAULT_B]);
        assert_eq!(names(&claude.join("projects")), [other_key]);
    }

    // workdir.test.ts:106
    #[tokio::test]
    async fn clear_leaves_claude_projects_alone_past_the_200_character_key_limit() {
        let root = tempfile::tempdir().unwrap();
        let user_data = root.path().join("a".repeat(120)).join("b".repeat(120));
        let claude = root.path().join("claude");
        let dir = ensure(&user_data, "vault-a");
        let key = project_key(&dir);
        assert!(key.len() > CLAUDE_PROJECT_KEY_MAX_LENGTH);
        // Claude Code's own name for such a folder: the first 200 characters and a hash.
        let hashed = format!("{}-1x2y3z", &key[..CLAUDE_PROJECT_KEY_MAX_LENGTH]);
        std::fs::create_dir_all(claude.join("projects").join(&hashed)).unwrap();

        backends(&user_data, &claude)
            .clear_memory("vault-a")
            .await
            .unwrap();

        assert_eq!(
            names(&user_data.join("agent-workdirs")),
            Vec::<String>::new()
        );
        assert_eq!(names(&claude.join("projects")), [hashed]);
    }

    // workdir.test.ts:121
    #[tokio::test]
    async fn a_hostile_vault_id_stays_inside_agent_workdirs_and_deletes_nothing_outside() {
        for vault_id in ["..", "../..", "a/b", "/etc", "."] {
            let root = tempfile::tempdir().unwrap();
            let user_data = root.path().join("user-data");
            let claude = root.path().join("claude");
            std::fs::create_dir_all(&user_data).unwrap();
            std::fs::write(user_data.join("memry-data.db"), "notes").unwrap();

            let dir = ensure(&user_data, vault_id);
            backends(&user_data, &claude)
                .clear_memory(vault_id)
                .await
                .unwrap();

            assert_eq!(
                dir.parent(),
                Some(user_data.join("agent-workdirs").as_path()),
                "{vault_id:?}"
            );
            assert_eq!(
                names(&user_data),
                ["agent-workdirs", "memry-data.db"],
                "{vault_id:?}"
            );
        }
    }

    // workdir.test.ts:138
    #[test]
    fn two_casings_of_one_vault_uuid_map_to_one_folder() {
        let workdirs = Path::new("/user-data/agent-workdirs");
        let folder = workdirs.join("35401a5e-46ce-49ce-a18f-88a6f58d2678");
        assert_eq!(
            agent_workdir(workdirs, "35401A5E-46CE-49CE-A18F-88A6F58D2678"),
            folder
        );
        assert_eq!(
            agent_workdir(workdirs, "35401a5e-46ce-49ce-a18f-88a6f58d2678"),
            folder
        );
    }

    // workdir.test.ts:149
    #[tokio::test]
    async fn clear_succeeds_when_the_vault_has_no_agent_memory_yet() {
        let root = tempfile::tempdir().unwrap();
        let user_data = root.path().join("user-data");
        let claude = root.path().join("claude");
        backends(&user_data, &claude)
            .clear_memory("vault-a")
            .await
            .unwrap();
    }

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
