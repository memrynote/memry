//! `notes export-html|export-pdf|export-markdown` beyond the golden scenarios: untrusted note
//! markdown at any nesting on a 2 MiB stack, the reader's size cap, and the two places the
//! output differs from the TypeScript CLI on purpose (`tests/golden/deliberate-differences/`).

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
    assert!(!target.exists());
    let (exit, _) = rig.run(&["notes", "export-markdown", &id, target.to_str().unwrap()]);
    assert_eq!(exit, 1, "refused every time");
}
