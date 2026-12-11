//! The first step of `createMemryApp` (`apps/cli/src/app-core/memry-app.ts`): `ensureVaultLayout`
//! (`app-core/paths.ts:209-210`) runs `fs.mkdir(path.join(vault, '.memry'), { recursive: true })`,
//! which fails on a path that cannot hold a vault. So every command after the registry ones
//! fails there, with Node's message, before the vault opens ([`crate::context::open`]).
//!
//! Also the `vault` subcommands that run on an open vault (`runVault`,
//! `apps/cli/src/cli-commands-vault.ts:24-50`): `config` and `update-config` here, the rest in
//! [`crate::vault_admin`].

use std::path::{Component, Path, PathBuf};

use memry_desktop::shell::file_open::Resolution;
use memry_desktop::vault::config::{self, ConfigError};
use memry_desktop::vault::journal_format::normalize_journal_folder;
use memry_desktop::vault::layout::DEFAULT_EXCLUDE_PATTERNS;
use memry_desktop::vault::paths::resolve_vault_file;
use serde_json::{Map, Value, json};

use crate::context::VaultContext;
use crate::output::print;
use crate::parse::ParsedCli;
use crate::registry::normalize;
use crate::values::parse_object_value;
use crate::{CliError, CliIo, CliResult, vault_admin};

/// The usage error of `runVault`.
const USAGE: &str = "Usage: memrynote vault list|current|use|remove OR memrynote [--vault <path>] vault init|status|config|update-config|reindex|set-icon|activity|locks";

pub fn run(parsed: &ParsedCli, io: &mut dyn CliIo, vault: &VaultContext) -> CliResult {
    match parsed.subcommand.as_deref() {
        // The open did the work: `init` on a folder with no `.memry` initialised it.
        Some("init" | "status" | "open") => {
            print(
                io,
                parsed.json,
                Some(&json!({ "isOpen": true, "path": vault.path })),
            );
            Ok(())
        }
        Some("config") => {
            print(io, parsed.json, Some(&Value::Object(held_config(vault))));
            Ok(())
        }
        Some("update-config") => {
            let updates = parse_object_value(
                parsed.positionals.first().map(String::as_str),
                "vault config",
            )?;
            let updated = update_config(vault, &updates)?;
            print(io, parsed.json, Some(&Value::Object(updated)));
            Ok(())
        }
        Some("reindex" | "set-icon" | "activity" | "locks") => vault_admin::run(parsed, io, vault),
        _ => Err(USAGE.into()),
    }
}

/// The defaults of `ensureVaultLayout` (`defaultVaultConfig` without `excludePatterns`,
/// `apps/cli/src/app-core/paths.ts:28-34`).
const DEFAULTS: [(&str, &str); 4] = [
    ("defaultNoteFolder", ""),
    ("journalFolder", "journal"),
    ("journalDateFormat", "YYYY-MM-DD"),
    ("attachmentsFolder", "attachments"),
];

/// The config `createMemryApp` holds over the vault's file ([`config_view`]).
pub fn held_config(vault: &VaultContext) -> Map<String, Value> {
    config_view(vault, &config::read_map(&vault.root).unwrap_or_default())
}

/// The config `createMemryApp` holds (`ensureVaultLayout`, `apps/cli/src/app-core/paths.ts:209-247`)
/// over `file`: `{ ...defaults without excludePatterns, ...file, excludePatterns, journalFolder
/// normalized, journalShowInSidebar === true }`, so every key of the file is shown. A missing or
/// unusable file reads as `{}`.
fn config_view(vault: &VaultContext, file: &Map<String, Value>) -> Map<String, Value> {
    let mut view: Map<String, Value> = DEFAULTS
        .iter()
        .map(|(key, value)| ((*key).to_owned(), (*value).into()))
        .collect();
    view.extend(file.clone());
    view.insert(
        "excludePatterns".into(),
        exclude_patterns(vault, file).into(),
    );
    normalize_held(&mut view);
    view
}

