//! The disk preflight sums what every copy on one volume needs (n30.5): all vaults are staged
//! before the first install, and the scratch copies stay until the run ends.

use std::cell::Cell;

use super::preflight::Volume;
use super::*;

thread_local! {
    static VAULT_VOLUME_FREE: Cell<u64> = const { Cell::new(0) };
}

/// The vaults on volume 1 with [`VAULT_VOLUME_FREE`] bytes free, the app data on volume 2 with
/// room to spare.
fn vaults_share_a_volume(path: &Path) -> std::io::Result<Volume> {
    Ok(if path.ends_with("tauri") {
        Volume {
            id: 2,
            available: u64::MAX,
        }
    } else {
        Volume {
            id: 1,
            available: VAULT_VOLUME_FREE.get(),
        }
    })
}

/// No byte free anywhere.
fn no_space(_: &Path) -> std::io::Result<Volume> {
    Ok(Volume {
        id: 0,
        available: 0,
    })
}

/// The vaults and the app data on one volume with [`VAULT_VOLUME_FREE`] bytes free.
fn one_volume(_: &Path) -> std::io::Result<Volume> {
    Ok(Volume {
        id: 1,
        available: VAULT_VOLUME_FREE.get(),
    })
}

/// Twice what the preflight counts for one vault: its Electron databases (no Y store here).
fn twice_the_databases(w: &World, name: &str) -> u64 {
    let memry = Path::new(&w.vault(name)).join(".memry");
    2 * ["data.db", "data.db-wal", "index.db", "index.db-wal"]
        .iter()
        .map(|file| fs::metadata(memry.join(file)).map_or(0, |m| m.len()))
        .sum::<u64>()
}

/// One byte short of `needed` refuses the run before any write, on the first vault's volume;
/// exactly `needed` imports.
fn needs_exactly(w: &World, volume_of: preflight::VolumeOf, needed: u64) {
    let mut ctx = w.ctx(None);
    ctx.volume_of = volume_of;
    VAULT_VOLUME_FREE.set(needed - 1);

    let error = w.run_with(&ctx).unwrap_err();

    assert!(
        matches!(&error, RunError::DiskSpace { volume, needed: n, available }
            if *volume == Path::new(&w.vault("Work")) && *n == needed && *available == needed - 1),
        "{error}"
    );
    assert!(w.marker().is_none());
    assert!(!w.core_data("Work").exists());

    VAULT_VOLUME_FREE.set(needed);
    assert!(matches!(
        w.run_with(&ctx).unwrap(),
        FirstLaunch::Migrated(_)
    ));
}

#[test]
fn vaults_on_one_volume_need_room_for_all_their_copies() {
    let w = two_vault_world();
    let staging = twice_the_databases(&w, "Work") + twice_the_databases(&w, "Home");

    needs_exactly(&w, vaults_share_a_volume, staging);
}

#[test]
fn vaults_on_the_app_data_volume_need_room_for_the_scratch_copies_too() {
    let w = two_vault_world();
    let staging = twice_the_databases(&w, "Work") + twice_the_databases(&w, "Home");

    needs_exactly(&w, one_volume, 2 * staging);
}

#[test]
fn no_room_for_the_copies_stops_before_any_write() {
    let w = two_vault_world();
    let mut ctx = w.ctx(None);
    ctx.volume_of = no_space;

    let error = w.run_with(&ctx).unwrap_err();

    assert!(matches!(error, RunError::DiskSpace { .. }), "{error}");
    assert_eq!(error.check(), "disk-space");
    assert!(w.marker().is_none());
    assert!(!w.core_data("Work").exists());
    assert_eq!(w.spell_check(), None, "app state not carried");
    assert!(
        w.telemetry.names().is_empty(),
        "no event before the opt-out is carried"
    );
}

#[cfg(unix)]
#[test]
fn two_folders_of_one_volume_report_one_volume() {
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir(dir.path().join("a")).unwrap();
    fs::create_dir(dir.path().join("b")).unwrap();

    let a = preflight::volume_of(&dir.path().join("a")).unwrap();
    let b = preflight::volume_of(&dir.path().join("b")).unwrap();

    assert_eq!(a.id, b.id);
    assert!(a.available > 0);
}
