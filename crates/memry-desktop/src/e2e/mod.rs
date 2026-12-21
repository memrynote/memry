//! Test-only launch seams of the e2e build: the run-time gate and the per-instance control
//! file. Nothing here touches `tauri`; the e2e build of `memry-tauri` calls it.

#[cfg(feature = "e2e")]
pub mod ai_inline;
#[cfg(feature = "e2e")]
pub mod calendar_seed;
pub mod control;
#[cfg(feature = "e2e")]
pub mod crdt_body;
pub mod debug;
pub mod dialog_queue;
#[cfg(any(test, feature = "e2e"))]
pub mod pdf_inspect;
pub mod sync_pull;
#[cfg(feature = "e2e")]
pub mod vault;

pub use crate::launch_env::{E2E_VAR, E2eGate};