/// The two values `ensureVaultLayout` normalizes in the config it holds: `journalFolder`, and
/// `journalShowInSidebar === true`.
fn normalize_held(config: &mut Map<String, Value>) {
    if let Some(Value::String(folder)) = config.get("journalFolder") {
        let folder = normalize_journal_folder(folder);
        config.insert("journalFolder".into(), folder.into());
    }
    let sidebar = config.get("journalShowInSidebar") == Some(&Value::Bool(true));
    config.insert("journalShowInSidebar".into(), sidebar.into());
}

/// `resolveExcludePatterns` (`paths.ts:159-180`): a list in the file is the user's (strings only);
/// with no key, the defaults and the patterns the app last applied on this device (core meta
/// `desktop.exclude_patterns`); any other value, the defaults.
fn exclude_patterns(vault: &VaultContext, file: &Map<String, Value>) -> Vec<String> {
    let mut patterns: Vec<String> = DEFAULT_EXCLUDE_PATTERNS.map(str::to_owned).to_vec();
    match file.get("excludePatterns") {
        Some(Value::Array(items)) => {
            return items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect();
        }
        Some(_) => {}
        None => {
            if let Ok(Some(kept)) = vault.vault.remembered_exclude_patterns() {
                for pattern in kept {
                    if !patterns.contains(&pattern) {
                        patterns.push(pattern);
                    }
                }
            }
        }
    }
    patterns
}

/// `updateVaultConfig` (`paths.ts:107-126`): writes `{ ...file, ...config without excludePatterns,
/// ...updates }` through the config's one owner, creates the folders it names, and returns the
/// config with the updates and the exclude patterns the written file gives. The whole merge runs
/// on the file as read under the config's lock, so a key the app wrote while this command waited
/// for the lock survives: the held config is the file's keys, the defaults it lacks, and the two
/// normalized values.
fn update_config(
    vault: &VaultContext,
    updates: &Map<String, Value>,
) -> Result<Map<String, Value>, CliError> {
    // Validated before saving (`updateConfig`, `apps/cli/src/app-core/memry-app.ts`).
    for key in ["defaultNoteFolder", "journalFolder"] {
        if let Some(requested) = updates.get(key).and_then(Value::as_str) {
            vault_folder(&vault.root, requested, &format!("set {key}"))?;
        }
    }
    let written = config::update(&vault.root, |file| {
        for (key, value) in DEFAULTS {
            file.entry(key).or_insert_with(|| value.into());
        }
        normalize_held(file);
        file.extend(updates.clone());
        file.clone()
    })
    .map_err(|error| match error {
        ConfigError::Unreadable { path, message } => CliError(format!(
            "{path} cannot be read ({message}); the file is left unchanged. Fix it and retry."
        )),
        other => CliError(other.to_string()),
    })?;
    let mut view = config_view(vault, &written);
    // `Object.assign(config, updates, ...)`: the updates as given, not normalized.
    view.extend(updates.clone());
    create_folders(&vault.root, &view)?;
    view.insert(
        "excludePatterns".into(),
        exclude_patterns(vault, &written).into(),
    );
    Ok(view)
}

/// `vaultFolder(vaultPath, requested, action, { allowRoot: true })` (`apps/cli/src/app-core/paths.ts`):
/// refuses what `parseVaultFolder` reads as outside the vault, a name Windows trims, and a path
/// through a link (#5678, #5723). The links are found by `lstat` of each existing segment.
pub(crate) fn vault_folder(
    root: &Path,
    requested: &str,
    action: &str,
) -> Result<String, CliError> {
    let slashed = requested.replace('\\', "/");
    let mut parts: Vec<&str> = Vec::new();
    let mut climbs_out = false;
    for segment in slashed.trim_matches('/').split('/') {
        match segment {
            "" | "." => {}
            ".." => climbs_out |= parts.pop().is_none(),
            name => parts.push(name),
        }
    }
    let folder = parts.join("/");
    // `path.win32.isAbsolute` of what is left: a drive root such as `C:/`.
    let drive = folder.as_bytes();
    let absolute = drive.len() > 2 && drive[0].is_ascii_alphabetic() && &drive[1..3] == b":/";
    if climbs_out || absolute {
        return Err(CliError(format!(
            "Refusing to {action}: \"{requested}\" is the vault itself or outside it."
        )));
    }
    if cfg!(windows) && parts.iter().any(|part| part.ends_with(['.', ' '])) {
        return Err(CliError(format!(
            "Refusing to {action}: \"{requested}\" ends in a dot or a space, which Windows drops, so it names another folder."
        )));
    }
    for index in 1..=parts.len() {
        let walked = parts[..index].join("/");
        match std::fs::symlink_metadata(root.join(&walked)) {
            Ok(meta) if meta.file_type().is_symlink() => {
                return Err(CliError(format!(
                    "Refusing to {action}: \"{walked}\" is a link, and a path through a link can lead outside the vault."
                )));
            }
            Ok(_) => {}
            // The rest does not exist yet, so the write creates plain folders there.
            Err(error)
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory
                ) =>
            {
                break;
            }
            Err(error) => return Err(CliError(format!("{walked}: {error}"))),
        }
    }
    Ok(folder)
}

