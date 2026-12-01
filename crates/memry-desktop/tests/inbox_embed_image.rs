//! A file capture filed into notes (#6142), on a real vault under the running tier. With
//! `imageMode: embed` an image becomes an attachment of the first target note, every target
//! embeds it under `## Inbox Captures`, and the capture is filed as `linked` to the attachment
//! (`embedImageInNotes`). Any other file capture, and an image the attachment store refuses, is
//! copied into the folder and linked from every target (`linkBinaryToNotes`); the refused image
//! answers `fellBackToLink`.

use std::sync::{Arc, Mutex};

use memry_core::seams::secure_store::SecureStore;
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::notes::service::NotesService;
use memry_desktop::services::inbox_items::{FileResponse, FilingTarget, ImageMode, InboxItems};

use crate::notes_link_rewrite::id_at;
use crate::vault_env::{Env, WAIT, env, indexed};

const PNG: &[u8] = b"\x89PNG\r\n\x1a\nnot really";

struct Vault {
    e: Env,
    notes: Arc<NotesService>,
    store: Arc<dyn SecureStore>,
    items: InboxItems,
}

fn opened() -> Vault {
    let kept = Mutex::new(None);
    let mut e = env(|store| {
        *kept.lock().unwrap() = Some(store.clone());
        Some(NotesIdentity::new(store))
    });
    let store: Arc<dyn SecureStore> = kept.into_inner().unwrap().expect("the store");
    e.write("Target.md", "First line\n");
    e.write(
        "Projects/Other.md",
        "Other\n\n## Inbox Captures\n\n- [[Old]]\n",
    );
    e.open();
    e.facts_until(indexed);
    let notes = NotesService::new(e.tier.clone(), store.clone());
    let items = InboxItems::open(&e.session.current().unwrap(), store.clone()).unwrap();
    Vault {
        e,
        notes,
        store,
        items,
    }
}

impl Vault {
    /// An image capture of `file` under `attachments/inbox/<id>/`, as a capture stores it.
    fn capture(&self, file: &str) -> String {
        self.capture_bytes(file, "image/png", PNG)
    }

    /// A capture of `file` holding `bytes`, of the type `mime` makes it.
    fn capture_bytes(&self, file: &str, mime: &str, bytes: &[u8]) -> String {
        let open = self.e.session.current().unwrap();
        let inbox = open.vault.inbox(self.store.clone()).unwrap();
        let id = inbox.new_id();
        let rel = format!("attachments/inbox/{id}/{file}");
        std::fs::create_dir_all(self.e.vault.join(format!("attachments/inbox/{id}"))).unwrap();
        std::fs::write(self.e.vault.join(&rel), bytes).unwrap();
        let size = bytes.len() as u64;
        inbox
            .capture_file(
                id.clone(),
                mime.to_owned(),
                file.to_owned(),
                size,
                rel,
                None,
                None,
                None,
            )
            .unwrap();
        id
    }

    fn file(&self, id: &str, targets: &[&str], mode: Option<ImageMode>) -> FileResponse {
        self.file_in(id, targets, "", mode)
    }

    /// [`Vault::file`] with the capture's `folder`.
    fn file_in(
        &self,
        id: &str,
        targets: &[&str],
        folder: &str,
        mode: Option<ImageMode>,
    ) -> FileResponse {
        let open = self.e.session.current().unwrap();
        let targets = targets
            .iter()
            .map(|note_id| FilingTarget::Note {
                note_id: (*note_id).to_owned(),
            })
            .collect();
        self.items
            .link(
                &self.notes,
                &open,
                id.to_owned(),
                targets,
                folder,
                &[],
                false,
                mode,
            )
            .response
    }

    /// The capture's `filedTo` and `filedAction`, once filed.
    fn filed(&self, id: &str) -> Option<(String, String)> {
        let item = self.items.get(id.to_owned()).unwrap().expect("the capture");
        item.filed_at?;
        Some((item.filed_to.unwrap(), item.filed_action.unwrap()))
    }

    /// The files of the note's attachments folder.
    fn attachments(&self, note_id: &str) -> Vec<String> {
        match std::fs::read_dir(self.e.vault.join("attachments").join(note_id)) {
            Ok(entries) => entries
                .map(|entry| entry.unwrap().file_name().into_string().unwrap())
                .collect(),
            Err(_) => Vec::new(),
        }
    }
}

