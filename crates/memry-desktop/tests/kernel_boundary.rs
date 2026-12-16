//! The kernel / features cut of memry-desktop (#7704, plan in #7684). The kernel is the storage
//! layer every app feature stands on; it never names a feature module, so it can become a crate
//! of its own by renames alone. These two lists are the one record of which side a top-level
//! module is on: a new module joins one of them.

use std::fs;
use std::path::{Path, PathBuf};

const KERNEL: &[&str] = &[
    "attachments",
    "command_failure",
    "config",
    "editor",
    "error",
    "export",
    "http",
    "i18n",
    "journal",
    "launch_env",
    "launch_timeline",
    "locale",
    "locks",
    "logging",
    "notes",
    "oauth",
    "paths",
    "redact",
    "registry",
    "sandbox",
    "seams",
    "session",
    "settings",
    "shell",
    "startup_values",
    "sync",
    "tags",
    "tasks",
    "telemetry",
    "templates",
    "uri",
    "vault",
    "web",
    "web_fetch",
];

const FEATURES: &[&str] = &[
    "account",
    "agent",
    "ai",
    "billing",
    "bookmarks",
    "calendar",
    "calendar_providers",
    "canvas",
    "e2e",
    "electron_import",
    "embedding",
    "fold",
    "folder_view",
    "graph",
    "home",
    "import",
    "large_file",
    "onboarding",
    "readwise",
    "recents",
    "search",
    "services",
    "sticky",
    "updater",
];

fn src() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("src")
}

fn rust_files(dir: &Path, out: &mut Vec<PathBuf>) {
    for entry in fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            rust_files(&path, out);
        } else if path.extension().is_some_and(|ext| ext == "rs") {
            out.push(path);
        }
    }
}

/// `text` with comments, string literals and char literals blanked, newlines kept, so a doc
/// link or a log message naming a module is not a reference and line numbers still hold.
fn code_only(text: &str) -> String {
    let b = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    let blank = |out: &mut String, s: &[u8]| {
        for &c in s {
            out.push(if c == b'\n' { '\n' } else { ' ' });
        }
    };
    while i < b.len() {
        let rest = &b[i..];
        let end = if rest.starts_with(b"//") {
            rest.iter().position(|&c| c == b'\n').unwrap_or(rest.len())
        } else if rest.starts_with(b"/*") {
            let mut depth = 0;
            let mut j = 0;
            loop {
                if j >= rest.len() {
                    break rest.len();
                } else if rest[j..].starts_with(b"/*") {
                    depth += 1;
                    j += 2;
                } else if rest[j..].starts_with(b"*/") {
                    depth -= 1;
                    j += 2;
                    if depth == 0 {
                        break j;
                    }
                } else {
                    j += 1;
                }
            }
        } else if rest[0] == b'r'
            && (i == 0 || !is_ident(b[i - 1]))
            && rest[1..].iter().take_while(|&&c| c == b'#').count() + 1 < rest.len()
            && rest[1 + rest[1..].iter().take_while(|&&c| c == b'#').count()] == b'"'
        {
            let hashes = rest[1..].iter().take_while(|&&c| c == b'#').count();
            let close: Vec<u8> = std::iter::once(b'"')
                .chain(std::iter::repeat_n(b'#', hashes))
                .collect();
            let start = 2 + hashes;
            rest[start..]
                .windows(close.len())
                .position(|w| w == close.as_slice())
                .map_or(rest.len(), |p| start + p + close.len())
        } else if rest[0] == b'"' {
            let mut j = 1;
            while j < rest.len() && rest[j] != b'"' {
                j += if rest[j] == b'\\' { 2 } else { 1 };
            }
            (j + 1).min(rest.len())
        } else if rest[0] == b'\'' && rest.get(1) == Some(&b'\\') {
            rest[2..]
                .iter()
                .position(|&c| c == b'\'')
                .map_or(1, |p| p + 3)
        } else if rest[0] == b'\'' && rest.get(2) == Some(&b'\'') {
            3
        } else {
            let len = std::str::from_utf8(&rest[..rest.len().min(4)]).map_or_else(
                |e| e.valid_up_to().max(1),
                |s| s.chars().next().map_or(1, char::len_utf8),
            );
            out.push_str(&text[i..i + len]);
            i += len;
            continue;
        };
        blank(&mut out, &rest[..end]);
        i += end;
    }
    out
}

