use memry_core::api::errors::{
    ApiError, AuthError, CryptoError, SecureStoreError, StorageError, SyncError, TransportError,
};

use super::SyncErrorCategory as C;

fn api(error: ApiError) -> C {
    C::of(&SyncError::Api { source: error })
}

fn status(status: u16, code: Option<&str>) -> C {
    api(ApiError::Status {
        status,
        code: code.map(str::to_owned),
        message: String::new(),
    })
}

fn transport(error: TransportError) -> C {
    api(ApiError::Transport { source: error })
}

#[test]
fn http_statuses_map_as_sync_errors_ts_does() {
    assert_eq!(status(401, None), C::AuthExpired);
    assert_eq!(status(403, Some("AUTH_DEVICE_REVOKED")), C::DeviceRevoked);
    assert_eq!(
        status(403, Some("SYNC_INVALID_SIGNATURE")),
        C::DeviceKeyMismatch
    );
    assert_eq!(status(403, None), C::ServerError);
    assert_eq!(
        status(402, Some("SYNC_VAULT_LIMIT_EXCEEDED")),
        C::SyncVaultLimitExceeded
    );
    assert_eq!(
        status(402, Some("SYNC_PAYMENT_REQUIRED")),
        C::SyncPaymentRequired
    );
    assert_eq!(status(413, Some("STORAGE_FILE_TOO_LARGE")), C::FileTooLarge);
    assert_eq!(
        status(413, Some("STORAGE_QUOTA_EXCEEDED")),
        C::StorageQuotaExceeded
    );
    assert_eq!(
        status(413, Some("VALIDATION_BODY_TOO_LARGE")),
        C::NoteTooLarge
    );
    assert_eq!(status(426, None), C::VersionIncompatible);
    assert_eq!(status(429, None), C::RateLimited);
    assert_eq!(status(500, None), C::ServerError);
    assert_eq!(status(400, None), C::ServerError);
    // The server's code can arrive in the message only (`serverError?.includes(...)`).
    assert_eq!(
        api(ApiError::Status {
            status: 413,
            code: None,
            message: "STORAGE_QUOTA_EXCEEDED: out of space".into(),
        }),
        C::StorageQuotaExceeded
    );
}

#[test]
fn typed_api_errors_map_to_their_category() {
    let text = String::new;
    assert_eq!(
        api(ApiError::Unauthorized {
            code: text(),
            message: text()
        }),
        C::AuthExpired
    );
    assert_eq!(
        api(ApiError::DeviceRevoked { message: text() }),
        C::DeviceRevoked
    );
    assert_eq!(
        api(ApiError::RateLimited {
            retry_after_s: Some(3),
            message: text()
        }),
        C::RateLimited
    );
    assert_eq!(
        api(ApiError::UpgradeRequired {
            min_version: None,
            message: text()
        }),
        C::VersionIncompatible
    );
    assert_eq!(
        api(ApiError::PaymentRequired {
            code: None,
            message: text()
        }),
        C::SyncPaymentRequired
    );
    assert_eq!(
        api(ApiError::PaymentRequired {
            code: Some("SYNC_VAULT_LIMIT_EXCEEDED".into()),
            message: text()
        }),
        C::SyncVaultLimitExceeded
    );
    assert_eq!(api(ApiError::NoMasterKey), C::DeviceKeysMissing);
    assert_eq!(
        api(ApiError::WritesDisabled { message: text() }),
        C::ServerError
    );
    assert_eq!(
        api(ApiError::MalformedResponse {
            path: text(),
            what: text()
        }),
        C::ServerError
    );
    assert_eq!(api(ApiError::Storage { what: text() }), C::Unknown);
}

#[test]
fn transport_failures_are_network_or_pin_failures() {
    assert_eq!(transport(TransportError::Offline), C::NetworkOffline);
    assert_eq!(
        transport(TransportError::Failed {
            what: String::new()
        }),
        C::NetworkOffline
    );
    assert_eq!(transport(TransportError::Cancelled), C::NetworkOffline);
    assert_eq!(
        transport(TransportError::Timeout { elapsed_ms: 1 }),
        C::NetworkTimeout
    );
    assert_eq!(
        transport(TransportError::Tls {
            what: String::new()
        }),
        C::CertificatePinFailed
    );
}

#[test]
fn local_failures_name_the_keychain_the_keys_or_the_crypto() {
    assert_eq!(
        C::of(&SyncError::SecureStore {
            source: SecureStoreError::Locked
        }),
        C::KeychainUnavailable
    );
    assert_eq!(C::of(&SyncError::Locked), C::DeviceKeysMissing);
    assert_eq!(
        C::of(&SyncError::Crypto {
            source: CryptoError::DecryptionFailed
        }),
        C::CryptoFailure
    );
    assert_eq!(
        C::of(&SyncError::AttachmentUnverified {
            device_id: String::new()
        }),
        C::CryptoFailure
    );
    assert_eq!(
        C::of(&SyncError::AttachmentCorrupt {
            what: String::new()
        }),
        C::CryptoFailure
    );
    assert_eq!(
        C::of(&SyncError::Auth {
            source: AuthError::SessionExpired
        }),
        C::AuthExpired
    );
    assert_eq!(
        C::of(&SyncError::Auth {
            source: AuthError::RefreshBlocked { retry_in_ms: 1 }
        }),
        C::AuthExpired
    );
    assert_eq!(
        C::of(&SyncError::Storage {
            source: StorageError::Failed {
                what: String::new()
            }
        }),
        C::Unknown
    );
    let unsupported = SyncError::UnsupportedCryptoVersion { version: 2 };
    assert_eq!(C::of(&unsupported), C::VersionIncompatible);
    assert!(
        super::status_message(&unsupported).contains("crypto version 2 is not supported"),
        "{}",
        super::status_message(&unsupported)
    );
}

