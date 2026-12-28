//! `cargo xtask sandbox --vault=<path>` (`pnpm sandbox`), ported from
//! `apps/cli/src/sandbox/index.ts`: builds a new, fully populated showcase vault from the
//! sandbox template the app bundles (`crates/memry-desktop/resources/sandbox`), its dates moved
//! to today. It writes only into a missing or empty folder, never into an existing vault.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use chrono::Utc;
use memry_desktop::sandbox::{ReplayOptions, SeedCounts, Template, replay};

use crate::seed_template::seed_store;

const USAGE: &str = "Usage: pnpm sandbox --vault=<path to a new or empty folder>";

pub fn run(args: &[String]) -> Result<(), String> {
    let target = resolve(
        parse(args)?,
        std::env::var_os("INIT_CWD").map(PathBuf::from),
    )?;
    if !is_missing_or_empty(&target)? {
        return Err(format!(
            "sandbox: {} is not empty. The sandbox never writes into an existing vault; pick a new folder.",
            target.display()
        ));
    }
    let crates = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
    let template = Template::load(
        &crates.join("memry-desktop/resources/sandbox"),
        &crates.join("memry-desktop/tests/fixtures/sandbox-assets"),
    )
    .map_err(|error| format!("sandbox: {error}"))?;
    let options = ReplayOptions {
        rebase_dates: true,
        now: Utc::now(),
        replace: false,
    };
    let counts = replay(&template, &target, &options, seed_store()?)
        .map_err(|error| format!("sandbox: {error}"))?;

    println!("Sandbox vault created at {}\n", target.display());
    let rows = rows(&counts);
    let width = rows.iter().map(|(name, _)| name.len()).max().unwrap_or(0);
    for (name, count) in rows {
        println!("  {name:width$}  {count}");
    }
    println!(
        "\nOpen it: run `pnpm --filter @memry/desktop tauri:dev`, then choose Open vault and pick {}",
        target.display()
    );
    Ok(())
}

/// `--vault=<path>` or `--vault <path>`, after the `--` pnpm passes on.
fn parse(args: &[String]) -> Result<PathBuf, String> {
    let mut iter = args.iter().filter(|arg| *arg != "--");
    let mut vault = None;
    while let Some(arg) = iter.next() {
        vault = match arg.split_once('=') {
            Some(("--vault", value)) => Some(value.to_owned()),
            None if arg == "--vault" => iter.next().cloned(),
            _ => return Err(USAGE.to_owned()),
        };
    }
    vault
        .filter(|vault| !vault.is_empty())
        .map(PathBuf::from)
        .ok_or_else(|| USAGE.to_owned())
}

/// `pnpm sandbox` runs `cd crates && cargo xtask sandbox`, so a relative `--vault` resolves
/// from the folder the caller ran pnpm in (`INIT_CWD`, which pnpm sets), not from `crates/`.
fn resolve(vault: PathBuf, init_cwd: Option<PathBuf>) -> Result<PathBuf, String> {
    let vault = match init_cwd {
        Some(base) if vault.is_relative() => base.join(vault),
        _ => vault,
    };
    std::path::absolute(vault).map_err(|error| error.to_string())
}

fn is_missing_or_empty(dir: &Path) -> Result<bool, String> {
    match fs::read_dir(dir) {
        Ok(mut entries) => Ok(entries.next().is_none()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(true),
        Err(error) => Err(format!("sandbox: {}: {error}", dir.display())),
    }
}

/// The generator's count table (`apps/cli/src/sandbox/generate.ts:38-55,72`), in its order, for
/// what the replay writes.
fn rows(counts: &SeedCounts) -> [(&'static str, usize); 18] {
    [
        ("notes", counts.notes),
        ("journal entries", counts.journal_entries),
        ("files", counts.files),
        ("projects", counts.projects),
        ("tasks", counts.tasks),
        ("inbox items", counts.inbox_items),
        ("calendar events", counts.calendar_events),
        ("reminders", counts.reminders),
        ("bookmarks", counts.bookmarks),
        ("templates", counts.templates),
        ("saved filters", counts.saved_filters),
        ("tags", counts.tags),
        ("tags with fields", counts.tags_with_fields),
        ("tasks with fields", counts.tasks_with_fields),
        ("task activity", counts.task_activity),
        ("versions", counts.versions),
        ("canvases", counts.canvases),
        ("pdf highlights", counts.pdf_highlights),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    use memry_desktop::sandbox::TemplateInfo;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|arg| (*arg).to_owned()).collect()
    }

    #[test]
    fn parses_the_vault_flag_in_both_forms() {
        assert_eq!(
            parse(&args(&["--", "--vault=/tmp/a"])),
            Ok(PathBuf::from("/tmp/a"))
        );
        assert_eq!(
            parse(&args(&["--vault", "/tmp/b"])),
            Ok(PathBuf::from("/tmp/b"))
        );
        for bad in [&[][..], &["--vault="], &["--vault"], &["--other=1"]] {
            assert_eq!(parse(&args(bad)), Err(USAGE.to_owned()), "{bad:?}");
        }
    }

    #[test]
    fn resolves_a_relative_vault_from_the_pnpm_callers_folder() {
        let root = std::path::absolute("/repo").unwrap();
        assert_eq!(
            resolve(PathBuf::from("tmp/Showcase"), Some(root.clone())),
            Ok(root.join("tmp/Showcase"))
        );
        let elsewhere = std::path::absolute("/elsewhere/Showcase").unwrap();
        assert_eq!(
            resolve(elsewhere.clone(), Some(root)),
            Ok(elsewhere.clone())
        );
        assert_eq!(
            resolve(PathBuf::from("Showcase"), None),
            Ok(std::env::current_dir().unwrap().join("Showcase"))
        );
    }

    #[test]
    fn never_writes_into_a_folder_with_files() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("Mine.md"), "# mine\n").unwrap();
        let refused = run(&args(&[&format!("--vault={}", dir.path().display())]));
        assert!(refused.unwrap_err().contains("is not empty"));
        let names: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(names, ["Mine.md"]);
    }

    /// The table prints every count of the template's `manifest.json`, in its order.
    #[test]
    fn the_table_is_the_manifests() {
        let manifest = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../memry-desktop/resources/sandbox/manifest.json");
        let info = TemplateInfo::parse(&fs::read(manifest).unwrap()).unwrap();
        let names: Vec<&str> = rows(&SeedCounts::default())
            .iter()
            .map(|(name, _)| *name)
            .collect();
        let expected: Vec<&str> = info.counts.keys().map(String::as_str).collect();
        assert_eq!(names, expected);
    }

    #[test]
    fn builds_the_sandbox_in_a_new_folder() {
        let dir = tempfile::tempdir().unwrap();
        let vault = dir.path().join("Showcase");
        run(&args(&["--vault", &vault.display().to_string()])).unwrap();
        assert!(vault.join(".memry/core/data.db").is_file());
    }
}