#[test]
fn an_embedded_image_becomes_the_first_notes_attachment_and_every_target_shows_it() {
    let v = opened();
    let target = id_at(&v.e, "Target.md");
    let other = id_at(&v.e, "Projects/Other.md");
    let id = v.capture("photo.png");

    let response = v.file(&id, &[&target, &other], Some(ImageMode::Embed));

    assert!(response.success, "{response:?}");
    assert_eq!(response.filed_to.as_deref(), Some(target.as_str()));
    let stored = v.attachments(&target);
    assert_eq!(
        stored.len(),
        1,
        "one copy, owned by the first note: {stored:?}"
    );
    let stored = &stored[0];
    assert!(stored.ends_with("-photo.png"), "{stored}");
    let attachment = format!("attachments/{target}/{stored}");
    assert_eq!(std::fs::read(v.e.vault.join(&attachment)).unwrap(), PNG);
    assert!(
        v.attachments(&other).is_empty(),
        "the other note references the copy"
    );

    let date = chrono::Local::now().format("%Y-%m-%d");
    let text = v.e.read("Target.md");
    assert_eq!(
        text,
        format!("First line\n\n## Inbox Captures\n\n![photo]({attachment})\n*({date})*\n"),
    );
    let text = v.e.read("Projects/Other.md");
    assert_eq!(
        text,
        format!(
            "Other\n\n## Inbox Captures\n\n![photo](../{attachment})\n*({date})*\n\n- [[Old]]\n"
        ),
    );
    assert!(
        !v.e.vault.join(format!("attachments/inbox/{id}")).exists(),
        "the inbox copy goes"
    );
    assert_eq!(v.filed(&id), Some((attachment, "linked".to_owned())));
}

#[test]
fn typing_not_written_yet_refuses_the_embed_and_a_retry_reuses_the_saved_copy() {
    let v = opened();
    let target = id_at(&v.e, "Target.md");
    let id = v.capture("photo.png");
    v.e.edit_in_app(&v.store, &target, "Typed in the app");

    let refused = v.file(&id, &[&target], Some(ImageMode::Embed));

    assert!(!refused.success, "{refused:?}");
    assert_eq!(v.e.read("Target.md"), "First line\n");
    assert!(v.filed(&id).is_none());

    v.e.tier.schedule(&target);
    assert!(v.e.tier.flush(WAIT), "the write-back ran");
    let retried = v.file(&id, &[&target], Some(ImageMode::Embed));

    assert!(retried.success, "{retried:?}");
    assert_eq!(v.attachments(&target).len(), 1, "no second copy");
    let text = v.e.read("Target.md");
    assert!(text.starts_with("Typed in the app"), "{text}");
    assert_eq!(text.matches("![photo](").count(), 1, "{text}");
    assert!(v.filed(&id).is_some());
}

fn today() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

#[test]
fn a_pdf_capture_is_copied_to_the_first_targets_folder_and_linked_from_every_target() {
    let v = opened();
    let target = id_at(&v.e, "Target.md");
    let other = id_at(&v.e, "Projects/Other.md");
    v.e.write("Projects/report.pdf", "taken");
    let id = v.capture_bytes("report.pdf", "application/pdf", b"%PDF-1.4");

    let response = v.file(&id, &[&other, &target], None);

    assert!(response.success, "{response:?}");
    assert_eq!(response.filed_to.as_deref(), Some(other.as_str()));
    assert_eq!(response.fell_back_to_link, None);
    // `getUniqueFilePath`: a taken name takes `-1`.
    let filed = "Projects/report-1.pdf";
    assert_eq!(std::fs::read(v.e.vault.join(filed)).unwrap(), b"%PDF-1.4");
    assert_eq!(v.e.read("Projects/report.pdf"), "taken");
    let line = format!("- [[report-1]] *({})*", today());
    assert_eq!(
        v.e.read("Projects/Other.md"),
        format!("Other\n\n## Inbox Captures\n{line}\n\n- [[Old]]\n")
    );
    assert_eq!(
        v.e.read("Target.md"),
        format!("First line\n\n## Inbox Captures\n\n{line}\n")
    );
    assert!(!v.e.vault.join(format!("attachments/inbox/{id}")).exists());
    assert!(
        !v.e.vault
            .join(format!(".memry/inbox-filing/{id}.json"))
            .exists()
    );
    assert_eq!(v.filed(&id), Some((filed.to_owned(), "linked".to_owned())));
}