/// The Rust enum and `SyncErrorCategory` in `ipc-sync-ops.ts` name the same members.
#[test]
fn the_enum_matches_the_contract_union() {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../packages/contracts/src/ipc-sync-ops.ts"
    );
    let source = std::fs::read_to_string(path).expect("ipc-sync-ops.ts");
    let start = source
        .find("export type SyncErrorCategory =")
        .expect("the union");
    let mut contract = Vec::new();
    for line in source[start..].lines().skip(1) {
        let line = line.trim();
        if line.starts_with("//") {
            continue;
        }
        let Some(member) = line.strip_prefix("| '") else {
            break;
        };
        contract.push(member.trim_end_matches('\'').to_owned());
    }
    let ours: Vec<String> = C::ALL.iter().map(|c| c.as_str().to_owned()).collect();
    assert_eq!(ours, contract);
    for category in C::ALL {
        assert_eq!(
            serde_json::to_value(category).unwrap(),
            serde_json::Value::String(category.as_str().to_owned())
        );
    }
}

fn from_body(status: u16, body: &[u8]) -> ApiError {
    let body = memry_core::protocol::http::parse_error_body(status, body);
    ApiError::Status {
        status,
        code: body.code,
        message: body.message,
    }
}

/// `http-client.ts:185`: a body that is not JSON reads `Server returned <status>`, behind
/// `AuthError::Api` too.
#[test]
fn a_status_with_no_error_envelope_reads_as_electron() {
    let html = SyncError::Api {
        source: from_body(502, b"<html>bad gateway</html>"),
    };
    assert_eq!(super::status_message(&html), "Server returned 502");
    let auth = SyncError::Auth {
        source: AuthError::Api {
            source: from_body(500, b""),
        },
    };
    assert_eq!(super::status_message(&auth), "Server returned 500");
}

/// `http-client.ts:199-203` and `sync-errors.ts:204-214`: a §0.4 envelope reads `CODE: message`,
/// the bare message without a code, and `Server error (<status>)` stands in for a missing one.
#[test]
fn a_status_with_an_error_envelope_reads_as_electron() {
    let cases: [(u16, &[u8], &str); 4] = [
        (
            500,
            br#"{"error":{"code":"INTERNAL_ERROR","message":"boom"}}"#,
            "INTERNAL_ERROR: boom",
        ),
        (
            409,
            br#"{"error":{"code":"SYNC_CONFLICT","message":"stale"}}"#,
            "SYNC_CONFLICT: stale",
        ),
        (500, br#"{"error":"plain"}"#, "plain"),
        (
            503,
            br#"{"error":{"code":"UNAVAILABLE"}}"#,
            "UNAVAILABLE: Server error (503)",
        ),
    ];
    for (status, body, want) in cases {
        let api = SyncError::Api {
            source: from_body(status, body),
        };
        assert_eq!(super::status_message(&api), want, "{status}");
        let auth = SyncError::Auth {
            source: AuthError::Api {
                source: from_body(status, body),
            },
        };
        assert_eq!(super::status_message(&auth), want, "{status} behind auth");
    }
}

/// `sync-errors.ts:107-196`: Electron reads these statuses as one fixed text per category, never
/// the server's message, directly and behind `AuthError::Api`.
fn assert_reads(error: ApiError, want: &str) {
    let api = SyncError::Api {
        source: error.clone(),
    };
    assert_eq!(super::status_message(&api), want, "{error:?}");
    let auth = SyncError::Auth {
        source: AuthError::Api { source: error },
    };
    assert_eq!(super::status_message(&auth), want, "behind auth");
}

#[test]
fn a_401_reads_session_expired() {
    assert_reads(
        ApiError::Unauthorized {
            code: "AUTH_INVALID_TOKEN".into(),
            message: "Invalid token".into(),
        },
        "Session expired",
    );
    assert_reads(from_body(401, b""), "Session expired");
}

#[test]
fn a_402_reads_the_plan_text_its_code_names() {
    assert_reads(
        from_body(
            402,
            br#"{"error":{"code":"SYNC_PAYMENT_REQUIRED","message":"pay"}}"#,
        ),
        "A paid Sync plan is required",
    );
    assert_reads(from_body(402, b""), "A paid Sync plan is required");
    assert_reads(
        ApiError::PaymentRequired {
            code: Some("SYNC_VAULT_LIMIT_EXCEEDED".into()),
            message: "plus allows 1 synced vaults".into(),
        },
        "This vault is over the number of vaults your plan syncs",
    );
}

#[test]
fn a_revoked_device_reads_removed() {
    assert_reads(
        ApiError::DeviceRevoked {
            message: "Device has been revoked".into(),
        },
        "This device has been removed",
    );
    assert_reads(
        from_body(403, br#"{"error":"AUTH_DEVICE_REVOKED: gone"}"#),
        "This device has been removed",
    );
}

#[test]
fn a_413_reads_the_text_of_its_cause() {
    assert_reads(
        from_body(
            413,
            br#"{"error":{"code":"STORAGE_FILE_TOO_LARGE","message":"over the file limit"}}"#,
        ),
        "This file is larger than your plan allows",
    );
    assert_reads(
        from_body(
            413,
            br#"{"error":{"code":"STORAGE_QUOTA_EXCEEDED","message":"quota"}}"#,
        ),
        "Storage quota exceeded",
    );
    assert_reads(
        from_body(
            413,
            br#"{"error":{"code":"VALIDATION_BODY_TOO_LARGE","message":"Request body too large"}}"#,
        ),
        "A note is too large to sync",
    );
    assert_reads(from_body(413, b""), "A note is too large to sync");
}
