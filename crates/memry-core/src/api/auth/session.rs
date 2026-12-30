use super::{
    Arc, AuthSession, AuthState, ClientIdentity, DeviceDescriptor, HttpClient, Mutex,
    NotFoundMemory, PendingSignIn, SecureStore, SignOutMarker, TokenManager, Transport,
    private_store::PrivateScope,
};

impl AuthSession {
    pub(super) fn over_transport(
        transport: Arc<dyn Transport>,
        store: Arc<dyn SecureStore>,
        base_url: &str,
        identity: ClientIdentity,
        device: DeviceDescriptor,
        sign_out_marker: Option<String>,
        private_scope: Option<Arc<PrivateScope>>,
    ) -> Self {
        let mut client = HttpClient::new(transport, base_url, identity);
        if private_scope.is_some() {
            client = client.with_private_wire();
        }
        let mut session = Self::from_client(client, store, device, sign_out_marker);
        session.private_scope = private_scope;
        session
    }

    /// Wrap an unauthenticated protocol client with the device's token manager.
    pub fn from_client(
        client: HttpClient,
        store: Arc<dyn SecureStore>,
        device: DeviceDescriptor,
        sign_out_marker: Option<String>,
    ) -> Self {
        // A refresh client's 401 cannot re-enter refresh.
        let tokens = Arc::new(TokenManager::new(store.clone(), Arc::new(client.clone())));
        let http = Arc::new(client.with_tokens(tokens.clone()));
        Self {
            http,
            tokens,
            store,
            device,
            state: Mutex::new(AuthState::SignedOut),
            pending: Mutex::new(PendingSignIn::default()),
            sign_out_marker: SignOutMarker::new(sign_out_marker),
            private_scope: None,
            manifest_not_found: NotFoundMemory::default(),
        }
    }
}
