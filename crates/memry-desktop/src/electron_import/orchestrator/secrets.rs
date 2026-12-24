//! The secrets phase: Step 37c's [`import_secrets`] with this run's inputs.

use std::path::Path;

use serde_json::{Value, json};

use super::{FirstLaunchInput, RunError};
use crate::account::record_imported_signing_key;
use crate::electron_import::secrets::read_secrets_filtered;
use crate::electron_import::secrets_import::{
    SecretsEvidence, SecretsMode, SecretsPhase, needs_secret,
};
use crate::electron_import::{
    ElectronConfig, ElectronProfile, ImportError, Scratch, import_secrets, read_vault_evidence,
};

/// Runs the phase and returns the report's `secrets` section.
pub(super) fn run(
    input: &FirstLaunchInput<'_>,
    profile: &ElectronProfile,
    config: Option<&ElectronConfig>,
    scratch: &Scratch,
    data_dir: &Path,
) -> Result<Value, RunError> {
    let mut inline_ai_reenter = Vec::new();
    let inputs = || -> Result<_, ImportError> {
        let suffix = input.keyring.device_suffix();
        let report = read_secrets_filtered(profile, input.key_source, input.keytar, |s, a| {
            needs_secret(s, a, input.secrets_mode, suffix)
        })?;
        let evidence = match input.secrets_mode {
            // Sign in again skips every check the evidence feeds.
            SecretsMode::SignInAgain => SecretsEvidence::default(),
            SecretsMode::Full => evidence(config, scratch, &mut inline_ai_reenter)?,
        };
        Ok((report, evidence))
    };
    let phase = import_secrets(
        inputs,
        input.secrets_mode,
        input.keyring,
        input.identity,
        data_dir,
    )
    .map_err(RunError::Secrets)?;
    Ok(match phase {
        SecretsPhase::Done => json!({ "done": true }),
        SecretsPhase::Ran(outcome) => {
            if let Some(key) = &outcome.registered_signing_key {
                record_imported_signing_key(input.app_config, key);
            }
            json!({
            "mode": format!("{:?}", input.secrets_mode),
            "written": outcome.written,
            "present": outcome.present,
            "verified": format!("{:?}", outcome.verified),
            "deviceKey": format!("{:?}", outcome.device_key),
            "deviceChecked": outcome.device_checked,
            "signInRequired": outcome.sign_in_required,
            "keytarUnlisted": outcome.keytar_unlisted,
            "skipped": outcome.skipped.iter().map(|s| json!({
                "service": s.service,
                "account": s.account,
                "reason": format!("{:?}", s.reason),
            })).collect::<Vec<_>>(),
            "inlineAiReenter": inline_ai_reenter,
            })
        }
    })
}

