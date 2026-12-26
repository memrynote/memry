//! A capture linked into a note the editor holds (`linkToNotes`, Step 27 #3544), on a real vault
//! under the running tier, its watcher and an editor host: the line goes through the notes
//! service's app edit, so the note keeps the user's edit and the line, and typing the
//! write-back has not written refuses the filing rather than going under it.

use std::sync::{Arc, Mutex};

use memry_core::seams::secure_store::SecureStore;
use memry_desktop::editor::{EditorHost, Subscriber};
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::notes::service::NotesService;
use memry_desktop::services::inbox_items::{
    CaptureTextInput, FileResponse, FilingTarget, InboxItems,
};

use crate::index_support::until;
use crate::notes_link_rewrite::id_at;
use crate::vault_env::{Env, WAIT, env, indexed};

const TARGET: &str = "---\nkeep: 'as is'\n---\nFirst line\n";

struct Vault {
    e: Env,
    notes: Arc<NotesService>,
    store: Arc<dyn SecureStore>,
    host: Arc<EditorHost>,
    items: InboxItems,
}

fn opened() -> Vault {
    let kept = Mutex::new(None);
    let mut e = env(|store| {
        *kept.lock().unwrap() = Some(store.clone());
        Some(NotesIdentity::new(store))
    });
    let store: Arc<dyn SecureStore> = kept.into_inner().unwrap().expect("the store");
    let host = EditorHost::new(store.clone(), |_| {});
    host.register(&e.session);
    e.tier.set_editor_host(&host);
    e.write("Target.md", TARGET);
    e.open();
    e.facts_until(indexed);
    let notes = NotesService::new(e.tier.clone(), store.clone());
    let items = InboxItems::open(&e.session.current().unwrap(), store.clone()).unwrap();
    Vault {
        e,
        notes,
        store,
        host,
        items,
    }
}

impl Vault {
    fn capture(&self) -> String {
        let response = self.items.capture_text(CaptureTextInput {
            content: "Ring the plumber".to_owned(),
            title: None,
            tags: None,
            force: None,
            source: None,
        });
        response.item.expect("a capture").id
    }

    fn link(&self, id: &str, target: &str) -> FileResponse {
        let open = self.e.session.current().unwrap();
        let targets = vec![FilingTarget::Note {
            note_id: target.to_owned(),
        }];
        self.items
            .link(
                &self.notes,
                &open,
                id.to_owned(),
                targets,
                "",
                &[],
                false,
                None,
            )
            .response
    }

    fn filed(&self, id: &str) -> bool {
        let item = self.items.get(id.to_owned()).unwrap().expect("the capture");
        item.filed_at.is_some()
    }
}

#[test]
fn a_target_open_in_a_window_keeps_the_line_and_the_users_edit() {
    let v = opened();
    let target = id_at(&v.e, "Target.md");
    let id = v.capture();
    let frames: Arc<Mutex<Vec<Vec<u8>>>> = Arc::default();
    let sink = Arc::clone(&frames);
    let subscriber = Subscriber {
        window_label: "main".to_owned(),
        channel: Arc::new(move |frame| {
            sink.lock().unwrap().push(frame);
            true
        }),
    };
    v.host.open(&target, Some(&v.e.vault), subscriber).unwrap();

    let response = v.link(&id, &target);

    assert!(response.success, "{response:?}");
    until("the window got the line", || {
        frames.lock().unwrap().iter().any(|frame| {
            frame
                .windows(b"Ring the plumber".len())
                .any(|bytes| bytes == b"Ring the plumber")
        })
    });
    // The user's edit the write-back writes out after the filing carries the line with it.
    v.e.edit_in_app(&v.store, &target, "First line, edited");
    v.e.tier.schedule(&target);
    assert!(v.e.tier.flush(WAIT), "the write-back ran");
    let text = v.e.read("Target.md");
    assert!(
        text.starts_with("---\nkeep: 'as is'\n---\nFirst line, edited\n"),
        "{text}"
    );
    assert!(text.contains("## Inbox Captures"), "{text}");
    assert_eq!(text.matches("[[Ring the plumber]]").count(), 1, "{text}");
    assert!(v.filed(&id));
}

#[test]
fn typing_not_written_yet_refuses_the_filing_and_a_retry_keeps_both() {
    let v = opened();
    let target = id_at(&v.e, "Target.md");
    let id = v.capture();
    v.e.edit_in_app(&v.store, &target, "Typed in the app");

    let refused = v.link(&id, &target);

    assert!(!refused.success, "{refused:?}");
    assert_eq!(v.e.read("Target.md"), TARGET, "the file as it was");
    assert!(v.e.body(&target).starts_with("Typed in the app"));
    assert!(!v.filed(&id));

    v.e.tier.schedule(&target);
    assert!(v.e.tier.flush(WAIT), "the write-back ran");
    let retried = v.link(&id, &target);

    assert!(retried.success, "{retried:?}");
    let text = v.e.read("Target.md");
    assert!(text.contains("Typed in the app"), "{text}");
    assert_eq!(text.matches("[[Ring the plumber]]").count(), 1, "{text}");
    assert!(v.filed(&id));
}
