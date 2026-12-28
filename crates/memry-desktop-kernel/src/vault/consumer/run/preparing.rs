//! Off-thread batch preparation during the consumer's open walk.

use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use std::thread::JoinHandle;

use super::super::apply::Applier;
use super::super::walked::{Batch, Found};

/// A batch of the open walk's new files being prepared on its own thread
/// ([`Applier::prepare_together`]), or prepared already on the consumer's when no thread could
/// be started. Dropped unjoined, when a close stops the walk, it waits for that thread, which a
/// close stops between files: nothing outlives the consumer.
pub(super) enum Preparing {
    Thread(Joined),
    Ready(Batch),
}

/// The preparing thread, joined when dropped.
pub(super) struct Joined(Option<JoinHandle<Batch>>);

impl Preparing {
    pub(super) fn start(
        applier: &Arc<Applier>,
        new: &mut Vec<Found>,
        stop: &Arc<AtomicBool>,
    ) -> Self {
        let found = std::mem::take(new);
        // The files go to the thread once it runs, so a thread that cannot start leaves them.
        let (send, receive) = std::sync::mpsc::channel::<Vec<Found>>();
        let (preparer, stopped) = (applier.clone(), stop.clone());
        let spawned = std::thread::Builder::new()
            .name("vault-prepare".into())
            .spawn(move || {
                let found = receive.recv().unwrap_or_default();
                preparer.prepare_together(found, &stopped)
            });
        match spawned {
            Ok(thread) => {
                // The thread holds the receiver until it has the files: this send is taken.
                let _ = send.send(found);
                Self::Thread(Joined(Some(thread)))
            }
            Err(error) => {
                tracing::warn!(
                    scope = "vault_consumer",
                    "new files are prepared on the consumer's thread: no thread started: {error}"
                );
                Self::Ready(applier.prepare_together(found, stop))
            }
        }
    }

    pub(super) fn is_finished(&self) -> bool {
        match self {
            Self::Thread(Joined(Some(thread))) => thread.is_finished(),
            Self::Thread(Joined(None)) | Self::Ready(_) => true,
        }
    }

    pub(super) fn join(self) -> Batch {
        match self {
            Self::Ready(batch) => batch,
            Self::Thread(mut joined) => joined
                .0
                .take()
                .expect("joined once")
                .join()
                .unwrap_or_else(|panic| std::panic::resume_unwind(panic)),
        }
    }
}

impl Drop for Joined {
    fn drop(&mut self) {
        if let Some(thread) = self.0.take()
            && thread.join().is_err()
        {
            tracing::error!(scope = "vault_consumer", "preparing new files panicked");
        }
    }
}
