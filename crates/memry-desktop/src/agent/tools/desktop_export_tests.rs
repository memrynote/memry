use std::path::Path;
use std::sync::Arc;

use serde_json::json;

use super::{ExportFormat, ExportRequest, export_request, vault_roots};
use crate::agent::mcp::{ToolError, ToolErrorCode};
use crate::notes::export::ExportWrite;
use crate::registry::{AppConfig, VaultRegistry};

/// A vault, the app's data folder and a folder outside both, each its own temp dir.
struct Dirs {
    vault: tempfile::TempDir,
    data: tempfile::TempDir,
    out: tempfile::TempDir,
}

fn dirs() -> Dirs {
    let dirs = Dirs {
        vault: tempfile::tempdir().unwrap(),
        data: tempfile::tempdir().unwrap(),
        out: tempfile::tempdir().unwrap(),
    };
    std::fs::create_dir(dirs.vault.path().join(".memry")).unwrap();
    dirs
}

fn call(operation: &str, output: impl Into<serde_json::Value>) -> serde_json::Value {
    json!({
        "operation": operation,
        "args": [{ "noteId": "n1", "pageSize": "A4", "outputPath": output.into() }],
    })
}

fn request(dirs: &Dirs, format: ExportFormat, path: &str) -> Result<ExportRequest, ToolError> {
    let operation = match format {
        ExportFormat::Pdf => "notes.exportPdf",
        ExportFormat::Html => "notes.exportHtml",
    };
    export_request(
        &call(operation, path),
        format,
        &[dirs.vault.path().to_owned()],
        dirs.data.path(),
    )
}

fn refused(result: Result<ExportRequest, ToolError>) -> String {
    let error = result.expect_err("the export ran");
    assert_eq!(error.code, ToolErrorCode::Validation, "{}", error.message);
    assert!(
        error.message.ends_with("Nothing was run."),
        "{}",
        error.message
    );
    error.message
}

fn text(path: &Path) -> String {
    path.to_str().unwrap().to_owned()
}

#[test]
fn the_input_is_the_schema_without_its_output_path_and_the_target_is_canonical() {
    let dirs = dirs();
    let path = dirs.out.path().join("plan.pdf");
    let request = request(&dirs, ExportFormat::Pdf, &text(&path)).unwrap();
    assert_eq!(request.input, json!({ "noteId": "n1", "pageSize": "A4" }));
    let folder = std::fs::canonicalize(dirs.out.path()).unwrap();
    assert_eq!(request.target, folder.join("plan.pdf"));
}

#[test]
fn a_missing_or_relative_output_path_runs_nothing() {
    let dirs = dirs();
    for args in [
        json!([{ "noteId": "n1" }]),
        json!([{ "noteId": "n1", "outputPath": "plan.html" }]),
        json!([{ "noteId": "n1", "outputPath": 7 }]),
        json!([]),
    ] {
        let call = json!({ "operation": "notes.exportHtml", "args": args });
        refused(export_request(
            &call,
            ExportFormat::Html,
            &[dirs.vault.path().to_owned()],
            dirs.data.path(),
        ));
    }
}

#[test]
fn a_dot_or_dot_dot_component_runs_nothing() {
    let dirs = dirs();
    let out = text(dirs.out.path());
    let vault = dirs.vault.path().file_name().unwrap().to_str().unwrap();
    for path in [
        format!("{out}/../{vault}/Plan.html"),
        format!("{out}/./plan.html"),
        format!("{out}/sub/../plan.html"),
    ] {
        let message = refused(request(&dirs, ExportFormat::Html, &path));
        assert!(message.contains("no . or .."), "{message}");
    }
}

#[test]
fn the_extension_must_match_the_format() {
    let dirs = dirs();
    let out = dirs.out.path();
    for (format, name) in [
        (ExportFormat::Pdf, "plan.html"),
        (ExportFormat::Pdf, "plan"),
        (ExportFormat::Html, "plan.pdf"),
        (ExportFormat::Html, "plan.md"),
        (ExportFormat::Html, ".bashrc"),
    ] {
        refused(request(&dirs, format, &text(&out.join(name))));
    }
    for (format, name) in [
        (ExportFormat::Pdf, "plan.PDF"),
        (ExportFormat::Html, "plan.htm"),
        (ExportFormat::Html, "plan.HTML"),
    ] {
        request(&dirs, format, &text(&out.join(name))).unwrap();
    }
}

#[test]
fn the_vault_its_memry_folder_and_the_app_data_folder_are_refused() {
    let dirs = dirs();
    let vault = dirs.vault.path();
    std::fs::create_dir(vault.join("Work")).unwrap();
    for path in [
        vault.join("Plan.html"),
        vault.join("Work/Plan.html"),
        vault.join(".memry/notes.html"),
        dirs.data.path().join("data.html"),
    ] {
        refused(request(&dirs, ExportFormat::Html, &text(&path)));
    }
}

#[test]
fn every_registered_vault_is_refused_not_only_the_open_one() {
    let dirs = dirs();
    let other = tempfile::tempdir().unwrap();
    let config = tempfile::tempdir().unwrap();
    let registry = VaultRegistry::new(Arc::new(AppConfig::load(
        config.path().join("memry-config.json"),
    )));
    registry.record_open(&text(other.path()), 1, 0).unwrap();
    let roots = vault_roots(dirs.vault.path(), &registry);
    assert_eq!(roots, [dirs.vault.path(), other.path()]);
    let export = |path: &Path| {
        let call = call("notes.exportHtml", text(path));
        export_request(&call, ExportFormat::Html, &roots, dirs.data.path())
    };
    refused(export(&other.path().join("Plan.html")));
    export(&dirs.out.path().join("plan.html")).unwrap();
}

