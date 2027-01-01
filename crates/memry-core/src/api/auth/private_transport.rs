use std::sync::Arc;
use std::time::Duration;

use crate::api::errors::TransportError;
use crate::api::linking_approver::PRIVATE_APPROVAL;
use crate::protocol::account_admin::segment;
use crate::protocol::attachment_upload::MAX_CHUNKS_PER_SESSION;
use crate::protocol::http::{
    AUTHORIZATION_HEADER, MAX_WALK_RETRY_DELAY_MS, RETRY_AFTER_HEADER, VAULT_ID_HEADER,
};
use crate::seams::transport::{
    HttpRequest, HttpResponse, SocketHandle, SocketListener, SocketRequest, Transport,
};

use super::private_connection::ConnectionError;
use super::private_store::PrivateScope;
use super::server_identity::{IdentityChange, ServerIdentity, uuid_v4};

mod socket;

const IDENTITY_PATH: &str = "/auth/instance";
const TIMEOUT_MS: u64 = 10_000;

pub(super) async fn read_identity(
    transport: &dyn Transport,
    origin: &str,
) -> Result<ServerIdentity, ConnectionError> {
    parse_identity(discover(transport, origin).await?)
}

async fn discover(
    transport: &dyn Transport,
    origin: &str,
) -> Result<HttpResponse, ConnectionError> {
    let request = HttpRequest {
        method: "GET".into(),
        url: format!("{origin}{IDENTITY_PATH}"),
        headers: [
            ("accept".into(), "application/json".into()),
            ("cache-control".into(), "no-store, no-cache".into()),
        ]
        .into(),
        body: None,
        timeout_ms: TIMEOUT_MS,
    };
    transport.send(request).await.map_err(|error| match error {
        TransportError::Tls { .. } => ConnectionError::UntrustedTls,
        TransportError::Cancelled => ConnectionError::Cancelled,
        _ => ConnectionError::Unavailable,
    })
}

fn parse_identity(response: HttpResponse) -> Result<ServerIdentity, ConnectionError> {
    if (300..400).contains(&response.status) {
        return Err(ConnectionError::Redirect);
    }
    if matches!(response.status, 408 | 425 | 429 | 500..=599) {
        return Err(ConnectionError::Unavailable);
    }
    if response.status != 200 || response.body.len() > 4096 {
        return Err(ConnectionError::InvalidIdentity);
    }
    let identity: ServerIdentity =
        serde_json::from_slice(&response.body).map_err(|_| ConnectionError::InvalidIdentity)?;
    if !identity.validate() {
        return Err(ConnectionError::InvalidIdentity);
    }
    Ok(identity)
}

pub(super) async fn logout(
    transport: &dyn Transport,
    origin: &str,
    access: &str,
    client: String,
) -> bool {
    let request = HttpRequest {
        method: "POST".into(),
        url: format!("{origin}/auth/logout"),
        headers: [
            (AUTHORIZATION_HEADER.into(), format!("Bearer {access}")),
            ("x-memry-client".into(), client),
        ]
        .into(),
        body: None,
        timeout_ms: TIMEOUT_MS,
    };
    transport
        .send(request)
        .await
        .is_ok_and(|response| (200..300).contains(&response.status))
}

#[derive(Clone)]
pub(super) struct PrivateTransport {
    pub transport: Arc<dyn Transport>,
    pub scope: Arc<PrivateScope>,
}

fn attachment_route(method: &str, path: &str) -> bool {
    let parts: Vec<_> = path.splitn(5, '/').collect();
    match (method, parts.as_slice()) {
        (
            "POST",
            ["upload", "initiate"]
            | ["dereference"]
            | ["holds"]
            | ["holds", "release"]
            | ["presign-batch"]
            | ["manifests", "batch"],
        ) => true,
        ("GET" | "DELETE", ["upload", session]) | ("POST", ["upload", session, "complete"]) => {
            uuid_v4(session)
        }
        ("PUT", ["upload", session, "chunk", index]) => {
            uuid_v4(session)
                && index.bytes().all(|b| b.is_ascii_digit())
                && index
                    .parse::<usize>()
                    .is_ok_and(|i| i < MAX_CHUNKS_PER_SESSION)
        }
        ("GET" | "HEAD", ["chunks", hash]) => {
            hash.len() == 64
                && hash
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        }
        ("GET" | "PUT", [id, "manifest"]) => segment(id).is_ok(),
        _ => false,
    }
}

