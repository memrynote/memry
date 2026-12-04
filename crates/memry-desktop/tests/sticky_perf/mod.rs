//! `sticky_save_draft`'s store call (#3548: "p50 under 5 ms for a 10 KB draft"), report only:
//! [`SAVES`] saves of a 10 KB draft through `StickyStore::save` on a vault the session opened,
//! the first creating the draft and the rest updating it, as a sticky's autosave does (Electron's
//! `saveDraft`, one transaction, `apps/desktop/src/main/stickies/drafts.ts`). The command adds an
//! event emit, `edge_tab::drafts_changed`, to this call
//! (`apps/desktop-tauri/src-tauri/src/commands/stickies.rs:102-118`). It prints p50 and p95 and
//! asserts no time:
//!
//! ```text
//! cargo test -p memry-desktop --release --test editor_perf sticky_save_p50_report -- --ignored --nocapture
//! ```

use std::sync::Mutex;

use memry_desktop::sticky::drafts::{self, StickyKind};

use super::vault_env::env;
use super::{print_report, timed};

const SAVES: usize = 200;
const DRAFT_BYTES: usize = 10 * 1024;

/// A 10 KB draft whose first line differs at each `revision`, as each autosave's text does.
fn draft(revision: usize) -> String {
    let mut text = format!("Draft revision {revision}\n");
    while text.len() < DRAFT_BYTES {
        text.push_str("Call the dentist about moving the appointment to next week. ");
    }
    text.truncate(DRAFT_BYTES);
    text
}

#[test]
#[ignore = "timing: run in a release build, see the module docs"]
fn sticky_save_p50_report() {
    let store = Mutex::new(None);
    let mut e = env(|s| {
        *store.lock().unwrap() = Some(s);
        None
    });
    e.open();
    let open = e.session.current().expect("open");
    let identity = store.into_inner().unwrap().expect("the store");
    let drafts = drafts::open(&open, identity).expect("the drafts");

    let mut id: Option<String> = None;
    let mut samples = Vec::with_capacity(SAVES);
    for revision in 0..SAVES {
        let (target, content) = (id.clone(), draft(revision));
        let mut saved = None;
        samples.push(timed(|| {
            saved = Some(
                drafts
                    .save(target, content, StickyKind::Note)
                    .expect("save"),
            );
        }));
        id = saved.map(|draft| draft.id);
    }
    assert_eq!(drafts.list().expect("list").len(), 1, "one draft, updated");
    print_report("sticky_save_draft, 10 KB draft", samples, 5.0);
}
