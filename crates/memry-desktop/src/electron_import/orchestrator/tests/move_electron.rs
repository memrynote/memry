//! "Move this vault now" as the shell runs it: `Session::move_electron` over the shell's
//! [`DeferredImports`], on a folder its open hook refused as not moved (Kaan, 20 Nov, #5140).

use std::cell::Cell;

use super::move_vault::{Quiet, stray_world};
use super::*;
use crate::session::SessionEvent;

fn imports(w: &World) -> DeferredImports {
    let ctx = w.ctx(None);
    DeferredImports {
        env: ctx.env,
        tauri_data_dir: ctx.tauri_data_dir,
        telemetry: Arc::new(Quiet),
        crash_after: None,
        keychain: None,
    }
}

/// A session whose open hook is the shell's.
fn session(imports: &DeferredImports, w: &World) -> Session {
    let config = Arc::new(AppConfig::load(w.data.join("session-config.json")));
    let session = Session::new(VaultRegistry::new(config));
    session.set_vault_migrator(imports.migrator());
    session
}

/// Red with the open hook refusing the folder as `NotMigrated` (no `NotMoved` in the status):
/// nothing is offered and the move is refused. The vault existed under the previous app, so its
/// open is a move, which the shell never reports as a creation (#3526).
#[test]
fn the_move_offered_for_a_refused_folder_imports_it_and_opens_it() {
    let w = stray_world();
    let stray = PathBuf::from(w.vault("Stray"));
    let imports = imports(&w);
    let session = session(&imports, &w);

    let Err(SessionError::NotMoved(_)) = session.open(&stray, OpenSource::Select) else {
        panic!("opened before the move");
    };
    let refused = session.status();
    assert_eq!(refused.not_moved.as_deref(), Some(&*w.vault("Stray")));
    assert_eq!(
        refused.error.as_deref(),
        Some("errors:vault.electronNotMoved")
    );

    let events = session.subscribe();
    let opened = session
        .move_electron(&stray, |path| imports.move_vault(path))
        .unwrap();

    assert_eq!(opened.vault.path, stray);
    let sources: Vec<_> = events
        .try_iter()
        .filter_map(|event| match event {
            SessionEvent::Opened { source, .. } => Some(source),
            _ => None,
        })
        .collect();
    assert_eq!(sources, [OpenSource::Move]);
    let status = session.status();
    assert!(status.is_open);
    assert_eq!((status.error, status.not_moved), (None, None));
    assert_eq!(w.status("Stray"), VaultStatus::Imported);
    assert!(w.core_data("Stray").is_file());
}

/// The answer and the status carry the import's own error, the folder stays closed and as it
/// was, and the move is not offered again: the next open retries the import.
#[test]
fn a_failed_move_shows_the_imports_error_and_opens_nothing() {
    let w = stray_world();
    let stray = PathBuf::from(w.vault("Stray"));
    let conn = Connection::open(stray.join(".memry/data.db")).unwrap();
    seed_refusal(&conn);
    drop(conn);
    let before = tree(&stray);
    let imports = imports(&w);
    let session = session(&imports, &w);
    assert!(session.open(&stray, OpenSource::Select).is_err());

    let Err(SessionError::NotMigrated(message)) =
        session.move_electron(&stray, |path| imports.move_vault(path))
    else {
        panic!("moved a folder its import refuses");
    };

    let import = move_vault(&w.ctx(None), &stray).unwrap_err();
    assert_eq!(import.check(), "unfinished-tag-rename");
    assert_eq!(message, import.to_string());
    let status = session.status();
    assert!(!status.is_open);
    assert_eq!(status.error.as_deref(), Some(message.as_str()));
    assert_eq!(status.not_moved, None);
    assert_eq!(tree(&stray), before);
}

/// Offered only for the folder the last open refused as not moved, and never while a vault is
/// open: otherwise nothing runs.
#[test]
fn the_move_is_refused_unless_offered_and_while_a_vault_is_open() {
    let w = stray_world();
    let stray = PathBuf::from(w.vault("Stray"));
    let work = PathBuf::from(w.vault("Work"));
    let imports = imports(&w);
    let session = session(&imports, &w);
    let ran = Cell::new(false);
    let mover = |_: &Path| {
        ran.set(true);
        Ok(())
    };

    let never_refused = session.move_electron(&stray, mover);
    assert!(session.open(&stray, OpenSource::Select).is_err());
    let another_folder = session.move_electron(&work, mover);
    session.open(&work, OpenSource::Select).unwrap();
    let vault_open = session.move_electron(&stray, mover);

    assert!(matches!(never_refused, Err(SessionError::Invalid(_))));
    assert!(matches!(another_folder, Err(SessionError::Invalid(_))));
    assert!(matches!(vault_open, Err(SessionError::AlreadyOpen)));
    assert!(!ran.get());
    assert!(!w.core_data("Stray").exists());
}