fn is_ident(c: u8) -> bool {
    c.is_ascii_alphanumeric() || c == b'_'
}

fn ident_at(s: &[u8]) -> &str {
    let len = s.iter().take_while(|&&c| is_ident(c)).count();
    std::str::from_utf8(&s[..len]).unwrap()
}

/// The top-level modules named by each `crate::` path in `code`, with the byte offset of the
/// path. A `crate::{a::X, b}` group names `a` and `b`.
fn crate_refs(code: &str) -> Vec<(usize, String)> {
    let b = code.as_bytes();
    let mut refs = Vec::new();
    let mut from = 0;
    while let Some(found) = code[from..].find("crate::") {
        let at = from + found;
        from = at + "crate::".len();
        if at > 0 && is_ident(b[at - 1]) {
            continue;
        }
        let mut j = from;
        while b.get(j).is_some_and(u8::is_ascii_whitespace) {
            j += 1;
        }
        if b.get(j) != Some(&b'{') {
            refs.push((at, ident_at(&b[j..]).to_owned()));
            continue;
        }
        let mut depth = 0;
        let mut item_start = true;
        for k in j..b.len() {
            match b[k] {
                b'{' => {
                    depth += 1;
                    item_start = depth == 1;
                }
                b'}' => {
                    depth -= 1;
                    if depth == 0 {
                        break;
                    }
                }
                b',' if depth == 1 => item_start = true,
                c if item_start && depth == 1 && is_ident(c) => {
                    refs.push((at, ident_at(&b[k..]).to_owned()));
                    item_start = false;
                }
                _ => {}
            }
        }
    }
    refs
}

#[test]
fn every_top_level_module_is_kernel_or_feature() {
    let lib = fs::read_to_string(src().join("lib.rs")).unwrap();
    let mut declared: Vec<&str> = lib
        .lines()
        .filter_map(|line| line.trim().strip_prefix("pub mod "))
        .map(|rest| rest.trim_end_matches(';').trim())
        .collect();
    declared.sort_unstable();
    let mut listed: Vec<&str> = KERNEL.iter().chain(FEATURES).copied().collect();
    listed.sort_unstable();
    assert_eq!(
        declared, listed,
        "src/lib.rs and the KERNEL / FEATURES lists of tests/kernel_boundary.rs differ: put each \
         top-level module in exactly one list"
    );
}

#[test]
fn no_kernel_module_references_a_feature_module() {
    let mut violations = Vec::new();
    for module in KERNEL {
        let mut files = Vec::new();
        let file = src().join(format!("{module}.rs"));
        if file.exists() {
            files.push(file);
        }
        let dir = src().join(module);
        if dir.is_dir() {
            rust_files(&dir, &mut files);
        }
        for path in files {
            let code = code_only(&fs::read_to_string(&path).unwrap());
            for (at, target) in crate_refs(&code) {
                if FEATURES.contains(&target.as_str()) {
                    let line = code[..at].matches('\n').count() + 1;
                    let rel = path.strip_prefix(src()).unwrap().display();
                    violations.push(format!("src/{rel}:{line} -> crate::{target}"));
                }
            }
        }
    }
    assert!(
        violations.is_empty(),
        "kernel modules reference feature modules:\n  {}\nThe kernel never names a feature \
         module. Move the shared item into a kernel module (the feature keeps its old path with a \
         `pub use`), or move the kernel file to the feature side (#7704).",
        violations.join("\n  ")
    );
}

#[test]
fn the_scan_sees_groups_and_skips_comments_and_strings() {
    let code = code_only(
        "use crate::{a::X, b::{c, d}, e};\n// crate::f\nlet s = \"crate::g\"; let r = r#\"crate::h\"#;\n\
         let c = '\"'; crate::i::j();\n/* crate::k */ $crate::l::m",
    );
    let names: Vec<String> = crate_refs(&code).into_iter().map(|(_, n)| n).collect();
    assert_eq!(names, ["a", "b", "e", "i", "l"]);
}
