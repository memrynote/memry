use std::path::{Path, PathBuf};

use serde_json::json;

use super::{ExportFormat, ExportRequest, export_request};
use crate::agent::mcp::{ToolError, ToolErrorCode};
use crate::notes::export::ExportWrite;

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
        dirs.vault.path(),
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
            dirs.vault.path(),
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
    let into_vault: PathBuf = dirs.out.path().join("docs");
    std::os::unix::fs::symlink(dirs.vault.path(), &into_vault).unwrap();
    refused(request(
        &dirs,
        ExportFormat::Html,
        &text(&into_vault.join("new.html")),
    ));

    assert_eq!(std::fs::read(&note).unwrap(), b"# Plan");
    assert!(!dirs.vault.path().join("new.html").exists());
}
