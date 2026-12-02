//! What the first-launch run checks before it writes anything: no running Electron, every
//! importable vault's `data.db` at the schema the table map reads, and room for the copies.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use super::RunError;
use crate::electron_import::vault_db::tables::ELECTRON_DATA_LEDGER_ENDS;
use crate::electron_import::vault_prep::{Disposition, PlannedVault};
use crate::electron_import::{ElectronConfig, ElectronProfile, YStoreReader};

/// The volume holding a path: `id` is the same for every path on that volume, and `available`
/// is the bytes free there for this user.
#[derive(Clone, Copy, Debug)]
pub struct Volume {
    pub id: u64,
    pub available: u64,
}

/// The volume holding `path`.
pub type VolumeOf = fn(&Path) -> io::Result<Volume>;

pub(super) fn run(
    profile: &ElectronProfile,
    config: Option<&ElectronConfig>,
    vaults: &[&PlannedVault],
    data_dir: &Path,
    volume_of: VolumeOf,
) -> Result<(), RunError> {
    for vault in vaults {
        if matches!(vault.disposition, Disposition::Import(_))
            && !vault
                .source_ledger
                .is_some_and(|end| ELECTRON_DATA_LEDGER_ENDS.contains(&end))
        {
            return Err(RunError::ElectronSchema {
                vault: vault.path.clone(),
                found: vault.source_ledger,
                expected: ELECTRON_DATA_LEDGER_ENDS,
            });
        }
    }
    // Twice a vault's databases and store on its own volume (staging), twice them all on the
    // app data volume (the scratch copies). Every vault is staged before the first install and
    // the scratch copies stay until the run ends, so a volume needs the sum of what it holds.
    let mut needs: Vec<(&Path, u64)> = Vec::with_capacity(vaults.len() + 1);
    let mut total = 0_u64;
    for vault in vaults {
        let Disposition::Import(id) = &vault.disposition else {
            continue;
        };
        let memry = Path::new(&vault.path).join(".memry");
        let size = ["data.db", "data.db-wal", "index.db", "index.db-wal"]
            .iter()
            .map(|name| file_len(&memry.join(name)))
            .sum::<u64>()
            + dir_len(&YStoreReader::store_dir(profile, &id.vault_id, config));
        total = total.saturating_add(size);
        needs.push((Path::new(&vault.path), size.saturating_mul(2)));
    }
    needs.push((data_dir, total.saturating_mul(2)));
    let mut volumes: Vec<(&Path, Volume, u64)> = Vec::new();
    for (path, needed) in needs.into_iter().filter(|(_, needed)| *needed > 0) {
        let volume = volume_of(path)
            .map_err(|e| RunError::Import(crate::electron_import::ImportError::io(path, e)))?;
        match volumes.iter_mut().find(|(_, seen, _)| seen.id == volume.id) {
            Some((_, _, sum)) => *sum = sum.saturating_add(needed),
            None => volumes.push((path, volume, needed)),
        }
    }
    for (path, volume, needed) in volumes {
        if volume.available < needed {
            return Err(RunError::DiskSpace {
                volume: PathBuf::from(path),
                needed,
                available: volume.available,
            });
        }
    }
    Ok(())
}

fn file_len(path: &Path) -> u64 {
    fs::metadata(path).map_or(0, |m| m.len())
}

/// The files directly in `dir`: a LevelDB directory has no subfolders.
fn dir_len(dir: &Path) -> u64 {
    fs::read_dir(dir).map_or(0, |entries| {
        entries
            .filter_map(Result::ok)
            .filter_map(|e| e.metadata().ok())
            .filter(fs::Metadata::is_file)
            .map(|m| m.len())
            .sum()
    })
}

#[cfg(unix)]
pub fn volume_of(path: &Path) -> io::Result<Volume> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    use std::os::unix::fs::MetadataExt;
    let id = fs::metadata(path)?.dev();
    let c_path = CString::new(path.as_os_str().as_bytes())
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidInput, e))?;
    let mut stat = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    // SAFETY: `c_path` is a NUL-terminated string and `stat` is written by `statvfs` before it
    // is read; a failure returns -1 and leaves it unread.
    let code = unsafe { libc::statvfs(c_path.as_ptr(), stat.as_mut_ptr()) };
    if code != 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: `statvfs` returned 0, so it filled `stat`.
    let stat = unsafe { stat.assume_init() };
    #[allow(clippy::useless_conversion)] // the field widths differ per OS
    let available = u64::from(stat.f_bavail).saturating_mul(u64::from(stat.f_frsize));
    Ok(Volume { id, available })
}

#[cfg(windows)]
pub fn volume_of(path: &Path) -> io::Result<Volume> {
    use std::os::windows::ffi::OsStrExt;
    use windows::Win32::Storage::FileSystem::{
        GetDiskFreeSpaceExW, GetVolumeInformationW, GetVolumePathNameW,
    };
    use windows::core::PCWSTR;
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    // The volume's mount point is a prefix of the full path, which may be one drive letter longer.
    let mut root = vec![0_u16; wide.len() + 260];
    let mut serial = 0_u32;
    let mut available = 0_u64;
    // SAFETY: `wide` is NUL-terminated and outlives the calls; `root` is a writable buffer the
    // first call NUL-terminates; `serial` and `available` are valid out pointers.
    unsafe {
        GetVolumePathNameW(PCWSTR(wide.as_ptr()), &mut root)
            .and_then(|()| {
                GetVolumeInformationW(
                    PCWSTR(root.as_ptr()),
                    None,
                    Some(&mut serial),
                    None,
                    None,
                    None,
                )
            })
            .and_then(|()| {
                GetDiskFreeSpaceExW(PCWSTR(wide.as_ptr()), Some(&mut available), None, None)
            })
    }
    .map_err(|e| io::Error::other(e.to_string()))?;
    Ok(Volume {
        id: u64::from(serial),
        available,
    })
}