fn sync_route(method: &str, path: &str) -> bool {
    match (method, path) {
        (
            "POST",
            "sync/push"
            | "sync/pull"
            | "sync/crdt/snapshot"
            | "sync/crdt/updates"
            | "sync/crdt/updates/batch"
            | "sync/crdt/updates/push-batch"
            | "sync/crdt/snapshots/batch"
            | "sync/crdt/snapshot/batch",
        ) => true,
        ("GET", path) => {
            let route = path.split_once('?').map_or(path, |(route, _)| route);
            matches!(
                route,
                "sync/changes" | "sync/manifest" | "sync/crdt/manifest" | "sync/crdt/updates"
            ) || route
                .strip_prefix("sync/crdt/snapshot/")
                .is_some_and(|id| segment(id).is_ok())
        }
        _ => false,
    }
}

impl PrivateTransport {
    async fn verify(&self) -> Result<(), ConnectionError> {
        self.scope.check_current()?;
        let pinned = &self.scope.pin.identity;
        let mut response = discover(self.transport.as_ref(), &pinned.origin).await?;
        if response.status == 429 {
            // Only the anonymous preflight ran. Wait one discovery window here so
            // a long restore continues at this request, even on non-retrying routes.
            let seconds = response
                .headers
                .get(RETRY_AFTER_HEADER)
                .and_then(|value| value.trim().parse::<u64>().ok())
                .filter(|seconds| (1..=MAX_WALK_RETRY_DELAY_MS / 1000).contains(seconds))
                .ok_or(ConnectionError::Unavailable)?;
            // Standalone expires a bucket strictly after its last whole second.
            tokio::time::sleep(Duration::from_secs(seconds + 1)).await;
            self.scope.check_current()?;
            response = discover(self.transport.as_ref(), &pinned.origin).await?;
        }
        let observed = parse_identity(response)?;
        if let Err(change) = pinned.check(&observed) {
            self.scope.hold(change)?;
            return Err(change.into());
        }
        Ok(())
    }

