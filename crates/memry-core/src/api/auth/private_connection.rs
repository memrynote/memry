use std::sync::{Arc, Mutex};

use zeroize::Zeroizing;

use crate::api::errors::{ApiError, AuthError, SecureStoreError};
use crate::protocol::auth::random_nonce;
use crate::protocol::http::ClientIdentity;
use crate::seams::secure_store::PrivateSessionStore;
use crate::seams::transport::Transport;

use super::private_store::{Pin, PrivateScope, Selection};
use super::private_transport::{PrivateTransport, logout, read_identity};
use super::server_identity::{IdentityChange, ServerIdentity, proposed_origin};
use super::{AuthSession, DeviceDescriptor, PrivateLocalDevice};

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error, uniffi::Error)]
pub enum ConnectionError {
    #[error("enter a canonical HTTPS origin or a MemryNote connection link")]
    InvalidProposal,
    #[error("the connection proposal was cancelled")]
    Cancelled,
    #[error("compare the instance ID with the operator console")]
    ConfirmationMismatch,
    #[error("disconnect the current private server first")]
    AlreadyConnected,
    #[error("no private selection was found; confirm the server again")]
    MissingSelection,
    #[error("the private server is disconnected")]
    Disconnected,
    #[error("private selection is unreadable or from an unsupported version")]
    UnknownSelection,
    #[error("unlock protected storage and try again")]
    Locked,
    #[error("private protected storage is unavailable; retry when the device is unlocked")]
    StorageUnavailable,
    #[error("private server could not be reached")]
    Unavailable,
    #[error("private server TLS could not be verified")]
    UntrustedTls,
    #[error("the private server attempted a redirect")]
    Redirect,
    #[error("the private server did not return a complete identity")]
    InvalidIdentity,
    #[error("the private server advertised a different origin")]
    WrongOrigin,
    #[error("the private server was replaced; disconnect and confirm the new instance separately")]
    Replaced,
    #[error("the private server was restored; enroll this device again")]
    Restored,
    #[error("the private session credentials could not be restored")]
    InvalidSession,
}

impl From<IdentityChange> for ConnectionError {
    fn from(change: IdentityChange) -> Self {
        match change {
            IdentityChange::WrongOrigin => Self::WrongOrigin,
            IdentityChange::Replaced => Self::Replaced,
            IdentityChange::Restored => Self::Restored,
        }
    }
}

impl From<SecureStoreError> for ConnectionError {
    fn from(error: SecureStoreError) -> Self {
        match error {
            SecureStoreError::Locked => Self::Locked,
            _ => Self::StorageUnavailable,
        }
    }
}

#[derive(uniffi::Object)]
pub struct ConnectionProposal {
    origin: String,
}

#[uniffi::export]
impl ConnectionProposal {
    pub fn origin(&self) -> String {
        self.origin.clone()
    }
}

#[derive(uniffi::Object)]
pub struct ProbedServer {
    proposal: Arc<ConnectionProposal>,
    identity: ServerIdentity,
}

