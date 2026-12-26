//! What the first-launch run checks before it writes anything: no running Electron, every
//! importable vault's `data.db` at the schema the table map reads, and room for the copies.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use super::RunError;
use crate::electron_import::vault_db::tables::ELECTRON_DATA_LEDGER_ENDS;
use crate::electron_import::vault_prep::{Disposition, PlannedVault};
use crate::electron_import::{ElectronConfig, ElectronProfile, YStoreReader};

/// The volume holding a path. `id` is the same for every path on that volume, `None` when the
/// OS gives none (a SUBST drive, a share without a serial): such a path is checked on its own.
/// `available` is the bytes free there for this user.
#[derive(Clone, Copy, Debug)]
pub struct Volume {
    pub id: Option<u64>,
    pub available: u64,
}

/// The volume holding `path`.
pub type VolumeOf = fn(&Path) -> io::Result<Volume>;

/// What one volume holds at the run's peak. Staging copies a vault's databases, writes the
/// staged pair beside them, then deletes the copies (`vault_db/mod.rs` `source::remove`) and
/// keeps the pair until every vault is staged and installs: so a vault volume holds every staged
/// pair on it plus one vault's copies. A scratch copy is a temp dir dropped once read
/// (`ScratchDb`, `read_vault_evidence`): the app data volume holds one at a time.
struct Peak<'a> {
    first: &'a Path,
    volume: Volume,
    staged: u64,
    largest_staged: u64,
    scratch: u64,
}

impl<'a> Peak<'a> {
    fn of<'v>(
        peaks: &'v mut Vec<Self>,
        path: &'a Path,
        volume_of: VolumeOf,
    ) -> Result<&'v mut Self, RunError> {
        let volume = volume_of(path)
            .map_err(|e| RunError::Import(crate::electron_import::ImportError::io(path, e)))?;
        let known = volume
            .id
            .and_then(|id| peaks.iter().position(|peak| peak.volume.id == Some(id)));
        let index = known.unwrap_or_else(|| {
            peaks.push(Self {
                first: path,
                volume,
                staged: 0,
                largest_staged: 0,
                scratch: 0,
            });
            peaks.len() - 1
        });
        Ok(&mut peaks[index])
    }

    fn needed(&self) -> u64 {
        self.staged
            .saturating_add(self.largest_staged)
            .saturating_add(self.scratch)
    }
}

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
    let mut sizes: Vec<(&Path, u64)> = Vec::with_capacity(vaults.len());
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
        sizes.push((Path::new(&vault.path), size));
    }
    let mut peaks: Vec<Peak<'_>> = Vec::new();
    for &(path, size) in sizes.iter().filter(|(_, size)| *size > 0) {
        let peak = Peak::of(&mut peaks, path, volume_of)?;
        peak.staged = peak.staged.saturating_add(size);
        peak.largest_staged = peak.largest_staged.max(size);
    }
    let largest = sizes.iter().map(|&(_, size)| size).max().unwrap_or(0);
    if largest > 0 {
        Peak::of(&mut peaks, data_dir, volume_of)?.scratch = largest;
    }
    for peak in peaks {
        let needed = peak.needed();
        if peak.volume.available < needed {
            return Err(RunError::DiskSpace {
                volume: PathBuf::from(peak.first),
                needed,
                available: peak.volume.available,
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
    let id = fs::metadata(path)
        .map(|m| m.dev())
        .inspect_err(|error| {
            tracing::warn!(%error, "no volume id for an import folder; checking its disk need alone");
        })
        .ok();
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
    let mut available = 0_u64;
    // SAFETY: `wide` is NUL-terminated and outlives the call; `available` is a valid out pointer.
    unsafe { GetDiskFreeSpaceExW(PCWSTR(wide.as_ptr()), Some(&mut available), None, None) }
        .map_err(|e| io::Error::other(e.to_string()))?;
    // The volume's mount point is a prefix of the full path, which may be one drive letter longer.
    let mut root = vec![0_u16; wide.len() + 260];
    let mut serial = 0_u32;
    // SAFETY: `wide` is NUL-terminated; `root` is a writable buffer the first call NUL-terminates
    // and the second reads; `serial` is a valid out pointer. Two volumes with one serial (cloned
    // disks) are summed together, which only makes the check stricter.
    let id = unsafe {
        GetVolumePathNameW(PCWSTR(wide.as_ptr()), &mut root).and_then(|()| {
            GetVolumeInformationW(
                PCWSTR(root.as_ptr()),
                None,
                Some(&mut serial),
                None,
                None,
                None,
            )
        })
    }
    .map(|()| u64::from(serial))
    .inspect_err(|error| {
        tracing::warn!(%error, "no volume id for an import folder; checking its disk need alone");
    })
    .ok();
    Ok(Volume { id, available })
}