#[test]
fn a_registered_vault_whose_folder_is_gone_does_not_block_an_export() {
    let dirs = dirs();
    let gone = dirs.out.path().join("moved-away");
    let roots = [dirs.vault.path().to_owned(), gone];
    let call = call("notes.exportHtml", text(&dirs.out.path().join("plan.html")));
    export_request(&call, ExportFormat::Html, &roots, dirs.data.path()).unwrap();
}

/// A root that exists but cannot be opened cannot be compared by identity: the export is refused.
#[cfg(unix)]
#[test]
fn a_vault_that_cannot_be_opened_refuses_the_export() {
    use std::os::unix::fs::PermissionsExt;
    let dirs = dirs();
    let locked = tempfile::tempdir().unwrap();
    std::fs::set_permissions(locked.path(), std::fs::Permissions::from_mode(0o000)).unwrap();
    let opens = std::fs::File::open(locked.path()).is_ok();
    let roots = [dirs.vault.path().to_owned(), locked.path().to_owned()];
    let call = call("notes.exportHtml", text(&dirs.out.path().join("plan.html")));
    let result = export_request(&call, ExportFormat::Html, &roots, dirs.data.path());
    std::fs::set_permissions(locked.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
    if opens {
        eprintln!("skipped: this user opens a mode 000 folder (root)");
        return;
    }
    let message = refused(result);
    assert!(message.contains("readable"), "{message}");
}

#[test]
fn a_folder_that_does_not_exist_is_refused() {
    let dirs = dirs();
    let path = dirs.out.path().join("missing/plan.html");
    refused(request(&dirs, ExportFormat::Html, &text(&path)));
}

#[test]
fn an_existing_file_stays_byte_identical() {
    let dirs = dirs();
    let path = dirs.out.path().join("plan.html");
    std::fs::write(&path, b"keep me").unwrap();
    refused(request(&dirs, ExportFormat::Html, &text(&path)));
    // The write itself refuses too, for a file that appears after the check.
    let error = ExportWrite::CreateNew
        .write(&path, b"<html>")
        .expect_err("replaced");
    assert_eq!(error.kind(), std::io::ErrorKind::AlreadyExists);
    assert_eq!(std::fs::read(&path).unwrap(), b"keep me");
}

#[cfg(unix)]
#[test]
fn a_symlink_never_leads_the_write_elsewhere() {
    let dirs = dirs();
    let note = dirs.vault.path().join("Plan.md");
    std::fs::write(&note, b"# Plan").unwrap();

    // A symlink as the file: refused by the check and by the write.
    let link = dirs.out.path().join("plan.html");
    std::os::unix::fs::symlink(&note, &link).unwrap();
    refused(request(&dirs, ExportFormat::Html, &text(&link)));
    ExportWrite::CreateNew
        .write(&link, b"<html>")
        .expect_err("followed the symlink");

    // A symlinked folder that points into the vault.
    let into_vault = dirs.out.path().join("docs");
    std::os::unix::fs::symlink(dirs.vault.path(), &into_vault).unwrap();
    refused(request(
        &dirs,
        ExportFormat::Html,
        &text(&into_vault.join("new.html")),
    ));

    assert_eq!(std::fs::read(&note).unwrap(), b"# Plan");
    assert!(!dirs.vault.path().join("new.html").exists());
}

/// `path` through the `/System/Volumes/Data` firmlink: the same folder, a path `canonicalize`
/// keeps as written.
#[cfg(target_os = "macos")]
fn firmlinked(path: &Path) -> std::path::PathBuf {
    let canonical = std::fs::canonicalize(path).unwrap();
    Path::new("/System/Volumes/Data").join(canonical.strip_prefix("/").unwrap())
}

#[cfg(target_os = "macos")]
#[test]
fn the_vault_and_the_data_folder_through_the_data_volume_firmlink_are_refused() {
    let dirs = dirs();
    for folder in [
        firmlinked(dirs.vault.path()),
        firmlinked(&dirs.vault.path().join(".memry")),
        firmlinked(dirs.data.path()),
    ] {
        assert!(
            folder.is_dir(),
            "{} is not on the data volume",
            folder.display()
        );
        assert_eq!(std::fs::canonicalize(&folder).unwrap(), folder);
        refused(request(
            &dirs,
            ExportFormat::Html,
            &text(&folder.join("new.html")),
        ));
    }
    let out = firmlinked(dirs.out.path()).join("plan.html");
    request(&dirs, ExportFormat::Html, &text(&out)).unwrap();
}

/// The vault through the `\\localhost\<drive>$` admin share: the same folder, which
/// `canonicalize` returns as `\\?\UNC\localhost\C$\...`. Skipped where the share is off (it needs
/// the Server service and an administrator), since only a share gives Windows a second path.
#[cfg(windows)]
#[test]
fn the_vault_through_the_admin_share_is_refused() {
    let dirs = dirs();
    let vault = text(&std::fs::canonicalize(dirs.vault.path()).unwrap());
    let local = vault.strip_prefix(r"\\?\").unwrap();
    let (drive, rest) = local.split_once(r":\").unwrap();
    let share = format!(r"\\localhost\{drive}$\{rest}");
    let Ok(canonical) = std::fs::canonicalize(&share) else {
        eprintln!("skipped: the admin share {share} is not reachable here");
        return;
    };
    assert!(!canonical.starts_with(&vault), "{}", canonical.display());
    refused(request(
        &dirs,
        ExportFormat::Html,
        &format!(r"{share}\new.html"),
    ));
}
