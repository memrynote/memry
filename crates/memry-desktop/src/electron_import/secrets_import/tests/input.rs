//! The phase against Electron data that is not in the shape it expects: unlisted keytar items,
//! values not in Electron's format, accounts of another device, unknown services, collisions.

use super::*;

#[test]
fn sync_accounts_of_another_device_and_unknown_services_are_skipped() {
    let store = serde_json::json!({"version": 1, "entries": {
        "com.memry.sync": {"master-key-A": v10(&b64(&MASTER))},
        "org.other": {"x": v10("y")},
    }});
    let w = world_with(&store, &[]);
    let outcome = w
        .run(&SecretsEvidence::default(), SecretsMode::Full)
        .unwrap();
    assert!(w.items(true).is_empty());
    assert_eq!(outcome.verified, Verified::NoMasterKey);
    assert_eq!(outcome.device_key, DeviceKey::NotInElectron);
    let reasons: Vec<_> = outcome.skipped.iter().map(|s| s.reason).collect();
    assert_eq!(
        reasons,
        [SkipReason::OtherDevice, SkipReason::UnknownService]
    );
}

#[test]
fn a_device_key_that_is_not_an_ed25519_secret_key_is_malformed() {
    let mut bad = device_key(9).0;
    bad[40] ^= 1;
    let store = serde_json::json!({"version": 1, "entries": {
        "com.memry.sync": {"device-signing-key": v10(&b64(&bad))},
    }});
    let w = world_with(&store, &[]);
    assert_eq!(
        w.run(&SecretsEvidence::default(), SecretsMode::Full),
        Err(SecretsError::Malformed {
            kind: "device signing key"
        })
    );
    assert!(w.items(true).is_empty());
}

/// A keytar that cannot list its items, as a Secret Service that will not answer.
struct UnlistedKeytar;

impl KeytarSource for UnlistedKeytar {
    fn list(&self) -> Result<Vec<(String, String)>, KeySourceError> {
        Err(KeySourceError::Failed("no answer".to_owned()))
    }

    fn read(&self, _: &str, _: &str) -> Result<Option<Zeroizing<String>>, KeySourceError> {
        Ok(None)
    }
}

#[test]
fn unlisted_keytar_items_stop_the_phase_and_sign_in_again_reports_them() {
    let w = world();
    let before = w.electron();
    let inputs = || {
        Ok((
            read_all_secrets(&w.profile, &w.keys, &UnlistedKeytar)?,
            evidence(),
        ))
    };
    let run = |mode| w.import(inputs, mode);
    assert!(matches!(
        run(SecretsMode::Full),
        Err(SecretsError::KeytarUnlisted(_))
    ));
    assert!(w.items(true).is_empty());
    let Ok(SecretsPhase::Ran(outcome)) = run(SecretsMode::SignInAgain) else {
        panic!("Sign in again runs");
    };
    assert!(outcome.keytar_unlisted);
    assert_eq!(w.electron(), before);
}

#[test]
fn a_sync_secret_not_in_electron_s_format_is_malformed_and_writes_nothing() {
    let cases = [
        ("access-token", v10("not base64!"), "access token"),
        (
            "device-signing-key",
            v10(&b64(&[7; 16])),
            "device signing key",
        ),
    ];
    for (account, value, kind) in cases {
        let store = serde_json::json!({"version": 1, "entries": {
            "com.memry.sync": {"refresh-token": v10(&b64(b"jwt-refresh")), account: value},
        }});
        let w = world_with(&store, &[]);
        assert_eq!(
            w.run(&SecretsEvidence::default(), SecretsMode::Full),
            Err(SecretsError::Malformed { kind })
        );
        assert!(w.items(true).is_empty(), "{account}");
    }
}

#[test]
fn two_electron_services_with_one_target_keep_the_first_and_list_the_other() {
    let store = serde_json::json!({"version": 1, "entries": {
        "com.memry.calendar": {"token": v10("first")},
        "memry.calendar": {"token": v10("second")},
    }});
    let w = world_with(&store, &[]);
    let outcome = w
        .run(&SecretsEvidence::default(), SecretsMode::Full)
        .unwrap();
    assert_eq!(
        w.own("com.memrynote.memry.calendar", "token"),
        Some(b"first".to_vec())
    );
    assert_eq!(
        outcome.skipped,
        [SkippedSecret {
            service: "memry.calendar".to_owned(),
            account: "token".to_owned(),
            reason: SkipReason::Collision,
        }]
    );
}

