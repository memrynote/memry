//! The references a turn attaches (`runtime/attachment-snapshotter.ts`). Electron keeps every
//! one by id, a folder by its path, and the agent reads the content through its tools, so a
//! snapshot holds no vault content and has no size to cap.

use serde::{Deserialize, Serialize};

use super::prompt::{AttachmentSnapshot, MessageAttachment};

/// `AttachmentInputSchema.kind`.
const KINDS: [&str; 8] = [
    "note",
    "folder",
    "task",
    "project",
    "journal",
    "current_note",
    "inbox",
    "calendar_event",
];

/// `AttachmentInputSchema`: a reference the composer attaches.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct AttachmentInput {
    pub kind: String,
    pub ref_id: String,
    pub label: String,
}

/// `snapshotAttachments` (`attachment-snapshotter.ts:5-17`), all taken now. A kind outside
/// `AttachmentInputSchema` refuses the whole turn, as Electron's IPC parse does, with the
/// message the composer shows.
pub fn snapshot_attachments(inputs: &[AttachmentInput]) -> Result<Vec<MessageAttachment>, String> {
    let snapshot_at = jiff::Timestamp::now().as_millisecond();
    inputs
        .iter()
        .map(|input| {
            if !KINDS.contains(&input.kind.as_str()) {
                return Err(format!(
                    "Agent Chat cannot attach a {} reference.",
                    input.kind
                ));
            }
            let reference = Some(input.ref_id.clone());
            let snapshot = if input.kind == "folder" {
                AttachmentSnapshot::ReferenceOnly {
                    path: reference,
                    id: None,
                }
            } else {
                AttachmentSnapshot::ReferenceOnly {
                    path: None,
                    id: reference,
                }
            };
            Ok(MessageAttachment {
                kind: input.kind.clone(),
                ref_id: input.ref_id.clone(),
                label: input.label.clone(),
                snapshot_at,
                snapshot,
            })
        })
        .collect()
}
