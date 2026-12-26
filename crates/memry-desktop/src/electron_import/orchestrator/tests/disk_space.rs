//! The disk preflight checks each volume against the run's peak on it (n30.5, REVIEW-6335):
//! every staged pair on it, plus one vault's source copies, plus one scratch copy on the app
//! data volume.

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
            id: Some(2),
            available: u64::MAX,
        }
    } else {
        Volume {
            id: Some(1),
            available: VAULT_VOLUME_FREE.get(),
        }
    })
}

/// No byte free anywhere.
fn no_space(_: &Path) -> std::io::Result<Volume> {
    Ok(Volume {
        id: Some(0),
        available: 0,
    })
}

/// The vaults and the app data on one volume with [`VAULT_VOLUME_FREE`] bytes free.
fn one_volume(_: &Path) -> std::io::Result<Volume> {
    Ok(Volume {
        id: Some(1),
        available: VAULT_VOLUME_FREE.get(),
    })
}

/// The vaults on volumes the OS gives no id for, each with [`VAULT_VOLUME_FREE`] bytes free,
/// the app data on a volume of its own with room to spare.
fn vault_volumes_without_id(path: &Path) -> std::io::Result<Volume> {
    let free = if path.ends_with("tauri") {
        u64::MAX
    } else {
        VAULT_VOLUME_FREE.get()
    };
    Ok(Volume {
        id: path.ends_with("tauri").then_some(2),
        available: free,
    })
}

/// What the preflight counts for one vault: its Electron databases (no Y store here).
fn size(w: &World, name: &str) -> u64 {
    let memry = Path::new(&w.vault(name)).join(".memry");
    ["data.db", "data.db-wal", "index.db", "index.db-wal"]
        .iter()
        .map(|file| fs::metadata(memry.join(file)).map_or(0, |m| m.len()))
        .sum()
}

/// `(sum, largest)` of the two vaults' sizes.
fn sizes(w: &World) -> (u64, u64) {
    let (work, home) = (size(w, "Work"), size(w, "Home"));
    (work + home, work.max(home))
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
fn vaults_on_one_volume_need_room_for_every_staged_pair_and_one_copy() {
    let w = two_vault_world();
    let (sum, largest) = sizes(&w);

    needs_exactly(&w, vaults_share_a_volume, sum + largest);
}

#[test]
fn one_disk_needs_the_peak_not_four_times_the_vaults() {
    let w = two_vault_world();
    let (sum, largest) = sizes(&w);
    let peak = sum + 2 * largest;
    assert!(peak < 4 * sum);

    needs_exactly(&w, one_volume, peak);
}

#[test]
fn a_volume_without_id_is_checked_on_its_own() {
    let w = two_vault_world();
    let (sum, largest) = sizes(&w);
    let mut ctx = w.ctx(None);
    ctx.volume_of = vault_volumes_without_id;
    VAULT_VOLUME_FREE.set(2 * largest - 1);

    let error = w.run_with(&ctx).unwrap_err();

    assert!(
        matches!(error, RunError::DiskSpace { needed, .. } if needed == 2 * largest),
        "{error}"
    );
    assert!(w.marker().is_none());

    // Room for each vault alone, not for both on one volume.
    VAULT_VOLUME_FREE.set(2 * largest);
    assert!(2 * largest < sum + largest);
    assert!(matches!(
        w.run_with(&ctx).unwrap(),
        FirstLaunch::Migrated(_)
    ));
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

    assert!(a.id.is_some());
    assert_eq!(a.id, b.id);
    assert!(a.available > 0);
}
