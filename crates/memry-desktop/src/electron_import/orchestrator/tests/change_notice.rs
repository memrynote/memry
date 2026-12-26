//! The downgrade change notice (Kaan Q2): after a finished import, a write of the previous app
//! to an imported vault's `data.db` is told once, and nothing is imported again.

use super::marker::take_change_notice;
use super::*;

fn add_tag(w: &World, name: &str) {
    let data_db = Path::new(&w.vault(name)).join(".memry").join("data.db");
    let conn = Connection::open(data_db).unwrap();
    electron_db::seed(&conn, "tag_definitions", &[]);
}

#[test]
fn a_write_of_the_previous_app_after_the_import_is_told_once_per_change() {
    let w = two_vault_world();
    assert!(
        take_change_notice(&w.data).unwrap().is_none(),
        "no marker yet"
    );
    assert!(matches!(w.run(), Ok(FirstLaunch::Migrated(_))));
    assert!(
        take_change_notice(&w.data).unwrap().is_none(),
        "nothing changed"
    );

    add_tag(&w, "Work");
    assert_eq!(
        take_change_notice(&w.data).unwrap(),
        Some(w.marker().unwrap().electron_profile),
        "the previous app wrote Work; the notice names the profile the import read"
    );
    assert!(take_change_notice(&w.data).unwrap().is_none(), "told once");

    add_tag(&w, "Work");
    assert!(
        take_change_notice(&w.data).unwrap().is_some(),
        "a later write is told too"
    );
    assert!(take_change_notice(&w.data).unwrap().is_none());

    let marker = w.marker().unwrap();
    let work = marker
        .vaults
        .iter()
        .find(|v| v.path == w.vault("Work"))
        .unwrap();
    assert_eq!(
        w.marker_fingerprint("Work").as_deref(),
        work.source_fingerprint.as_deref(),
        "the import's fingerprint stays"
    );
    assert_ne!(work.source_fingerprint, Some(w.fingerprint("Work")));
    assert_eq!(work.noticed_fingerprint, Some(w.fingerprint("Work")));
    assert!(
        matches!(w.run(), Ok(FirstLaunch::AlreadyDone)),
        "no re-import"
    );
}

/// A vault whose drive is not connected hashes to nothing; that is no change.
#[test]
fn an_unreachable_vault_is_no_change() {
    let w = two_vault_world();
    assert!(matches!(w.run(), Ok(FirstLaunch::Migrated(_))));
    let memry = Path::new(&w.vault("Home")).join(".memry");
    fs::rename(&memry, memry.with_file_name("gone")).unwrap();

    assert!(take_change_notice(&w.data).unwrap().is_none());
    assert!(
        w.marker()
            .unwrap()
            .vaults
            .iter()
            .all(|v| v.noticed_fingerprint.is_none())
    );
}