    async fn send_current(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
        let origin = &self.scope.pin.identity.origin;
        let path = request
            .url
            .strip_prefix(origin)
            .and_then(|rest| rest.strip_prefix('/'));
        let authenticated = request.headers.contains_key(AUTHORIZATION_HEADER);
        let attachment = path
            .and_then(|p| p.strip_prefix("sync/attachments/"))
            .is_some_and(|route| attachment_route(&request.method, route));
        let allowed = match (request.method.as_str(), path) {
            _ if attachment || path.is_some_and(|route| sync_route(&request.method, route)) => {
                authenticated
                    && request
                        .headers
                        .get(VAULT_ID_HEADER)
                        .is_some_and(|id| id.len() <= 128 && segment(id).is_ok())
            }
            ("POST", Some("auth/operator" | "auth/refresh" | "auth/setup-token/renew")) => {
                !authenticated
            }
            (
                "POST",
                Some(
                    "auth/devices"
                    | "sync/vaults"
                    | "auth/setup"
                    | "auth/linking/initiate"
                    | "auth/linking/approve"
                    | "auth/linking/scan"
                    | "auth/linking/complete",
                ),
            )
            | (
                "GET",
                Some(
                    "auth/access" | "auth/recovery-info" | "auth/key-verifier" | "auth/devices"
                    | "devices" | "sync/vaults" | "sync/storage" | "sync/status",
                ),
            ) => authenticated,
            ("GET", Some(path)) => {
                authenticated
                    && path
                        .strip_prefix("auth/linking/session/")
                        .is_some_and(uuid_v4)
            }
            ("DELETE" | "PATCH", Some(path)) => {
                authenticated
                    && path
                        .strip_prefix("devices/")
                        .is_some_and(|id| segment(id).is_ok())
            }
            _ => false,
        };
        if !allowed || request.headers.contains_key("cookie") {
            return Err(TransportError::Tls {
                what: "request outside the private sync boundary".into(),
            });
        }
        self.verify()
            .await
            .map_err(|error| map_failed_identity(&error))?;
        self.scope
            .check_current()
            .map_err(|_| TransportError::Cancelled)?;
        if path == Some("auth/linking/approve")
            && !PRIVATE_APPROVAL
                .try_with(|key| key.upgrade().is_some())
                .unwrap_or(false)
        {
            return Err(TransportError::Cancelled);
        }
        let mut response = self.transport.send(request).await.map_err(redact)?;
        self.scope
            .check_current()
            .map_err(|_| TransportError::Cancelled)?;
        if (300..400).contains(&response.status) {
            return Err(TransportError::Tls {
                what: "private server redirect refused".into(),
            });
        }
        if !(200..300).contains(&response.status) {
            let code =
                crate::protocol::http::parse_error_body(response.status, &response.body).code;
            let retained = code.as_deref().filter(|code| {
                matches!(
                    *code,
                    "AUTH_CREDENTIAL_INVALID"
                        | "AUTH_CREDENTIAL_EXPIRED"
                        | "AUTH_CREDENTIAL_USED"
                        | "AUTH_DEVICE_LIMIT_REACHED"
                        | "VALIDATION_ERROR"
                        | "LINKING_INVALID_TRANSITION"
                        | "LINKING_SESSION_EXPIRED"
                        | "LINKING_ACCOUNT_MISMATCH"
                        | "LINKING_CONCURRENT_ATTEMPT"
                        | "PLATFORM_WRITES_DISABLED"
                        | "CLIENT_UPGRADE_REQUIRED"
                        | "AUTH_TOKEN_EXPIRED"
                        | "AUTH_INVALID_TOKEN"
                        | "AUTH_DEVICE_REVOKED"
                        | "INSTANCE_MISMATCH"
                        | "INSTANCE_RESTORED"
                ) || (attachment
                    && matches!(
                        *code,
                        "STORAGE_PRESIGN_UNAVAILABLE"
                            | "STORAGE_FILE_TOO_LARGE"
                            | "STORAGE_QUOTA_EXCEEDED"
                    ))
            });
            let change = match retained {
                Some("INSTANCE_MISMATCH") => Some(IdentityChange::Replaced),
                Some("INSTANCE_RESTORED") => Some(IdentityChange::Restored),
                _ => None,
            };
            if let Some(change) = change {
                self.scope
                    .hold(change)
                    .map_err(|error| map_failed_identity(&error))?;
            }
            response.body = serde_json::to_vec(&serde_json::json!({
                "error": {"code": retained, "message": "Private server refused the request"}
            }))
            .expect("error envelope serializes");
        }
        Ok(response)
    }
}

fn map_failed_identity(error: &ConnectionError) -> TransportError {
    match error {
        ConnectionError::Unavailable => TransportError::Offline,
        ConnectionError::Cancelled
        | ConnectionError::Locked
        | ConnectionError::StorageUnavailable
        | ConnectionError::MissingSelection
        | ConnectionError::UnknownSelection
        | ConnectionError::Disconnected => TransportError::Cancelled,
        _ => TransportError::Tls {
            what: error.to_string(),
        },
    }
}

fn redact(error: TransportError) -> TransportError {
    match error {
        TransportError::Offline | TransportError::Cancelled | TransportError::Timeout { .. } => {
            error
        }
        TransportError::Tls { .. } => TransportError::Tls {
            what: "private connection TLS refused".into(),
        },
        _ => TransportError::Failed {
            what: "private connection request failed".into(),
        },
    }
}

#[async_trait::async_trait]
impl Transport for PrivateTransport {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
        tokio::select! {
            biased;
            () = self.scope.cancelled() => Err(TransportError::Cancelled),
            response = self.send_current(request) => response,
        }
    }

    fn open_socket(
        &self,
        request: SocketRequest,
        listener: Arc<dyn SocketListener>,
    ) -> Result<Arc<dyn SocketHandle>, TransportError> {
        self.open_current(request, listener)
    }
}