/// `ensureVaultFolders` (`paths.ts:128-134`). A folder that would land outside the vault is not
/// created: a held value that [`vault_folder`] never checked may still lead out.
fn create_folders(root: &Path, config: &Map<String, Value>) -> CliResult {
    let named = ["defaultNoteFolder", "journalFolder"]
        .into_iter()
        .filter_map(|key| config.get(key).and_then(Value::as_str));
    for folder in named.chain(["attachments", "attachments/images", "attachments/files"]) {
        let Some(path) = inside(root, folder)
            .map_err(|error| CliError(format!("{}: {error}", root.join(folder).display())))?
        else {
            continue;
        };
        std::fs::create_dir_all(&path)
            .map_err(|error| CliError(format!("{}: {error}", path.display())))?;
    }
    Ok(())
}

/// `path.join(root, folder)` while it stays in the vault: an absolute `folder` is joined inside
/// it as Node joins it, and `None` when `..` climbs out, a drive prefix names another root, or the
/// nearest existing folder on the way resolves outside the vault through a link (the app's
/// `resolve_vault_file`). An error resolving the path (a file on it, a denied folder) is returned,
/// as Node's `mkdir` throws it, never read as a folder to skip.
fn inside(root: &Path, folder: &str) -> std::io::Result<Option<PathBuf>> {
    let mut parts: Vec<&str> = Vec::new();
    for part in Path::new(folder).components() {
        match part {
            Component::Normal(name) => match name.to_str() {
                Some(name) => parts.push(name),
                None => return Ok(None),
            },
            Component::CurDir | Component::RootDir => {}
            Component::ParentDir => {
                if parts.pop().is_none() {
                    return Ok(None);
                }
            }
            Component::Prefix(_) => return Ok(None),
        }
    }
    if parts.is_empty() {
        return Ok(Some(root.to_path_buf()));
    }
    let rel = parts.join("/");
    Ok(match resolve_vault_file(root, &rel)? {
        Resolution::Inside(path) => Some(path),
        Resolution::Missing => Some(root.join(&rel)),
        Resolution::Outside => None,
    })
}

/// Fails as Node's recursive `mkdir` of `<vault>/.memry` fails (`MKDirpSync`/`MKDirpAsync` of
/// `src/node_file.cc`): `EEXIST` when `.memry` is there and is not a folder, `ENOTDIR` when
/// the nearest existing ancestor is not a folder. On Windows the second case reaches the
/// same `ENOTDIR` through `ENOENT`, then `EEXIST` on the ancestor.
pub fn check_path(vault: &str, cwd: &Path) -> CliResult {
    let memry = normalize(&Path::new(vault).join(".memry"));
    let on_disk = cwd.join(&memry);
    let code = match std::fs::metadata(&on_disk) {
        Ok(meta) if meta.is_dir() => return Ok(()),
        Ok(_) => "EEXIST: file already exists",
        Err(_) => match on_disk
            .ancestors()
            .skip(1)
            .find_map(|dir| std::fs::metadata(dir).ok())
        {
            Some(meta) if !meta.is_dir() => "ENOTDIR: not a directory",
            _ => return Ok(()),
        },
    };
    Err(format!("{code}, mkdir '{}'", memry.display()).into())
}
