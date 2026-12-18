//! End-to-end desktop tests for icon background colors across `.folder.md`,
//! notes (create/read/list/update/HTML export), canvases, and canvas folders.

use std::fs;
use std::sync::{Arc, Barrier};
use std::thread;

use memry_core::seams::secure_store::SecureStore;
use memry_desktop::canvas::service::{CanvasCreateInput, CanvasUpdateInput, Update};
use memry_desktop::notes::create::NewNoteFile;
use memry_desktop::notes::export::HtmlExport;
use memry_desktop::notes::folders::{self, FolderConfigInput};
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::notes::read;
use memry_desktop::notes::service::NotesService;
use memry_desktop::notes::update::NoteUpdateInput;
use memry_desktop::notes::view::NoteListOptions;
use memry_desktop::session::OpenVault;
use memry_desktop::vault::folder_file;

use crate::canvas_service::{NOW, world};
use crate::vault_env::{Env, env, indexed};

fn opened() -> (Env, Arc<NotesService>, OpenVault) {
    let mut kept: Option<Arc<dyn SecureStore>> = None;
    let mut e = env(|store| {
        kept = Some(store.clone());
        Some(NotesIdentity::new(store))
    });
    e.open();
    e.facts_until(indexed);
    let notes = NotesService::new(e.tier.clone(), kept.expect("store"));
    let open = e.session.current().unwrap();
    (e, notes, open)
}

#[test]
fn folder_md_and_folder_config_round_trip_icon_color() {
    let (e, notes, open) = opened();
    notes.create_folder(&open, "Work").unwrap();

    // Set icon + color together -> persists to .folder.md, DB record, folders::list, folders::config.
    notes
        .set_folder_config(
            &open,
            "Work",
            &FolderConfigInput {
                icon: Some(Some("icon:FolderIcon".into())),
                icon_color: Some(Some("orange".into())),
                template: Some("daily".into()),
                inherit: Some(true),
            },
        )
        .unwrap();
    let raw = fs::read_to_string(e.vault.join("Work/.folder.md")).unwrap();
    assert!(
        raw.contains("icon: 'icon:FolderIcon'\niconColor: orange\n"),
        "{raw}"
    );
    let file = folder_file::read(&e.vault, "Work").unwrap().unwrap();
    assert!(file.holds_only_settings());
    assert_eq!(file.icon_color(), Some("orange"));

    let listed = folders::list(&open).unwrap();
    let work = listed.iter().find(|f| f.path == "Work").unwrap();
    assert_eq!(work.icon.as_deref(), Some("icon:FolderIcon"));
    assert_eq!(work.icon_color.as_deref(), Some("orange"));

    let cfg = folders::config(&open, "Work").unwrap().unwrap();
    assert_eq!(cfg.icon_color.as_deref(), Some("orange"));

    // Updating template alone keeps icon + iconColor intact.
    notes
        .set_folder_template(&open, "Work", Some("weekly".into()))
        .unwrap();
    let cfg = folders::config(&open, "Work").unwrap().unwrap();
    assert_eq!(cfg.icon.as_deref(), Some("icon:FolderIcon"));
    assert_eq!(cfg.icon_color.as_deref(), Some("orange"));

    // Clearing icon without explicit iconColor clears iconColor in both .folder.md and record.
    notes
        .set_folder_config(
            &open,
            "Work",
            &FolderConfigInput {
                icon: Some(None),
                icon_color: None,
                template: Some("weekly".into()),
                inherit: Some(true),
            },
        )
        .unwrap();
    let raw = fs::read_to_string(e.vault.join("Work/.folder.md")).unwrap();
    assert!(!raw.contains("iconColor"), "{raw}");
    let listed = folders::list(&open).unwrap();
    let work = listed.iter().find(|f| f.path == "Work").unwrap();
    assert_eq!(work.icon, None);
    assert_eq!(work.icon_color, None);

    // Remote folder apply mirrors icon + iconColor into .folder.md, remote delete clears both.
    notes
        .apply_remote_folder(&open, "Remote", Some("🚀"), Some("teal"))
        .unwrap();
    let remote = folder_file::read(&e.vault, "Remote").unwrap().unwrap();
    assert_eq!(remote.icon(), Some("🚀"));
    assert_eq!(remote.icon_color(), Some("teal"));
    // Keep folder alive with a file so remote delete clears its .folder.md settings instead of rmdir.
    fs::write(e.vault.join("Remote/keep.md"), "hello").unwrap();
    notes.apply_remote_folder_delete(&open, "Remote").unwrap();
    assert!(folder_file::read(&e.vault, "Remote").unwrap().is_none());
}

