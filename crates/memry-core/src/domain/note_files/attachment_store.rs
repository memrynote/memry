//! Note rows made of attachment files (#5607): `packages/shared/src/attachment-store.ts`.

/// `isAttachmentStoreRow` (`attachment-store.ts:29-31`): a binary row whose vault-relative path,
/// with either separator, is the vault root's `attachments` folder or inside it. Electron on
/// Windows made one of every pasted attachment before #5620, and its file is the embed of the
/// note that owns `attachments/<noteId>/`. A nested `attachments` folder is the user's (#3161).
///
/// A markdown note's file is always `.md` (`file-types.ts:168-179`), so a row with any other
/// path is binary whatever its `file_type` says (a write-back retyped some to markdown, #5412).
pub fn is_attachment_store_row(file_type: &str, path: &str) -> bool {
    let path = path.replace('\\', "/");
    let binary = file_type != "markdown" || !path.to_ascii_lowercase().ends_with(".md");
    binary && (path == "attachments" || path.starts_with("attachments/"))
}
