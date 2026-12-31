use super::*;

/// Tries `pass` from inside the outer pass, the first time it runs, and records whether it was
/// still waiting when the outer pass gave up on it.
struct Probe {
    attempts: std::sync::Mutex<Option<Attempts>>,
    blocked: std::sync::Mutex<Vec<&'static str>>,
}

struct Attempts {
    driver: Arc<SyncDriver>,
    vault_sync: Arc<memry_core::api::sync::VaultSync>,
}

#[async_trait::async_trait]
impl PassSeed for Probe {
    async fn seed(&self) -> Result<(), StorageError> {
        let Some(attempts) = self.attempts.lock().unwrap().take() else {
            return Ok(());
        };
        let wait = std::time::Duration::from_secs(5);
        let driver = tokio::time::timeout(wait, attempts.driver.run_pass(PassTrigger::Explicit));
        if driver.await.is_err() {
            self.blocked.lock().unwrap().push("driver");
        }
        match tokio::time::timeout(wait, attempts.vault_sync.sync_now()).await {
            Err(_) => self.blocked.lock().unwrap().push("sync_now"),
            Ok(result) => panic!("sync_now returned inside the active pass: {result:?}"),
        }
        Ok(())
    }
}

/// A second driver over the same vault, and `VaultSync::sync_now`, wait for a running pass: two
/// overlapping passes would push the same outbox rows twice.
#[tokio::test(flavor = "multi_thread")]
async fn passes_over_one_vault_serialize() {
    let server = Server::start();
    let probe = Arc::new(Probe {
        attempts: std::sync::Mutex::default(),
        blocked: std::sync::Mutex::default(),
    });
    let a = Device::bound(&server.url, &server.devices[0], VAULT, vec![probe.clone()]).await;
    let second = a
        .core
        .sync_driver(
            Arc::clone(&a.session),
            Arc::new(Online),
            DriverConfig::desktop(),
            Vec::new(),
            Vec::new(),
        )
        .await
        .map(Arc::new)
        .expect("a second driver");
    let vault_sync = a.core.sync(Arc::clone(&a.session));
    *probe.attempts.lock().unwrap() = Some(Attempts {
        driver: Arc::clone(&second),
        vault_sync: Arc::clone(&vault_sync),
    });

    a.sync().await;
    assert_eq!(*probe.blocked.lock().unwrap(), ["driver", "sync_now"]);
    assert!(second.run_pass(PassTrigger::Explicit).await.is_some());
    vault_sync
        .sync_now()
        .await
        .expect("sync_now after the driver");
}
