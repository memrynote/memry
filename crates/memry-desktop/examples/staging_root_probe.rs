//! Windows ARM64 diagnostic for #3693. Not packaged with the app.

use std::ffi::OsStr;
use std::process::ExitCode;
use std::sync::Arc;
use std::time::Duration;

use memry_core::api::errors::TransportError;
use memry_core::seams::transport::HttpRequest;
use memry_desktop::seams::tls::pins::PinPolicy;
use memry_desktop::seams::tls::{PinFailure, PinFailureReason, PinFailureSink, TlsSetup};
use memry_desktop::seams::transport::{NativeTransport, NoRedirect};

const HOST: &str = "sync-staging.memrynote.com";
const RETRY_DELAY: Duration = Duration::from_secs(65);

struct PinReport;

impl PinFailureSink for PinReport {
    fn pin_failed(&self, failure: PinFailure) {
        let reason = match failure.reason {
            PinFailureReason::Mismatch => "mismatch",
            PinFailureReason::Unverified { .. } => "unverified_path",
        };
        eprintln!("pin_failure={reason}");
    }
}

fn opted_in(mut args: impl Iterator<Item = impl AsRef<OsStr>>) -> bool {
    args.next()
        .is_some_and(|arg| arg.as_ref() == "--run-staging")
        && args.next().is_none()
}

fn request() -> HttpRequest {
    HttpRequest {
        method: "GET".into(),
        url: format!("https://{HOST}/sync/status"),
        headers: Default::default(),
        body: None,
        timeout_ms: 20_000,
    }
}

async fn attempt(transport: &NativeTransport, number: u8) -> bool {
    println!("attempt={number} start");
    match transport.send_no_redirect(request()).await {
        Ok(response) => {
            println!("attempt={number} http_status={}", response.status);
            response.status == 401
        }
        Err(error) => {
            let outcome = match error {
                TransportError::Tls { .. } => "tls_refused",
                TransportError::Timeout { .. } => "timeout",
                TransportError::Offline => "offline",
                _ => "transport_failure",
            };
            eprintln!("attempt={number} {outcome}");
            false
        }
    }
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    if !opted_in(std::env::args_os().skip(1)) {
        eprintln!("usage: staging_root_probe --run-staging");
        return ExitCode::from(2);
    }
    if !cfg!(all(windows, target_arch = "aarch64", not(debug_assertions))) {
        eprintln!("Windows ARM64 release build required");
        return ExitCode::from(2);
    }
    if ["SSL_CERT_FILE", "SSL_CERT_DIR"]
        .iter()
        .any(|key| std::env::var_os(key).is_some())
    {
        eprintln!("certificate store overrides are not allowed");
        return ExitCode::from(2);
    }
    let Ok(setup) = TlsSetup::platform() else {
        eprintln!("platform TLS setup failed");
        return ExitCode::FAILURE;
    };
    if !setup.active || !matches!(setup.table.policy(HOST), PinPolicy::Pinned(_)) {
        eprintln!("staging pinning is inactive");
        return ExitCode::FAILURE;
    }
    // A nonempty host list disables system proxies. The only request is the fixed HTTPS URL.
    let Ok(transport) = NativeTransport::with_setup(setup, Arc::new(PinReport), &[HOST]) else {
        eprintln!("native transport setup failed");
        return ExitCode::FAILURE;
    };

    println!("staging root probe pid={}", std::process::id());
    attempt(&transport, 1).await;
    println!("retry_in_seconds={}", RETRY_DELAY.as_secs());
    tokio::time::sleep(RETRY_DELAY).await;
    if attempt(&transport, 2).await {
        ExitCode::SUCCESS
    } else {
        ExitCode::FAILURE
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_exact_opt_in_is_accepted() {
        assert!(opted_in(["--run-staging"].into_iter()));
        assert!(!opted_in(std::iter::empty::<&str>()));
        assert!(!opted_in(
            ["https://sync.memrynote.com/sync/status"].into_iter()
        ));
        assert!(!opted_in(["--run-staging", "--url"].into_iter()));
    }

    #[test]
    fn the_wire_request_is_anonymous_and_fixed_to_staging() {
        let request = request();
        assert_eq!(request.method, "GET");
        assert_eq!(
            request.url,
            "https://sync-staging.memrynote.com/sync/status"
        );
        assert!(request.headers.is_empty());
        assert!(request.body.is_none());
    }
}
