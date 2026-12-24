//! Quit's agent CLI kill-all (#3545): `stop-utility-processes` kills every CLI the agent backends
//! started and waits until each is reaped, as Electron's `killAll` does before main exits
//! (`runtime.ts:338-361`). A CLI the quit leaves running is reparented to init and lives on.
#![cfg(unix)]

use std::sync::Arc;
use std::time::Duration;

use memry_desktop::agent::backends::{CliBackends, CliConfig, stop_agent_clis};
use memry_desktop::agent::chat::{AgentBackendId, AgentBackendOptions, BackendEvents, OneShotRun};
use memry_desktop::agent::mcp::{McpEndpoint, McpEndpoints};
use memry_desktop::shell::shutdown::{
    BUDGET, SequenceStatus, ShutdownContext, ShutdownReason, ShutdownRegistry,
    run_shutdown_sequence,
};
use tokio_util::sync::CancellationToken;

/// A one-shot run reaches no vault MCP server.
struct NoMcp;

impl McpEndpoints for NoMcp {
    fn endpoint(&self) -> Option<McpEndpoint> {
        None
    }
}

/// `bin/claude` and the pid it records.
struct Cli {
    dir: tempfile::TempDir,
    backends: Arc<CliBackends>,
}

impl Cli {
    /// A fake `claude` that records its pid, runs `before` (a `trap`), then sleeps.
    fn new(before: &str) -> Self {
        use std::os::unix::fs::PermissionsExt as _;
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join("bin");
        std::fs::create_dir(&bin).unwrap();
        let out = dir.path().display();
        let script = format!(
            r#"#!/bin/sh
PATH=/bin:/usr/bin
if [ "$1" = "--version" ]; then echo "2.1.5 (Claude Code)"; exit 0; fi
cat > /dev/null
{before}
echo $$ > '{out}/cli.pid.tmp' && mv '{out}/cli.pid.tmp' '{out}/cli.pid'
exec sleep 600
"#
        );
        let path = bin.join("claude");
        std::fs::write(&path, script).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        let config = CliConfig {
            workdirs: dir.path().join("agent-workdirs"),
            path: Some(bin.into_os_string()),
            claude_config: None,
            agy: None,
        };
        let backends = Arc::new(CliBackends::new(config, Arc::new(NoMcp)));
        Self { dir, backends }
    }

    /// Starts a title run (`generateTitle`) under `cancel` and returns its stream, which the
    /// caller holds: dropping it stops the run.
    async fn start(&self, cancel: CancellationToken) -> BackendEvents {
        let backend = memry_desktop::agent::chat::ChatBackends::get(
            &*self.backends,
            AgentBackendId::ClaudeCli,
        )
        .unwrap();
        let mut options = AgentBackendOptions::default_backend();
        options.backend = AgentBackendId::ClaudeCli;
        backend
            .run_oneshot(OneShotRun {
                prompt: "title this".into(),
                vault_id: "0f6c7d0e-6a39-4f1e-9a57-3b8f3f0d9c11".into(),
                options,
                cancel,
            })
            .await
            .unwrap()
    }

    /// The CLI's pid, once it has started.
    async fn pid(&self) -> String {
        let file = self.dir.path().join("cli.pid");
        loop {
            if let Ok(pid) = std::fs::read_to_string(&file) {
                return pid.trim().to_owned();
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }

    /// Quit's sequence with the kill-all `stop-utility-processes` registers for these backends.
    async fn quit(&self) {
        let steps = ShutdownRegistry::default();
        steps
            .register(
                "stop-utility-processes",
                stop_agent_clis(Arc::clone(&self.backends)),
            )
            .unwrap();
        let ctx = ShutdownContext {
            installing_update: false,
            reason: ShutdownReason::Quit,
        };
        let outcome = run_shutdown_sequence(&steps.steps(), ctx, BUDGET, &|_| {})
            .await
            .expect("the sequence runs");
        assert_eq!(outcome.status, SequenceStatus::Complete);
    }
}

/// Running and not a zombie.
fn alive(pid: &str) -> bool {
    let out = std::process::Command::new("ps")
        .args(["-o", "stat=", "-p", pid])
        .output()
        .unwrap();
    let stat = String::from_utf8_lossy(&out.stdout);
    let stat = stat.trim();
    !stat.is_empty() && !stat.starts_with('Z')
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn quit_kills_a_cli_no_stop_reached() {
    // A fold run, say: nothing but quit ends it.
    let cli = Cli::new("");
    let _events = cli.start(CancellationToken::new()).await;
    let pid = cli.pid().await;
    assert!(alive(&pid));

    cli.quit().await;

    assert!(!alive(&pid), "the CLI outlived quit");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_cli_that_ignores_sigterm_is_gone_when_the_sequence_ends() {
    let cli = Cli::new("trap '' TERM");
    let cancel = CancellationToken::new();
    let _events = cli.start(cancel.clone()).await;
    let pid = cli.pid().await;

    // `stop-chat-server` has already killed every turn's backend (`AgentService::stop`).
    cancel.cancel();
    cli.quit().await;

    assert!(!alive(&pid), "the CLI outlived quit");
    // A second kill-all finds nothing left and changes nothing.
    cli.quit().await;
}