#[test]
fn a_secret_the_keychain_refuses_is_skipped_and_the_rest_is_imported() {
    let (dsk, _) = device_key(9);
    let store = serde_json::json!({"version": 1, "entries": {
        "com.memry.sync": {
            "master-key": v10(&b64(&MASTER)),
            "device-signing-key": v10(&b64(&dsk)),
            "refresh-token": v10(&b64(b"jwt-refresh")),
        },
        "com.memry.import.onenote": {"profile-acc": v10(&"p".repeat(3000))},
        "com.memry.readwise": {"readwise-token:/v": v10("rw-token")},
    }});
    let refused = SkippedSecret {
        service: "com.memrynote.memry.import.onenote".to_owned(),
        account: "profile-acc".to_owned(),
        reason: SkipReason::WriteRefused,
    };
    for mode in [SecretsMode::Full, SecretsMode::SignInAgain] {
        let w = world_with(&store, &[]);
        *w.rig.fake.max_blob.lock().unwrap() = Some(2560);
        let outcome = w.run(&evidence(), mode).unwrap();
        assert!(outcome.skipped.contains(&refused), "{mode:?}");
        assert_eq!(w.own(&refused.service, &refused.account), None);
        assert_eq!(
            w.own("com.memrynote.memry.readwise", "readwise-token:/v"),
            Some(b"rw-token".to_vec())
        );
        if mode == SecretsMode::Full {
            assert_eq!(outcome.written, 4, "master, refresh, readwise, device");
            assert_eq!(outcome.device_key, DeviceKey::Adopted);
        }
    }
}

#[test]
fn the_local_provider_key_of_this_device_maps_to_this_app_s_account() {
    const LOCAL: &str = "com.memrynote.memry.agent.local-provider";
    let store = serde_json::json!({"version": 1, "entries": {
        "memry.agent.local-provider": {
            "api-key": v10("k-prod"),
            "api-key:A": v10("k-a"),
            "api-key:dev-0123abcd": v10("k-dev"),
        },
    }});
    let cases = [
        (None, "api-key", "k-prod"),
        (Some("A"), "api-key-A", "k-a"),
        (Some("dev-0123abcd"), "api-key-dev", "k-dev"),
    ];
    for (suffix, account, value) in cases {
        let w = world_on(suffix, &store, &[]);
        let outcome = w
            .run(&SecretsEvidence::default(), SecretsMode::Full)
            .unwrap();
        let expected: Items = [item(LOCAL, account, value.as_bytes())]
            .into_iter()
            .collect();
        assert_eq!(w.items(true), expected, "{suffix:?}");
        let others = outcome
            .skipped
            .iter()
            .filter(|s| s.reason == SkipReason::OtherDevice)
            .count();
        assert_eq!(others, 2, "{suffix:?}");
    }
}

/// Fails loudly if `read` is ever called for a listed entry not in `allowed`.
struct StrictKeytar {
    listed: Vec<(&'static str, &'static str)>,
    allowed: BTreeMap<(&'static str, &'static str), String>,
    reads: std::cell::RefCell<Vec<(String, String)>>,
}

impl KeytarSource for StrictKeytar {
    fn list(&self) -> Result<Vec<(String, String)>, KeySourceError> {
        Ok(self
            .listed
            .iter()
            .map(|(service, account)| ((*service).to_owned(), (*account).to_owned()))
            .collect())
    }

    fn read(
        &self,
        service: &str,
        account: &str,
    ) -> Result<Option<Zeroizing<String>>, KeySourceError> {
        self.reads
            .borrow_mut()
            .push((service.to_owned(), account.to_owned()));
        let Some(value) = self.allowed.get(&(service, account)) else {
            panic!("keytar.read called for skipped item {service}/{account}");
        };
        Ok(Some(Zeroizing::new(value.clone())))
    }
}