#[uniffi::export]
impl ProbedServer {
    pub fn identity(&self) -> ServerIdentity {
        self.identity.clone()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum DisconnectOutcome {
    NoActiveSelection,
    RemoteLogoutConfirmed,
    RemoteLogoutUnconfirmed,
}

struct Active {
    scope: Arc<PrivateScope>,
    auth: Arc<AuthSession>,
}

/// The explicit private startup path. The legacy Cloud constructor never
/// reads this store. Shells that select private mode must surface restore
/// failures rather than constructing a Cloud session in response.
#[derive(uniffi::Object)]
pub struct PrivateSyncConnection {
    transport: Arc<dyn Transport>,
    store: Arc<dyn PrivateSessionStore>,
    client: ClientIdentity,
    device: DeviceDescriptor,
    proposal: Mutex<Option<Arc<ConnectionProposal>>>,
    active: Mutex<Option<Active>>,
}

#[uniffi::export(async_runtime = "tokio")]
impl PrivateSyncConnection {
    /// Requires a single-request transport with trusted TLS and no redirects,
    /// cookies, shared HTTP cache, or automatic credentials.
    #[uniffi::constructor]
    pub fn new(
        transport: Arc<dyn Transport>,
        store: Arc<dyn PrivateSessionStore>,
        client_platform: String,
        device: DeviceDescriptor,
    ) -> Result<Self, ApiError> {
        let client = ClientIdentity::new(&client_platform, &device.app_version)?;
        Ok(Self {
            transport,
            store,
            client,
            device,
            proposal: Mutex::new(None),
            active: Mutex::new(None),
        })
    }

    /// Local parsing only. Render the returned origin before calling `probe`.
    pub fn propose(&self, input: String) -> Result<Arc<ConnectionProposal>, ConnectionError> {
        let proposal = Arc::new(ConnectionProposal {
            origin: proposed_origin(&input)?,
        });
        *self.proposal.lock().unwrap_or_else(|e| e.into_inner()) = Some(proposal.clone());
        Ok(proposal)
    }

    pub fn cancel_proposal(&self) {
        self.proposal
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take();
    }

    /// The user has consented to probe this exact address. No secrets are read.
    pub async fn probe(
        &self,
        proposal: Arc<ConnectionProposal>,
    ) -> Result<Arc<ProbedServer>, ConnectionError> {
        self.check_proposal(&proposal)?;
        let identity = read_identity(self.transport.as_ref(), &proposal.origin).await?;
        self.check_proposal(&proposal)?;
        if identity.origin != proposal.origin {
            return Err(ConnectionError::WrongOrigin);
        }
        Ok(Arc::new(ProbedServer { proposal, identity }))
    }

    /// Commits a new selection only after the console comparison and another
    /// anonymous identity check. A pin cannot be overwritten while selected.
    pub async fn confirm(
        &self,
        server: Arc<ProbedServer>,
        console_instance_id: String,
    ) -> Result<Arc<AuthSession>, ConnectionError> {
        self.check_proposal(&server.proposal)?;
        if server.identity.instance_id != console_instance_id {
            return Err(ConnectionError::ConfirmationMismatch);
        }
        let observed = read_identity(self.transport.as_ref(), &server.identity.origin).await?;
        server.identity.check(&observed)?;
        let mut active = self.active.lock().unwrap_or_else(|e| e.into_inner());
        let mut pending = self.proposal.lock().unwrap_or_else(|e| e.into_inner());
        if !pending
            .as_ref()
            .is_some_and(|current| Arc::ptr_eq(current, &server.proposal))
        {
            return Err(ConnectionError::Cancelled);
        }
        match Selection::read(self.store.as_ref())? {
            None | Some(Selection::Disconnected) if active.is_none() => {}
            _ => return Err(ConnectionError::AlreadyConnected),
        }
        let pin = Pin {
            identity: observed,
            slot: random_nonce(),
        };
        let next = self.make_active(pin.clone());
        Selection::Pinned { pin }.write(self.store.as_ref())?;
        let auth = next.auth.clone();
        *active = Some(next);
        pending.take();
        Ok(auth)
    }

    /// Local display and lifecycle state only. Call `restore` before resuming work.
    pub fn selected_server(&self) -> Result<ServerIdentity, ConnectionError> {
        Ok(Selection::selected(self.store.as_ref())?.identity)
    }

    /// Reopen the selected device for local edits only. This neither restores a session nor
    /// creates a signing identity when the existing one is missing.
    pub fn local_device(&self) -> Result<Arc<PrivateLocalDevice>, ConnectionError> {
        let pin = Selection::selected(self.store.as_ref())?;
        let scope = Arc::new(PrivateScope::new(pin, self.store.clone()));
        PrivateLocalDevice::open(scope)
            .map(Arc::new)
            .map_err(|error| match error {
                AuthError::SecureStore { source } => source.into(),
                _ => ConnectionError::InvalidSession,
            })
    }

    /// Revalidates the protected pin before restoring grants or returning a
    /// session to a scheduler. No missing or unknown record selects Cloud.
    pub async fn restore(&self) -> Result<Arc<AuthSession>, ConnectionError> {
        let pin = Selection::selected(self.store.as_ref())?;
        let observed = read_identity(self.transport.as_ref(), &pin.identity.origin).await?;
        let mut active = self.active.lock().unwrap_or_else(|e| e.into_inner());
        if Selection::selected(self.store.as_ref())? != pin {
            return Err(ConnectionError::Cancelled);
        }
        if let Err(change) = pin.identity.check(&observed) {
            match active.as_ref() {
                Some(session) => session.scope.hold(change)?,
                None => Selection::Held { pin, change }.write(self.store.as_ref())?,
            }
            return Err(change.into());
        }
        if let Some(current) = active.as_ref() {
            return if current.scope.stopped() || current.scope.pin != pin {
                Err(ConnectionError::Cancelled)
            } else {
                Ok(current.auth.clone())
            };
        }
        let next = self.make_active(pin);
        next.auth.restore().map_err(|error| match error {
            AuthError::SecureStore { source } => source.into(),
            _ => ConnectionError::InvalidSession,
        })?;
        let auth = next.auth.clone();
        *active = Some(next);
        Ok(auth)
    }

    /// Retires the local session before doing any network I/O. Even a failed
    /// delete cannot restore the abandoned slot on the next launch.
    pub async fn disconnect(&self) -> Result<DisconnectOutcome, ConnectionError> {
        let (pin, verify_for_logout) = {
            let mut active = self.active.lock().unwrap_or_else(|e| e.into_inner());
            self.cancel_proposal();
            if let Some(current) = active.as_ref() {
                current.scope.stop();
            }
            let (pin, verify_for_logout) = match Selection::read(self.store.as_ref())? {
                Some(Selection::Pinned { pin }) => (pin, true),
                Some(Selection::Held { pin, .. }) => (pin, false),
                Some(Selection::Disconnected) | None => match active.as_ref() {
                    Some(current) => (current.scope.pin.clone(), false),
                    None => return Ok(DisconnectOutcome::NoActiveSelection),
                },
            };
            Selection::Disconnected.write(self.store.as_ref())?;
            active.take();
            (pin, verify_for_logout)
        };
        let access = if verify_for_logout
            && let Ok(observed) = read_identity(self.transport.as_ref(), &pin.identity.origin).await
            && pin.identity.check(&observed).is_ok()
        {
            pin.read_access(self.store.as_ref())
                .map(|token| token.map(Zeroizing::new))
        } else {
            Ok(None)
        };
        pin.clear_grants(self.store.as_ref())?;
        let confirmed = match access? {
            Some(token) => match std::str::from_utf8(&token) {
                Ok(token) => {
                    logout(
                        self.transport.as_ref(),
                        &pin.identity.origin,
                        token,
                        self.client.header_value(),
                    )
                    .await
                }
                Err(_) => false,
            },
            None => false,
        };
        Ok(if confirmed {
            DisconnectOutcome::RemoteLogoutConfirmed
        } else {
            DisconnectOutcome::RemoteLogoutUnconfirmed
        })
    }
}

impl PrivateSyncConnection {
    fn check_proposal(&self, proposal: &Arc<ConnectionProposal>) -> Result<(), ConnectionError> {
        let pending = self.proposal.lock().unwrap_or_else(|e| e.into_inner());
        if pending
            .as_ref()
            .is_some_and(|current| Arc::ptr_eq(current, proposal))
        {
            Ok(())
        } else {
            Err(ConnectionError::Cancelled)
        }
    }

    fn make_active(&self, pin: Pin) -> Active {
        let origin = pin.identity.origin.clone();
        let scope = Arc::new(PrivateScope::new(pin, self.store.clone()));
        let transport = Arc::new(PrivateTransport {
            transport: self.transport.clone(),
            scope: scope.clone(),
        });
        let auth = AuthSession::over_transport(
            transport,
            scope.clone(),
            &origin,
            self.client.clone(),
            self.device.clone(),
            None,
            Some(scope.clone()),
        );
        Active {
            scope,
            auth: Arc::new(auth),
        }
    }
}

impl Drop for PrivateSyncConnection {
    fn drop(&mut self) {
        if let Some(active) = self
            .active
            .get_mut()
            .unwrap_or_else(|e| e.into_inner())
            .take()
        {
            active.scope.stop();
        }
    }
}

#[cfg(test)]
mod owner_session {
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use serde_json::{Value, json};

    use super::*;
    use crate::api::auth::{AuthState, EncryptionKeyState, OwnerError, PrivateOwnerSession};
    use crate::api::errors::TransportError;
    use crate::protocol::auth::DevicePlatform;
    use crate::seams::transport::{
        HttpRequest, HttpResponse, SocketHandle, SocketListener, SocketRequest,
    };

    #[derive(Default)]
    struct Store(Mutex<HashMap<String, Vec<u8>>>);

    impl PrivateSessionStore for Store {
        fn read(&self, entry: String) -> Result<Option<Vec<u8>>, SecureStoreError> {
            Ok(self.0.lock().unwrap().get(&entry).cloned())
        }
        fn write(&self, entry: String, value: Vec<u8>) -> Result<(), SecureStoreError> {
            self.0.lock().unwrap().insert(entry, value);
            Ok(())
        }
        fn remove(&self, entry: String) -> Result<(), SecureStoreError> {
            self.0.lock().unwrap().remove(&entry);
            Ok(())
        }
    }

    struct Server {
        fixture: Value,
        exchanges: AtomicUsize,
        calls: AtomicUsize,
    }

    #[async_trait::async_trait]
    impl Transport for Server {
        async fn send(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
            self.calls.fetch_add(1, Ordering::Relaxed);
            let private = &self.fixture["private"];
            let origin = private["server"]["origin"].as_str().unwrap();
            let body = match request.url.strip_prefix(origin).unwrap() {
                "/auth/instance" => private["server"].clone(),
                "/auth/operator" => {
                    if self.exchanges.fetch_add(1, Ordering::Relaxed) == 0 {
                        return Err(TransportError::Offline);
                    }
                    private["returning"].clone()
                }
                "/auth/recovery-info" => {
                    assert!(request.headers.contains_key("authorization"));
                    json!({"kdfSalt": "AAAAAAAAAAAAAAAAAAAAAA==", "keyVerifier": "unavailable"})
                }
                _ => panic!("unexpected request to private server"),
            };
            Ok(HttpResponse {
                status: 200,
                headers: HashMap::new(),
                body: serde_json::to_vec(&body).unwrap(),
            })
        }

        fn open_socket(
            &self,
            _: SocketRequest,
            _: Arc<dyn SocketListener>,
        ) -> Result<Arc<dyn SocketHandle>, TransportError> {
            unreachable!()
        }
    }

    #[tokio::test]
    async fn a_lost_claim_is_not_replayed_and_a_returning_owner_must_unlock() {
        let server = Arc::new(Server {
            fixture: serde_json::from_str(include_str!(
                "../../../../../packages/contracts/test-vectors/self-hosted.json"
            ))
            .unwrap(),
            exchanges: AtomicUsize::new(0),
            calls: AtomicUsize::new(0),
        });
        let private = &server.fixture["private"];
        let connection = PrivateSyncConnection::new(
            server.clone(),
            Arc::new(Store::default()),
            "desktop".into(),
            DeviceDescriptor {
                name: "Synthetic".into(),
                platform: DevicePlatform::Macos,
                form_factor: None,
                os_version: None,
                app_version: "1.1.0".into(),
                vault_id: None,
            },
        )
        .unwrap();
        let proposal = connection
            .propose(private["connection"].as_str().unwrap().into())
            .unwrap();
        let probe = connection.probe(proposal).await.unwrap();
        let session = connection
            .confirm(
                probe,
                private["server"]["instanceId"].as_str().unwrap().into(),
            )
            .await
            .unwrap();
        let owner = PrivateOwnerSession::new(session.clone()).unwrap();
        let scanner = owner.device_link().unwrap();
        let before = server.calls.load(Ordering::Relaxed);
        assert!(
            scanner
                .scan(private["invitation"].as_str().unwrap().into())
                .await
                .is_err()
        );
        assert!(
            session
                .submit_app_store_transaction("cloud-only".into())
                .await
                .is_err()
        );
        assert!(
            session
                .request_email_code("cloud-only".into())
                .await
                .is_err()
        );
        assert_eq!(server.calls.load(Ordering::Relaxed), before);
        assert!(matches!(
            owner.sign_in("a".repeat(64)).await,
            Err(OwnerError::Auth {
                source: AuthError::Api {
                    source: ApiError::Transport { .. }
                }
            })
        ));
        assert_eq!(server.exchanges.load(Ordering::Relaxed), 1);
        assert_eq!(session.state(), AuthState::SignedOut);
        assert_eq!(
            owner.sign_in("b".repeat(64)).await.unwrap(),
            EncryptionKeyState::Configured
        );
        assert!(matches!(
            session.register_device().await,
            Err(AuthError::Api {
                source: ApiError::NoMasterKey
            })
        ));
        assert_eq!(session.state(), AuthState::SetupPending);
        session.abandon_setup().unwrap();
        assert_eq!(session.state(), AuthState::SignedOut);
    }
}
