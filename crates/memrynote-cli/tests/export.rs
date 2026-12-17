//! `notes export-html|export-pdf|export-markdown` beyond the golden scenarios: untrusted note
//! markdown at any nesting on a 2 MiB stack, the reader's size cap, the note files
//! `export-markdown` refuses as the reader does, and the places the output differs from the
//! TypeScript CLI on purpose (`tests/golden/deliberate-differences/`).

use std::path::{Path, PathBuf};

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use memry_core::crypto::sodium;
use memry_desktop::seams::secure_store::DEVICE_PUBLIC_FILE;
use memry_desktop::vault::note_file::MAX_NOTE_BYTES;
use memrynote_cli::{CliDeps, CliIo, run_cli};
use serde_json::Value;

#[derive(Default)]
struct Captured {
    out: String,
    err: String,
}

impl CliIo for Captured {
    fn out(&mut self, line: &str) {
        self.out.push_str(line);
    }
    fn err(&mut self, line: &str) {
        self.err.push_str(line);
    }
}

/// A vault the command line can write notes in, in `dir`.
struct Rig {
    deps: CliDeps,
    vault: PathBuf,
}

impl Rig {
    fn new(dir: &Path) -> Self {
        let app_data = dir.join("appdata");
        std::fs::create_dir_all(&app_data).unwrap();
        let (public, _) = sodium::sign_seed_keypair(&[7u8; 32]).unwrap();
        std::fs::write(
            app_data.join(DEVICE_PUBLIC_FILE),
            format!("{}\n", STANDARD.encode(public)),
        )
        .unwrap();
        let deps = CliDeps {
            data_dir: Some(app_data),
            cwd: dir.to_path_buf(),
            home: None,
            electron_profile: None,
            version: String::new(),
        };
        Self {
            deps,
            vault: dir.join("vault"),
        }
    }

    /// The exit code and the captured output of `--json --vault <vault> <words>`.
    fn run(&self, words: &[&str]) -> (i32, Captured) {
        let mut argv = vec!["--json".to_owned(), "--vault".to_owned()];
        argv.push(self.vault.to_str().unwrap().to_owned());
        argv.extend(words.iter().map(|word| (*word).to_owned()));
        let mut io = Captured::default();
        let exit = run_cli(&argv, &mut io, &self.deps);
        (exit, io)
    }

    /// `notes create <title> --content <content>`: the note's id and its file.
    fn create(&self, title: &str, content: &str) -> (String, PathBuf) {
        let (exit, io) = self.run(&["notes", "create", title, "--content", content]);
        assert_eq!(exit, 0, "{}", io.err);
        let created: Value = serde_json::from_str(&io.out).unwrap();
        (
            created["id"].as_str().unwrap().to_owned(),
            self.vault.join(created["path"].as_str().unwrap()),
        )
    }

    /// Exports note `id` with `subcommand` to `name` beside the vault; the file's text.
    fn export(&self, subcommand: &str, id: &str, name: &str, flags: &[&str]) -> String {
        let target = self.deps.cwd.join(name);
        let mut words = vec!["notes", subcommand, id, target.to_str().unwrap()];
        words.extend(flags);
        let (exit, io) = self.run(&words);
        assert_eq!(exit, 0, "{}", io.err);
        std::fs::read_to_string(target).unwrap()
    }
}

/// Note markdown is untrusted (synced, imported, written by other apps). Each export renders it
/// on a 2 MiB stack at any nesting: comrak's parser and the `marked` writer
/// (`memry_desktop::export::render_markdown`) hold no recursion per level, and the plain-text
/// passes of the PDF are regexes without backtracking.
#[test]
fn deep_nesting_exports_on_a_small_stack() {
    let dir = tempfile::tempdir().unwrap();
    let rig = Rig::new(dir.path());
    let shapes = [
        ">".repeat(100_000),
        "[".repeat(100_000),
        "*".repeat(100_000),
        "<div>".repeat(50_000),
        "[[".repeat(50_000) + &"]]".repeat(50_000),
        (0..2_000)
            .map(|depth| format!("{}- item\n", "  ".repeat(depth)))
            .collect(),
        (0..2_000)
            .map(|depth| format!("{}1. item\n", "   ".repeat(depth)))
            .collect(),
    ];
    let ids: Vec<String> = shapes
        .iter()
        .enumerate()
        .map(|(at, shape)| rig.create(&format!("Shape {at}"), shape).0)
        .collect();
    std::thread::Builder::new()
        .stack_size(2 << 20)
        .spawn(move || {
            for id in ids {
                let html = rig.export("export-html", &id, "out.html", &[]);
                assert!(html.ends_with("</html>"), "{id}");
                let pdf = rig.export("export-pdf", &id, "out.pdf", &[]);
                assert!(pdf.starts_with("%PDF-1.4\n"), "{id}");
                assert!(pdf.ends_with("%%EOF\n"), "{id}");
            }
        })
        .unwrap()
        .join()
        .unwrap();
}