#[test]
fn a_file_capture_filed_with_a_folder_goes_there_and_an_image_without_embed_is_linked() {
    let v = opened();
    let target = id_at(&v.e, "Target.md");
    let id = v.capture("photo.png");

    let response = v.file_in(&id, &[&target], "Filed/Deep", Some(ImageMode::Link));

    assert!(response.success, "{response:?}");
    assert_eq!(response.fell_back_to_link, None);
    assert_eq!(
        std::fs::read(v.e.vault.join("Filed/Deep/photo.png")).unwrap(),
        PNG
    );
    assert!(v.attachments(&target).is_empty());
    let text = v.e.read("Target.md");
    assert!(
        text.ends_with(&format!("- [[photo]] *({})*\n", today())),
        "{text}"
    );
    assert_eq!(
        v.filed(&id),
        Some(("Filed/Deep/photo.png".to_owned(), "linked".to_owned()))
    );
}

#[test]
fn typing_not_written_yet_refuses_the_link_and_a_retry_reuses_the_copied_file() {
    let v = opened();
    let target = id_at(&v.e, "Target.md");
    let id = v.capture_bytes("report.pdf", "application/pdf", b"%PDF-1.4");
    v.e.edit_in_app(&v.store, &target, "Typed in the app");

    let refused = v.file(&id, &[&target], None);

    assert!(!refused.success, "{refused:?}");
    assert_eq!(v.e.read("Target.md"), "First line\n");
    assert!(v.filed(&id).is_none());

    v.e.tier.schedule(&target);
    assert!(v.e.tier.flush(WAIT), "the write-back ran");
    let retried = v.file(&id, &[&target], None);

    assert!(retried.success, "{retried:?}");
    assert!(!v.e.vault.join("report-1.pdf").exists(), "no second copy");
    let text = v.e.read("Target.md");
    assert!(text.starts_with("Typed in the app"), "{text}");
    assert_eq!(text.matches("- [[report]] *(").count(), 1, "{text}");
    assert_eq!(
        v.filed(&id),
        Some(("report.pdf".to_owned(), "linked".to_owned()))
    );
}

#[test]
fn an_image_the_attachment_store_refuses_is_linked_and_answers_the_fallback() {
    let v = opened();
    let target = id_at(&v.e, "Target.md");
    let id = v.capture("photo.tiff");

    let response = v.file(&id, &[&target], Some(ImageMode::Embed));

    assert!(response.success, "{response:?}");
    assert_eq!(response.fell_back_to_link, Some(true));
    assert!(v.attachments(&target).is_empty());
    assert_eq!(std::fs::read(v.e.vault.join("photo.tiff")).unwrap(), PNG);
    assert_eq!(
        v.e.read("Target.md"),
        format!(
            "First line\n\n## Inbox Captures\n\n- [[photo]] *({})*\n",
            today()
        )
    );
    assert!(!v.e.vault.join(format!("attachments/inbox/{id}")).exists());
    assert_eq!(
        v.filed(&id),
        Some(("photo.tiff".to_owned(), "linked".to_owned()))
    );
}

#[test]
fn an_empty_image_is_refused_by_the_embed_and_linked() {
    let v = opened();
    let target = id_at(&v.e, "Target.md");
    let id = v.capture("photo.png");
    // A capture refuses an empty file; one emptied on disk since (a cut-short download, #5606).
    std::fs::write(
        v.e.vault.join(format!("attachments/inbox/{id}/photo.png")),
        b"",
    )
    .unwrap();

    let response = v.file(&id, &[&target], Some(ImageMode::Embed));

    assert!(response.success, "{response:?}");
    assert_eq!(response.fell_back_to_link, Some(true));
    assert!(
        v.attachments(&target).is_empty(),
        "no empty attachment (#5606)"
    );
    assert_eq!(std::fs::read(v.e.vault.join("photo.png")).unwrap(), b"");
    assert!(v.e.read("Target.md").contains("- [[photo]] *("));
    assert_eq!(
        v.filed(&id),
        Some(("photo.png".to_owned(), "linked".to_owned()))
    );
}
