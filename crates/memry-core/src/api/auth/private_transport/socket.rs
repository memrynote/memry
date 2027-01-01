use std::sync::{Arc, Mutex};

use tokio::sync::Notify;

use super::{PrivateScope, PrivateTransport, map_failed_identity, redact, segment};
use crate::api::errors::TransportError;
use crate::protocol::http::{AUTHORIZATION_HEADER, VAULT_ID_HEADER};
use crate::seams::transport::{SocketHandle, SocketListener, SocketRequest};
use crate::sync::socket::socket_url;
use crate::sync::socket_run::StopSignal;

enum State {
    Verifying,
    Native(Arc<dyn SocketHandle>),
    Closed,
}

struct Socket {
    scope: Arc<PrivateScope>,
    run: Option<StopSignal>,
    state: Mutex<State>,
    closed: Notify,
}

impl Socket {
    fn current(&self) -> bool {
        !self.scope.stopped()
            && !self.run.as_ref().is_some_and(StopSignal::is_stopped)
            && !matches!(*self.state.lock().unwrap(), State::Closed)
    }

    fn close(&self) -> bool {
        let old = std::mem::replace(&mut *self.state.lock().unwrap(), State::Closed);
        match old {
            State::Closed => return false,
            State::Native(handle) => handle.close(),
            State::Verifying => {}
        }
        self.closed.notify_one();
        true
    }
}

// Only the caller owns the handle. The verifier and native callbacks cannot keep it alive.
struct Handle(Arc<Socket>);

impl Drop for Handle {
    fn drop(&mut self) {
        self.close();
    }
}

impl SocketHandle for Handle {
    fn send(&self, payload: Vec<u8>) -> Result<(), TransportError> {
        self.0
            .scope
            .check_current()
            .map_err(|_| TransportError::Cancelled)?;
        let native = match &*self.0.state.lock().unwrap() {
            State::Native(handle) => handle.clone(),
            _ => return Err(TransportError::Cancelled),
        };
        native.send(payload).map_err(redact)
    }

    fn close(&self) {
        self.0.close();
    }
}

struct Listener {
    socket: Arc<Socket>,
    inner: Arc<dyn SocketListener>,
}

impl SocketListener for Listener {
    fn on_open(&self) {
        if self.socket.current() {
            self.inner.on_open();
        }
    }

    fn on_message(&self, payload: Vec<u8>) {
        if self.socket.current() {
            self.inner.on_message(payload);
        }
    }

    fn on_closed(&self, code: u16, _: String) {
        if self.socket.current() && self.socket.close() {
            self.inner.on_closed(code, String::new());
        }
    }

    fn on_error(&self, error: TransportError) {
        if !self.socket.close() || self.socket.run.as_ref().is_some_and(StopSignal::is_stopped) {
            return;
        }
        if self.socket.scope.stopped() {
            if let Some(run) = &self.socket.run {
                run.stop();
            }
            self.inner.on_error(TransportError::Cancelled);
            return;
        }
        self.inner.on_error(match error {
            TransportError::HandshakeRejected { .. } => error,
            _ => redact(error),
        });
    }
}

impl PrivateTransport {
    pub(super) fn open_current(
        &self,
        request: SocketRequest,
        inner: Arc<dyn SocketListener>,
    ) -> Result<Arc<dyn SocketHandle>, TransportError> {
        let run = StopSignal::opening();
        if self.scope.stopped() {
            if let Some(run) = run {
                run.stop();
            }
            return Err(TransportError::Cancelled);
        }
        if request.url != socket_url(&self.scope.pin.identity.origin)
            || !request.headers.contains_key(AUTHORIZATION_HEADER)
            || !request
                .headers
                .get(VAULT_ID_HEADER)
                .is_some_and(|id| id.len() <= 128 && segment(id).is_ok())
            || request.headers.contains_key("cookie")
        {
            return Err(TransportError::Tls {
                what: "socket outside the private sync boundary".into(),
            });
        }
        let socket = Arc::new(Socket {
            scope: self.scope.clone(),
            run,
            state: Mutex::new(State::Verifying),
            closed: Notify::new(),
        });
        let handle = Arc::new(Handle(socket.clone()));
        let transport = self.clone();
        tokio::spawn(async move {
            let listener = Arc::new(Listener {
                socket: socket.clone(),
                inner,
            });
            tokio::select! {
                biased;
                () = socket.closed.notified() => {}
                () = socket.scope.cancelled() => listener.on_error(TransportError::Cancelled),
                Err(error) = transport.connect(request, listener.clone()) => listener.on_error(error),
            }
        });
        Ok(handle)
    }

    async fn connect(
        &self,
        request: SocketRequest,
        listener: Arc<Listener>,
    ) -> Result<(), TransportError> {
        self.verify()
            .await
            .map_err(|error| map_failed_identity(&error))?;
        self.scope
            .check_current()
            .map_err(|_| TransportError::Cancelled)?;
        let socket = listener.socket.clone();
        if !socket.current() {
            return Err(TransportError::Cancelled);
        }
        let handle = self.transport.open_socket(request, listener)?;
        let current = self.scope.check_current().is_ok();
        let mut state = socket.state.lock().unwrap();
        if !current || !matches!(*state, State::Verifying) {
            drop(state);
            handle.close();
            return Err(TransportError::Cancelled);
        }
        *state = State::Native(handle);
        Ok(())
    }
}