/// The HTML and PDF exports read the note through the app's reader, which refuses a file over
/// `MAX_NOTE_BYTES` before a byte of it is read: the export exits 1, names the cap and writes no
/// file. The TypeScript CLI read any size into memory.
#[test]
fn a_note_over_the_size_cap_is_not_read_or_exported() {
    let dir = tempfile::tempdir().unwrap();
    let rig = Rig::new(dir.path());
    let (id, file) = rig.create("Big", "body");
    std::fs::OpenOptions::new()
        .write(true)
        .open(&file)
        .unwrap()
        .set_len(MAX_NOTE_BYTES + 1)
        .unwrap();
    for (subcommand, name) in [("export-html", "big.html"), ("export-pdf", "big.pdf")] {
        let target = dir.path().join("out").join(name);
        let (exit, io) = rig.run(&["notes", subcommand, &id, target.to_str().unwrap()]);
        assert_eq!(exit, 1, "{subcommand}");
        assert!(
            io.err
                .starts_with(&format!("note file is larger than {MAX_NOTE_BYTES} bytes")),
            "{subcommand}: {}",
            io.err
        );
        assert_eq!(io.out, "", "{subcommand}");
        assert!(!target.exists(), "{subcommand} wrote {}", target.display());
    }
}

/// Deliberate difference: the HTML export renders through Step 34's `marked` writer, which gets
/// comrak's tree with each character reference decoded, so `&copy;` and `&#169;` are written as
/// `©`, the page the same. `&amp;`, `&lt;`, `&gt;` and `&quot;` come out as the TypeScript
/// wrote them.
#[test]
fn an_export_writes_a_character_reference_as_its_character() {
    let dir = tempfile::tempdir().unwrap();
    let rig = Rig::new(dir.path());
    let (id, _) = rig.create("Entities", "a &copy; b &#169; c &amp; &lt;x&gt; &quot;");
    let html = rig.export("export-html", &id, "e.html", &["--no-metadata"]);
    assert!(
        html.contains("<p>a © b © c &amp; &lt;x&gt; &quot;</p>"),
        "{html}"
    );
}

/// Deliberate difference: an unknown `--page-size` exits 1 with the sizes there are, and no
/// folder or file is made. The TypeScript CLI made the folder, then crashed with `Cannot read
/// properties of undefined (reading 'height')`.
#[test]
fn an_export_to_an_unknown_page_size_is_refused_in_words() {
    let dir = tempfile::tempdir().unwrap();
    let rig = Rig::new(dir.path());
    let (id, _) = rig.create("Paged", "body");
    let target = dir.path().join("pages").join("p.pdf");
    for size in ["a4", "Tabloid", "true"] {
        let (exit, io) = rig.run(&[
            "notes",
            "export-pdf",
            &id,
            target.to_str().unwrap(),
            "--page-size",
            size,
        ]);
        assert_eq!(exit, 1, "{size}");
        assert_eq!(
            io.err,
            format!("Invalid page size: {size}. Use A4, Letter or Legal.")
        );
        assert!(!target.parent().unwrap().exists(), "{size}");
    }
    let pdf = rig.export("export-pdf", &id, "p.pdf", &["--page-size", "Legal"]);
    assert!(pdf.contains("/MediaBox [0 0 612 1008]"), "{pdf}");
}

