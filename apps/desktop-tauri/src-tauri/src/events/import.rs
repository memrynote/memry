//! The progress of an import run (`import:progress` of `import-context.ts`).

use memry_desktop::import::ImportProgress;
use serde::{Deserialize, Serialize};

/// `ImportProgressEvent`: the whole state of a run, keyed by `importId`, sent to every window
/// on each change the runner lets through; the last one is `done` and carries the summary.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, tauri_specta::Event)]
pub struct ImportProgressEvent(pub ImportProgress);