#[test]
fn keytar_skips_other_device_and_unknown_service_entries_before_reading_keychain() {
    let empty_store = serde_json::json!({"version": 1, "entries": {}});

    // Production (no device suffix) and a custom device suffix ("d21-verify"):
    // unrelated dev/other-device and unknown-service keytar entries must never hit `keytar.read`.
    for (suffix, sync_acct, local_acct, expected_local_acct) in [
        (None, "master-key", "api-key", "api-key"),
        (
            Some("d21-verify"),
            "master-key-d21-verify",
            "api-key:d21-verify",
            "api-key-d21-verify",
        ),
    ] {
        let w = world_on(suffix, &empty_store, &[]);
        let keytar = StrictKeytar {
            listed: vec![
                ("com.memry.sync", "setup-token-C"),
                ("com.memry.sync", "master-key-dev"),
                ("com.memry.sync", "refresh-token-dev-d9cfd05c"),
                ("memry.agent.local-provider", "api-key:A"),
                ("other.service", "foo"),
                ("com.memry.sync", sync_acct),
                ("memry.agent.local-provider", local_acct),
                ("com.memry.capture", "pairing-token"),
            ],
            allowed: BTreeMap::from([
                (("com.memry.sync", sync_acct), b64(&MASTER)),
                (
                    ("memry.agent.local-provider", local_acct),
                    "local-key".to_owned(),
                ),
                (
                    ("com.memry.capture", "pairing-token"),
                    "cap-token".to_owned(),
                ),
            ]),
            reads: std::cell::RefCell::default(),
        };
        let device_suffix = w.rig.store.device_suffix();
        let Ok(SecretsPhase::Ran(outcome)) = w.import(
            || {
                Ok((
                    read_secrets_filtered(&w.profile, &w.keys, &keytar, |s, a| {
                        needs_secret(s, a, SecretsMode::Full, device_suffix)
                    })?,
                    SecretsEvidence::default(),
                ))
            },
            SecretsMode::Full,
        ) else {
            panic!("phase did not run for {suffix:?}");
        };

        assert_eq!(
            *keytar.reads.borrow(),
            vec![
                ("com.memry.sync".to_owned(), sync_acct.to_owned()),
                (
                    "memry.agent.local-provider".to_owned(),
                    local_acct.to_owned()
                ),
                ("com.memry.capture".to_owned(), "pairing-token".to_owned()),
            ],
            "{suffix:?}"
        );
        assert_eq!(
            w.rig.store.get(SecureStoreKey::MasterKey).unwrap(),
            Some(MASTER.to_vec()),
            "{suffix:?}"
        );
        assert_eq!(
            w.own(
                "com.memrynote.memry.agent.local-provider",
                expected_local_acct
            ),
            Some(b"local-key".to_vec()),
            "{suffix:?}"
        );
        assert_eq!(
            w.own("com.memrynote.memry.capture", "pairing-token"),
            Some(b"cap-token".to_vec()),
            "{suffix:?}"
        );
        assert_eq!(
            outcome.skipped,
            vec![
                SkippedSecret {
                    service: "com.memry.sync".to_owned(),
                    account: "setup-token-C".to_owned(),
                    reason: SkipReason::OtherDevice,
                },
                SkippedSecret {
                    service: "com.memry.sync".to_owned(),
                    account: "master-key-dev".to_owned(),
                    reason: SkipReason::OtherDevice,
                },
                SkippedSecret {
                    service: "com.memry.sync".to_owned(),
                    account: "refresh-token-dev-d9cfd05c".to_owned(),
                    reason: SkipReason::OtherDevice,
                },
                SkippedSecret {
                    service: "memry.agent.local-provider".to_owned(),
                    account: "api-key:A".to_owned(),
                    reason: SkipReason::OtherDevice,
                },
                SkippedSecret {
                    service: "other.service".to_owned(),
                    account: "foo".to_owned(),
                    reason: SkipReason::UnknownService,
                },
            ],
            "{suffix:?}"
        );
    }

    // SignInAgain mode also skips matching `com.memry.sync` keytar entries before reading.
    let w = world_on(None, &empty_store, &[]);
    let keytar = StrictKeytar {
        listed: vec![
            ("com.memry.sync", "master-key"),
            ("com.memry.sync", "setup-token-C"),
            ("other.service", "foo"),
            ("com.memry.capture", "pairing-token"),
        ],
        allowed: BTreeMap::from([(
            ("com.memry.capture", "pairing-token"),
            "cap-token".to_owned(),
        )]),
        reads: std::cell::RefCell::default(),
    };
    let device_suffix = w.rig.store.device_suffix();
    let Ok(SecretsPhase::Ran(outcome)) = w.import(
        || {
            Ok((
                read_secrets_filtered(&w.profile, &w.keys, &keytar, |s, a| {
                    needs_secret(s, a, SecretsMode::SignInAgain, device_suffix)
                })?,
                SecretsEvidence::default(),
            ))
        },
        SecretsMode::SignInAgain,
    ) else {
        panic!("SignInAgain phase did not run");
    };
    assert_eq!(
        *keytar.reads.borrow(),
        vec![("com.memry.capture".to_owned(), "pairing-token".to_owned())]
    );
    assert_eq!(
        w.own("com.memrynote.memry.capture", "pairing-token"),
        Some(b"cap-token".to_vec())
    );
    assert_eq!(
        outcome.skipped,
        vec![
            SkippedSecret {
                service: "com.memry.sync".to_owned(),
                account: "master-key".to_owned(),
                reason: SkipReason::SignInAgain,
            },
            SkippedSecret {
                service: "com.memry.sync".to_owned(),
                account: "setup-token-C".to_owned(),
                reason: SkipReason::SignInAgain,
            },
            SkippedSecret {
                service: "other.service".to_owned(),
                account: "foo".to_owned(),
                reason: SkipReason::UnknownService,
            },
        ]
    );
}