/// Deliberate difference: `export-markdown` copies the file the app's reader would open, so a
/// note file linked out of the vault is not copied, as `notes get` and the HTML and PDF exports
/// do not read it. The TypeScript CLI copied whatever the link pointed at.
#[cfg(unix)]
#[test]
fn an_export_does_not_copy_a_note_file_linked_out_of_the_vault() {
    let dir = tempfile::tempdir().unwrap();
    let rig = Rig::new(dir.path());
    let (id, file) = rig.create("Linked", "body");
    let outside = dir.path().join("secret.txt");
    std::fs::write(&outside, "not a note").unwrap();
    std::fs::remove_file(&file).unwrap();
    std::os::unix::fs::symlink(&outside, &file).unwrap();
    let target = dir.path().join("out").join("linked.md");
    let (exit, io) = rig.run(&["notes", "export-markdown", &id, target.to_str().unwrap()]);
    assert_eq!(exit, 1);
    assert!(
        io.err
            .starts_with("note file resolves outside the vault, which MemryNote does not open"),
        "{}",
        io.err
    );
    assert!(
        !target.parent().unwrap().exists(),
        "a refused export made its folder"
    );
    let (exit, _) = rig.run(&["notes", "export-markdown", &id, target.to_str().unwrap()]);
    assert_eq!(exit, 1, "refused every time");
}

/// A note file whose real location the reader cannot resolve is refused with the system's error,
/// not copied without the out-of-vault check. Here a link to a file whose real path is longer
/// than the system allows: `realpath` fails on it, while the kernel, walking one folder at a
/// time through short links, still opens it.
#[cfg(unix)]
#[test]
fn an_export_refuses_a_note_file_whose_real_path_cannot_be_resolved() {
    let dir = tempfile::tempdir().unwrap();
    let rig = Rig::new(dir.path());
    let (id, file) = rig.create("Deep", "body");
    // 22 folders of 200 bytes, over Linux's 4096-byte PATH_MAX, each reached through a link `h`.
    let name = "d".repeat(200);
    let mut deep = dir.path().join("deep");
    std::fs::create_dir(&deep).unwrap();
    for _ in 0..22 {
        std::fs::create_dir(deep.join(&name)).unwrap();
        std::os::unix::fs::symlink(&name, deep.join("h")).unwrap();
        deep.push("h");
    }
    std::fs::write(deep.join("secret.md"), "outside").unwrap();
    std::fs::remove_file(&file).unwrap();
    std::os::unix::fs::symlink(deep.join("secret.md"), &file).unwrap();
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "outside");
    assert!(
        std::fs::canonicalize(&file).is_err(),
        "the real path resolved"
    );
    let target = dir.path().join("out").join("deep.md");
    let (exit, io) = rig.run(&["notes", "export-markdown", &id, target.to_str().unwrap()]);
    assert_eq!(exit, 1, "{}", io.out);
    assert!(io.err.starts_with("File name too long"), "{}", io.err);
    assert!(
        io.err.ends_with(&format!(
            ", copyfile '{}' -> '{}'",
            file.display(),
            target.display()
        )),
        "{}",
        io.err
    );
    assert!(!target.parent().unwrap().exists());
}

/// The copy reads the note file through the reader's open, so a note file with a second hard
/// link (here one outside the vault) is refused in the words `notes get` refuses it with.
#[test]
fn an_export_does_not_copy_a_note_file_with_another_hard_link() {
    let dir = tempfile::tempdir().unwrap();
    let rig = Rig::new(dir.path());
    let (id, file) = rig.create("Linked", "body");
    std::fs::hard_link(&file, dir.path().join("second.md")).unwrap();
    let target = dir.path().join("out").join("linked.md");
    let (exit, io) = rig.run(&["notes", "export-markdown", &id, target.to_str().unwrap()]);
    assert_eq!(exit, 1, "{}", io.out);
    let reason = "note file has another hard link, which MemryNote does not open; copy it to a new file to use it";
    assert_eq!(
        io.err,
        format!(
            "{reason}, copyfile '{}' -> '{}'",
            file.display(),
            target.display()
        )
    );
    assert!(!target.parent().unwrap().exists());
    let (exit, io) = rig.run(&["notes", "get", &id]);
    assert_eq!(exit, 1);
    assert!(
        io.err.starts_with(&format!("{reason}, open '")),
        "{}",
        io.err
    );
}

