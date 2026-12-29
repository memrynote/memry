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
        let client = || {
            let http = HttpClient::new(transport.clone(), base_url, identity.clone());
            if private_scope.is_some() {
                http.with_redacted_parse_errors()
            } else {
                http
            }
        };
        // A refresh client's 401 cannot re-enter refresh.
        let tokens = Arc::new(TokenManager::new(store.clone(), Arc::new(client())));
        let http = Arc::new(client().with_tokens(tokens.clone()));
        Self {
            http,
            tokens,
            store,
            device,
            state: Mutex::new(AuthState::SignedOut),
            pending: Mutex::new(PendingSignIn::default()),
            sign_out_marker: SignOutMarker::new(sign_out_marker),
            private_scope,
            manifest_not_found: NotFoundMemory::default(),
        }
    }
}