#[test]
fn concurrent_folder_icon_and_color_writes_preserve_both_fields() {
    let (_e, notes, open) = opened();
    notes.create_folder(&open, "Race").unwrap();
    notes
        .set_folder_config(
            &open,
            "Race",
            &FolderConfigInput {
                icon: Some(Some("📌".into())),
                icon_color: Some(Some("rose".into())),
                template: Some("weekly".into()),
                inherit: Some(false),
            },
        )
        .unwrap();

    for round in 0..8 {
        let icon = format!("icon:Star{round}");
        let color = if round % 2 == 0 { "sage" } else { "cobalt" }.to_owned();
        let start = Arc::new(Barrier::new(2));

        let t1 = {
            let (notes, open, start, icon) =
                (notes.clone(), open.clone(), start.clone(), icon.clone());
            thread::spawn(move || {
                start.wait();
                notes
                    .set_folder_config(
                        &open,
                        "Race",
                        &FolderConfigInput {
                            icon: Some(Some(icon)),
                            icon_color: None,
                            template: Some("weekly".into()),
                            inherit: Some(false),
                        },
                    )
                    .unwrap();
            })
        };
        let t2 = {
            let (notes, open, start, color) =
                (notes.clone(), open.clone(), start.clone(), color.clone());
            thread::spawn(move || {
                start.wait();
                notes
                    .set_folder_config(
                        &open,
                        "Race",
                        &FolderConfigInput {
                            icon: None,
                            icon_color: Some(Some(color)),
                            template: Some("weekly".into()),
                            inherit: Some(false),
                        },
                    )
                    .unwrap();
            })
        };

        t1.join().unwrap();
        t2.join().unwrap();

        let cfg = folders::config(&open, "Race").unwrap().unwrap();
        assert_eq!(cfg.icon.as_deref(), Some(icon.as_str()));
        assert_eq!(cfg.icon_color.as_deref(), Some(color.as_str()));
        let listed = folders::list(&open).unwrap();
        let row = listed.iter().find(|f| f.path == "Race").unwrap();
        assert_eq!(row.icon.as_deref(), Some(icon.as_str()));
        assert_eq!(row.icon_color.as_deref(), Some(color.as_str()));
    }
}