/// A missing file keeps the CLI's copyfile error without leaving a folder behind.
#[test]
fn an_export_of_a_missing_note_file_makes_no_folder() {
    let dir = tempfile::tempdir().unwrap();
    let rig = Rig::new(dir.path());
    let (id, file) = rig.create("Gone", "body");
    std::fs::remove_file(&file).unwrap();
    let target = dir.path().join("out").join("gone.md");
    let (exit, io) = rig.run(&["notes", "export-markdown", &id, target.to_str().unwrap()]);
    assert_eq!(exit, 1, "{}", io.out);
    assert_eq!(
        io.err,
        format!(
            "ENOENT: no such file or directory, copyfile '{}' -> '{}'",
            file.display(),
            target.display()
        )
    );
    assert!(!target.parent().unwrap().exists());
}

/// A note file inside the vault is copied byte for byte over whatever the target held, with its
/// mode on Unix, as `fs.copyFile` copies it.
#[test]
fn an_export_copies_the_note_file_and_its_mode() {
    let dir = tempfile::tempdir().unwrap();
    let rig = Rig::new(dir.path());
    let (id, file) = rig.create("Kept", "body\r\nline \u{1F600}");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o600)).unwrap();
    }
    let target = dir.path().join("out").join("kept.md");
    std::fs::create_dir(target.parent().unwrap()).unwrap();
    std::fs::write(&target, "x".repeat(4096)).unwrap();
    let copied = rig.export("export-markdown", &id, "out/kept.md", &[]);
    assert_eq!(copied.as_bytes(), std::fs::read(&file).unwrap());
    let same = rig.export("export-markdown", &id, file.to_str().unwrap(), &[]);
    assert_eq!(
        same, copied,
        "exporting onto the source must not truncate it"
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(&target).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
    }
}

/// Deny chmod only on the disposable target so a later correction cannot hide its creation mode.
#[cfg(target_os = "macos")]
#[test]
fn markdown_export_creates_a_private_file_before_setting_permissions() {
    use std::os::unix::fs::PermissionsExt;

    let dir = tempfile::tempdir().unwrap();
    let rig = Rig::new(dir.path());
    let (id, file) = rig.create("Private", "body");
    std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o400)).unwrap();
    let target = dir.path().canonicalize().unwrap().join("private.md");
    let out = std::process::Command::new("/usr/bin/sandbox-exec")
        .arg("-D")
        .arg(format!("TARGET={}", target.display()))
        .args([
            "-p",
            r#"(version 1)(allow default)(deny file-write-mode (literal (param "TARGET")))"#,
        ])
        .arg(env!("CARGO_BIN_EXE_memrynote-cli"))
        .env("MEMRY_APP_DATA_DIR", dir.path().join("appdata"))
        .env("MEMRY_ELECTRON_PROFILE_DIR", dir.path().join("profile"))
        .arg("--vault")
        .arg(&rig.vault)
        .args(["notes", "export-markdown", &id])
        .arg(&target)
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(1), "{out:?}");
    assert!(
        String::from_utf8_lossy(&out.stderr).contains("EPERM"),
        "{out:?}"
    );
    assert_eq!(
        target.metadata().unwrap().permissions().mode() & 0o777,
        0o400
    );
}

#[cfg(unix)]
#[test]
fn markdown_export_streams_to_a_fifo_without_changing_its_mode() {
    use std::io::Read;
    use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};

    let dir = tempfile::tempdir().unwrap();
    let rig = Rig::new(dir.path());
    let (id, file) = rig.create("Pipe", "body");
    let target = dir.path().join("output.fifo");
    assert!(
        std::process::Command::new("mkfifo")
            .arg(&target)
            .status()
            .unwrap()
            .success()
    );
    std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o600)).unwrap();
    std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o400)).unwrap();
    let mut reader = std::fs::File::options()
        .read(true)
        .custom_flags(libc::O_NONBLOCK)
        .open(&target)
        .unwrap();
    let (exit, io) = rig.run(&["notes", "export-markdown", &id, target.to_str().unwrap()]);
    assert_eq!(exit, 0, "{}", io.err);
    let mut bytes = Vec::new();
    reader.read_to_end(&mut bytes).unwrap();
    assert_eq!(bytes, std::fs::read(file).unwrap());
    assert_eq!(
        target.metadata().unwrap().permissions().mode() & 0o777,
        0o600
    );
}
