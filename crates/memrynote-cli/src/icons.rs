//! `icons` (`runIcons`, `apps/cli/src/commands/icons.ts`; the service is
//! `apps/cli/src/app-core/custom-icons.ts`): the vault's custom icon library through the app's
//! own ([`Library`]) on the domain open, under the device of `device-id.pub`. The library owns
//! the record and the `.memry/icons` file; this module keeps the TypeScript CLI's checks, their
//! order and their messages.

use std::fs::File;
use std::io::Read as _;
use std::path::Path;

use memry_core::domain::custom_icons::NAME_MAX_UNITS;
use memry_desktop::notes::icons::{
    CustomIconError, CustomIconView, INPUT_EXTENSIONS, Library, MAX_INPUT_BYTES,
};
use memry_desktop::session::HeadlessDomain;
use serde_json::json;

use crate::context::{VaultContext, storage_error};
use crate::output::print;
use crate::parse::ParsedCli;
use crate::values::require_first;
use crate::{CliError, CliIo, CliResult, Opener};

const USAGE: &str = "Usage: memrynote icons <list|add|rename|delete> [args]";

pub(crate) fn opener(parsed: &ParsedCli) -> Opener {
    match parsed.subcommand.as_deref() {
        Some("list" | "add" | "rename" | "delete") => Opener::Domain(run),
        _ => Opener::Read(|_, _, _| Err(USAGE.into())),
    }
}

fn run(
    parsed: &ParsedCli,
    io: &mut dyn CliIo,
    vault: &VaultContext,
    domain: &HeadlessDomain,
) -> CliResult {
    let library = Library::new(
        domain.open.path.clone(),
        vault.vault.custom_icons_for(&domain.local_device),
    );
    let args = &parsed.positionals;
    let value = match parsed.subcommand.as_deref().unwrap_or_default() {
        "list" => {
            serde_json::to_value(library.list().map_err(storage_error)?).map_err(json_error)?
        }
        "add" => serde_json::to_value(add(&library, parsed)?).map_err(json_error)?,
        "rename" => {
            let id = require_first(args, "icon id")?;
            let name = require_first(args.get(1..).unwrap_or_default(), "new name")?;
            if !library
                .list()
                .map_err(storage_error)?
                .iter()
                .any(|icon| icon.id == id)
            {
                return Err(not_found(id));
            }
            let renamed = library
                .rename(id, icon_name(name)?, now_ms())
                .map_err(storage_error)?;
            serde_json::to_value(renamed).map_err(json_error)?
        }
        "delete" => {
            let id = require_first(args, "icon id")?;
            if !parsed.flags.has("yes") {
                return Err("Pass --yes to delete an icon".into());
            }
            if !library.delete(id, now_ms()).map_err(storage_error)? {
                return Err(not_found(id));
            }
            // The delete is queued for the vault's sync whether or not the icon had synced.
            json!({ "success": true, "syncPending": true })
        }
        _ => unreachable!("icons::opener routes only its four subcommands here"),
    };
    print(io, parsed.json, Some(&value));
    Ok(())
}

/// `add <file> [--name <name>]`: the name is checked before the image, as the service does.
fn add(library: &Library, parsed: &ParsedCli) -> Result<CustomIconView, CliError> {
    let source = require_first(&parsed.positionals, "icon file path")?;
    let bytes = read_capped(source)?;
    let path = Path::new(source);
    let ext = path
        .extension()
        .map(|ext| ext.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    let stem = path
        .file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
        .unwrap_or_default();
    let name = icon_name(parsed.flags.get("name").unwrap_or(&stem))?;
    library
        .add(&bytes, &ext, name, now_ms())
        .map_err(|error| match error {
            CustomIconError::TooLarge => CliError(format!(
                "Icon must be between 1 byte and {MAX_INPUT_BYTES} bytes"
            )),
            CustomIconError::Storage(error) => storage_error(error),
            _ if ext == "svg" => "The file is not a usable SVG image".into(),
            _ if INPUT_EXTENSIONS.contains(&ext.as_str()) => CliError(format!(
                "The file is not a valid {} image",
                ext.to_uppercase()
            )),
            _ => CliError(format!(
                "The CLI adds png, jpg, jpeg, gif, webp and svg icons. Convert .{ext} to PNG first."
            )),
        })
}

/// The bytes of `source`, at most one past the cap so an oversized file still reads as too
/// large. Only a regular file is opened: a device or a FIFO (`/dev/zero`) never ends, and opening
/// a FIFO waits for a writer.
fn read_capped(source: &str) -> Result<Vec<u8>, CliError> {
    let failed = |error: std::io::Error| match error.kind() {
        std::io::ErrorKind::NotFound => CliError(format!(
            "ENOENT: no such file or directory, open '{source}'"
        )),
        _ => CliError(format!("{source}: {error}")),
    };
    if !std::fs::metadata(source).map_err(failed)?.is_file() {
        return Err(format!("{source} is not a file").into());
    }
    let cap = u64::try_from(MAX_INPUT_BYTES).map_or(u64::MAX, |cap| cap + 1);
    let mut bytes = Vec::new();
    File::open(source)
        .map_err(failed)?
        .take(cap)
        .read_to_end(&mut bytes)
        .map_err(failed)?;
    Ok(bytes)
}

/// `normalizeName`: trimmed, not empty, at most 60 UTF-16 units.
fn icon_name(name: &str) -> Result<&str, CliError> {
    let name = name.trim();
    if name.is_empty() {
        return Err("Icon name cannot be empty".into());
    }
    if name.encode_utf16().count() > NAME_MAX_UNITS {
        return Err(format!("Icon name is longer than {NAME_MAX_UNITS} characters").into());
    }
    Ok(name)
}

fn not_found(id: &str) -> CliError {
    CliError(format!("Custom icon {id} not found"))
}

fn json_error(error: serde_json::Error) -> CliError {
    CliError(error.to_string())
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |elapsed| {
            i64::try_from(elapsed.as_millis()).unwrap_or(i64::MAX)
        })
}

#[cfg(test)]
mod tests {
    /// `icons` opens the app's domain owners; an unknown action needs no device.
    #[test]
    fn icons_open_the_domain_and_an_unknown_action_reads() {
        for line in ["icons list", "icons delete x"] {
            assert!(
                matches!(crate::opener_of(line), Some(crate::Opener::Domain(_))),
                "{line}"
            );
        }
        assert!(matches!(
            crate::opener_of("icons frob"),
            Some(crate::Opener::Read(_))
        ));
    }
}