#[test]
fn note_icon_color_round_trips_through_create_read_update_and_export() {
    let (e, notes, open) = opened();
    let created = notes
        .create(
            &open,
            NewNoteFile {
                title: "Design".into(),
                content: "Body text".into(),
                emoji: Some(Some("🚀".into())),
                icon_color: Some(Some("orange".into())),
                ..NewNoteFile::default()
            },
        )
        .unwrap();
    assert_eq!(created.emoji.as_deref(), Some("🚀"));
    assert_eq!(created.icon_color.as_deref(), Some("orange"));

    let fetched = read::get(&open, &created.id, None).unwrap().unwrap();
    assert_eq!(fetched.icon_color.as_deref(), Some("orange"));

    let page = read::list(&open, &NoteListOptions::default()).unwrap();
    let item = page.notes.iter().find(|n| n.id == created.id).unwrap();
    assert_eq!(item.icon_color.as_deref(), Some("orange"));

    // HTML export renders light-mode badge when icon_color is set.
    let html = notes.note_html(
        &open,
        &fetched,
        HtmlExport {
            include_metadata: true,
            include_properties: false,
            include_comments: false,
            include_task_markers: false,
        },
        &e.vault,
    );
    assert!(html.contains("class=\"note-emoji-badge\""), "{html}");
    assert!(html.contains("background-color:#FFEDE0"), "{html}");
    assert!(html.contains("border:1px solid #F7BC91"), "{html}");
    assert!(html.contains("color:#A63E12"), "{html}");

    // Recoloring alone updates icon_color without touching emoji.
    let recolored = notes
        .update(
            &open,
            NoteUpdateInput {
                id: created.id.clone(),
                icon_color: Some(Some("purple".into())),
                ..NoteUpdateInput::default()
            },
        )
        .unwrap();
    assert_eq!(recolored.note.emoji.as_deref(), Some("🚀"));
    assert_eq!(recolored.note.icon_color.as_deref(), Some("purple"));

    // Clearing emoji clears icon_color as well.
    let cleared = notes
        .update(
            &open,
            NoteUpdateInput {
                id: created.id.clone(),
                emoji: Some(None),
                ..NoteUpdateInput::default()
            },
        )
        .unwrap();
    assert_eq!(cleared.note.emoji, None);
    assert_eq!(cleared.note.icon_color, None);
}

#[test]
fn canvas_and_canvas_folder_icon_color_round_trip() {
    let w = world();
    let created = w
        .canvases
        .create(
            &CanvasCreateInput {
                title: Some("Flow".into()),
                icon: Some("🎨".into()),
                icon_color: Some("cobalt".into()),
                ..CanvasCreateInput::default()
            },
            NOW,
        )
        .unwrap();
    let id = created.canvas.summary.id.clone();
    assert_eq!(created.canvas.summary.icon_color.as_deref(), Some("cobalt"));

    let listed = w.canvases.list().unwrap();
    assert_eq!(listed[0].icon_color.as_deref(), Some("cobalt"));

    let copy = w.canvases.duplicate(&id, NOW + 1).unwrap().unwrap();
    assert_eq!(copy.canvas.summary.icon_color.as_deref(), Some("cobalt"));

    let Update::Saved { summary, .. } = w
        .canvases
        .update(
            &CanvasUpdateInput {
                id: id.clone(),
                icon_color: Some(Some("emerald".into())),
                ..CanvasUpdateInput::default()
            },
            NOW + 2,
        )
        .unwrap()
    else {
        panic!("expected Saved");
    };
    assert_eq!(summary.icon_color.as_deref(), Some("emerald"));

    // Clearing canvas icon also clears iconColor.
    let Update::Saved { summary, .. } = w
        .canvases
        .update(
            &CanvasUpdateInput {
                id: id.clone(),
                icon: Some(None),
                ..CanvasUpdateInput::default()
            },
            NOW + 3,
        )
        .unwrap()
    else {
        panic!("expected Saved");
    };
    assert_eq!(summary.icon, None);
    assert_eq!(summary.icon_color, None);

    // Canvas folder iconColor lifecycle.
    w.canvases.create_folder(None, "Design", NOW + 10).unwrap();
    w.canvases
        .set_folder_icon("Design", Some("icon:FolderIcon"), NOW + 11)
        .unwrap();
    let colored = w
        .canvases
        .set_folder_icon_color("Design", Some("coral"), NOW + 12)
        .unwrap()
        .unwrap();
    assert_eq!(colored.icon_color.as_deref(), Some("coral"));

    let renamed = w
        .canvases
        .rename_folder("Design", "Brand", NOW + 13)
        .unwrap()
        .unwrap();
    assert_eq!(renamed.icon_color.as_deref(), Some("coral"));

    let cleared = w
        .canvases
        .set_folder_icon("Brand", None, NOW + 14)
        .unwrap()
        .unwrap();
    assert_eq!(cleared.icon, None);
    assert_eq!(cleared.icon_color, None);
}