/// One evidence slot per config entry, in config order, so `current_vault` indexes its own
/// vault. A vault without a folder or a `data.db` fills its slot empty, which every check
/// skips. A `data.db` SQLite refuses does too when the config holds the account verifier; with
/// none, its verifier may be the only one, and the phase stops (Retry).
fn evidence(
    config: Option<&ElectronConfig>,
    scratch: &Scratch,
    inline_ai_reenter: &mut Vec<String>,
) -> Result<SecretsEvidence, ImportError> {
    let Some(config) = config else {
        return Ok(SecretsEvidence::default());
    };
    let account_key_verifier = config.account_key_verifier().map(str::to_owned);
    let (stored, _) = config.vaults();
    let mut vaults = Vec::with_capacity(stored.len());
    for vault in &stored {
        let dir = Path::new(&vault.path);
        let read = if dir.is_dir() {
            read_vault_evidence(dir, scratch.root())
        } else {
            Ok(None)
        };
        let evidence = match read {
            Ok(evidence) => evidence.unwrap_or_default(),
            Err(ImportError::Sqlite(_)) if account_key_verifier.is_some() => Default::default(),
            Err(error) => return Err(error),
        };
        if evidence.inline_ai_reenter && !inline_ai_reenter.contains(&vault.path) {
            inline_ai_reenter.push(vault.path.clone());
        }
        vaults.push(evidence);
    }
    let current_vault = config
        .current_vault()
        .and_then(|current| stored.iter().position(|v| v.path == current));
    Ok(SecretsEvidence {
        account_key_verifier,
        device_id: config.device_id().map(str::to_owned),
        current_vault,
        vaults,
    })
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;
    use std::fs;
    use std::time::Duration;

    use zeroize::Zeroizing;

    use super::*;
    use crate::electron_import::profile::{HostOs, ProfileEnv, locate_profile};
    use crate::electron_import::secrets::{FixedKeySource, KeySourceError, KeytarSource};
    use crate::registry::AppConfig;
    use crate::seams::secure_store::DeviceIdentityStore;
    use crate::seams::secure_store::fake::rig_with;

    struct PanicOnOtherDeviceKeytar {
        reads: RefCell<Vec<(String, String)>>,
    }

    impl KeytarSource for PanicOnOtherDeviceKeytar {
        fn list(&self) -> Result<Vec<(String, String)>, KeySourceError> {
            Ok(vec![
                ("com.memry.sync".into(), "setup-token-C".into()),
                ("com.memry.sync".into(), "master-key-dev".into()),
                ("com.memry.sync".into(), "refresh-token-dev-d9cfd05c".into()),
                ("other.service".into(), "foo".into()),
                ("com.memry.capture".into(), "pairing-token".into()),
            ])
        }

        fn read(
            &self,
            service: &str,
            account: &str,
        ) -> Result<Option<Zeroizing<String>>, KeySourceError> {
            self.reads
                .borrow_mut()
                .push((service.to_owned(), account.to_owned()));
            match (service, account) {
                ("com.memry.capture", "pairing-token") => Ok(Some(Zeroizing::new("cap-ok".into()))),
                _ => panic!("orchestrator called keytar.read on skipped item {service}/{account}"),
            }
        }
    }

    #[test]
    fn orchestrator_secrets_phase_never_reads_other_device_or_unknown_keytar_entries() {
        let root = tempfile::tempdir().unwrap();
        let profile_dir = root.path().join("electron");
        let data_dir = root.path().join("tauri");
        fs::create_dir_all(&profile_dir).unwrap();
        fs::create_dir_all(&data_dir).unwrap();
        fs::write(profile_dir.join("memry-config.json"), r#"{"vaults":[]}"#).unwrap();
        let env = ProfileEnv {
            app_data: root.path().to_owned(),
            override_dir: Some(profile_dir),
            host: HostOs::current(),
        };
        let profile = locate_profile(&env).unwrap().unwrap();
        let scratch = Scratch::new(data_dir.join("scratch")).unwrap();
        let rig = rig_with(Some("d21-verify"), Duration::from_secs(5), false);
        let identity = DeviceIdentityStore::with_probe(&rig.store, &data_dir, || false);
        let app_config = AppConfig::load(data_dir.join("memry-config.json"));
        let keytar = PanicOnOtherDeviceKeytar {
            reads: RefCell::default(),
        };
        let input = FirstLaunchInput {
            app_config: &app_config,
            keyring: &rig.store,
            identity: &identity,
            key_source: &FixedKeySource::default(),
            keytar: &keytar,
            secrets_mode: SecretsMode::Full,
        };

        let report = run(&input, &profile, None, &scratch, &data_dir).unwrap();
        assert_eq!(
            *keytar.reads.borrow(),
            vec![("com.memry.capture".to_owned(), "pairing-token".to_owned())]
        );
        assert_eq!(
            rig.fake
                .stored("com.memrynote.memry.capture", "pairing-token"),
            Some(b"cap-ok".to_vec())
        );
        assert_eq!(report["written"], json!(1));
        assert_eq!(report["skipped"].as_array().unwrap().len(), 4);
    }
}
