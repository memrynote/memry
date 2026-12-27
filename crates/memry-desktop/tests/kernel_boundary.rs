//! The kernel / features cut of memry-desktop (#7704, plan in #7684). The kernel is the storage
//! layer every app feature stands on; it never names a feature module, so it can become a crate
//! of its own by renames alone. These two lists are the one record of which side a top-level
//! module is on: a new module joins one of them. A kernel file may name only kernel modules at
//! the crate root, through `crate::`, a `super::` chain that climbs to the root, or a group.
//! A module `lib.rs` re-exports from a lower crate (`pub use memry_web::{uri, web};`) is in
//! neither list: it has no `src/` tree here, and any file may name it.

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
    "vault",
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
    "pdf_highlights",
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

/// The kernel's sources: its own crate since #7714.
fn kernel_src() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../memry-desktop-kernel/src")
}

/// Every source file of the module in `file`, with its module depth, found as rustc finds them:
/// `mod x;` loads `x.rs` or `x/mod.rs` from the file's directory when it is a `mod.rs`, and from
/// `<stem>/` beside any other file, or loads the `#[path]` it names; an inline `mod a { … }`
/// block adds `a/`.
fn module_files(file: PathBuf, depth: usize, out: &mut Vec<(PathBuf, usize)>) {
    let text = fs::read_to_string(&file).unwrap_or_else(|e| panic!("{}: {e}", file.display()));
    let code = code_only(&text);
    let b = code.as_bytes();
    let parent = file.parent().unwrap().to_owned();
    let base = if file.ends_with("mod.rs") {
        parent.clone()
    } else {
        parent.join(file.file_stem().unwrap())
    };
    let mut braces = 0usize;
    let mut inline: Vec<(usize, String)> = Vec::new();
    // Where the item being read starts, its attributes included.
    let mut item_start = 0;
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'{' => {
                braces += 1;
                item_start = i + 1;
            }
            b'}' => {
                if inline.last().is_some_and(|(at, _)| *at == braces) {
                    inline.pop();
                }
                braces = braces.saturating_sub(1);
                item_start = i + 1;
            }
            b';' => item_start = i + 1,
            c if is_ident(c) && (i == 0 || !is_ident(b[i - 1])) => {
                let word = ident_at(&b[i..]);
                if word == "mod" {
                    let at = skip_space(b, i + 3);
                    let name = ident_at(&b[at..]).to_owned();
                    let dir = (inline.iter()).fold(base.clone(), |dir, (_, name)| dir.join(name));
                    match b.get(skip_space(b, at + name.len())) {
                        Some(b'{') => inline.push((braces + 1, name)),
                        Some(b';') => {
                            let attrs = &code[item_start..i];
                            let child = match attrs.find("#[path") {
                                Some(p) => {
                                    let quoted = text[item_start + p..].split('"').nth(1).unwrap();
                                    let from = if inline.is_empty() { &parent } else { &dir };
                                    from.join(quoted)
                                }
                                None if dir.join(format!("{name}.rs")).exists() => {
                                    dir.join(format!("{name}.rs"))
                                }
                                None => dir.join(&name).join("mod.rs"),
                            };
                            module_files(child, depth + inline.len() + 1, out);
                        }
                        _ => {}
                    }
                }
                i += word.len().max(1);
                continue;
            }
            _ => {}
        }
        i += 1;
    }
    out.push((file, depth));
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
        let raw_prefix = match rest {
            [b'b', b'r', ..] => 2,
            [b'r', ..] => 1,
            _ => 0,
        };
        let hashes = rest[raw_prefix..]
            .iter()
            .take_while(|&&c| c == b'#')
            .count();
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
        } else if raw_prefix > 0
            && (i == 0 || !is_ident(b[i - 1]))
            && rest.get(raw_prefix + hashes) == Some(&b'"')
        {
            let close: Vec<u8> = std::iter::once(b'"')
                .chain(std::iter::repeat_n(b'#', hashes))
                .collect();
            let start = raw_prefix + hashes + 1;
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

/// The identifier at the start of `s`, a raw identifier (`r#name`) read as its name.
fn ident_at(s: &[u8]) -> &str {
    let s = s.strip_prefix(b"r#").unwrap_or(s);
    let len = s.iter().take_while(|&&c| is_ident(c)).count();
    std::str::from_utf8(&s[..len]).unwrap()
}

fn skip_space(b: &[u8], mut j: usize) -> usize {
    while b.get(j).is_some_and(u8::is_ascii_whitespace) {
        j += 1;
    }
    j
}

/// What a root alias reads as: the paths through it cannot be followed, so the alias itself is
/// the violation.
const ROOT_ALIAS: &str = "crate as";

/// The top-level modules named by the path that goes on at `j`, `climbs` `super::` steps short
/// of the crate root: one name, or each item of a `{…}` group, where `self as x` at the root is
/// an alias of it.
fn root_segment(b: &[u8], j: usize, at: usize, climbs: usize, refs: &mut Vec<(usize, String)>) {
    let j = skip_space(b, j);
    if b.get(j) != Some(&b'{') {
        return root_item(b, j, at, climbs, refs);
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
                root_item(b, k, at, climbs, refs);
                item_start = false;
            }
            _ => {}
        }
    }
}

fn root_item(b: &[u8], k: usize, at: usize, climbs: usize, refs: &mut Vec<(usize, String)>) {
    let name = ident_at(&b[k..]);
    let after = skip_space(
        b,
        k + name.len() + if b[k..].starts_with(b"r#") { 2 } else { 0 },
    );
    let followed_by = |s: &[u8]| b[after..].starts_with(s);
    match (climbs, name) {
        (0, "self") if followed_by(b"as") && !is_ident(b[after + 2]) => {
            refs.push((at, ROOT_ALIAS.to_owned()));
        }
        (0, "self" | "super" | "") => {}
        (0, _) => refs.push((at, name.to_owned())),
        (_, "super") if followed_by(b"::") => root_segment(b, after + 2, at, climbs - 1, refs),
        _ => {}
    }
}

/// The top-level modules each path in `code` names at the crate root, with the byte offset of
/// the path: after `crate::` (or `$crate::`), and after a `super::` chain that climbs to the
/// root from a file `depth` modules deep (`src/a/b.rs` and `src/a/b/mod.rs` are 2), counting
/// the inline `mod x { … }` blocks it sits in. `crate as x` and `crate::{self as x}` read as
/// [`ROOT_ALIAS`].
fn root_refs(code: &str, depth: usize) -> Vec<(usize, String)> {
    let b = code.as_bytes();
    let mut refs = Vec::new();
    let mut braces = 0usize;
    // The brace depth of each open inline module's body.
    let mut inline: Vec<usize> = Vec::new();
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'{' => braces += 1,
            b'}' => {
                if inline.last() == Some(&braces) {
                    inline.pop();
                }
                braces = braces.saturating_sub(1);
            }
            c if is_ident(c) && (i == 0 || !is_ident(b[i - 1])) => {
                let word = ident_at(&b[i..]);
                let at = i;
                i += word.len().max(1);
                let j = skip_space(b, i);
                match word {
                    "mod" => {
                        let name = ident_at(&b[j..]);
                        if b.get(skip_space(b, j + name.len())) == Some(&b'{') {
                            inline.push(braces + 1);
                        }
                    }
                    "crate" if b[j..].starts_with(b"::") => {
                        root_segment(b, j + 2, at, 0, &mut refs);
                    }
                    "crate" if b[j..].starts_with(b"as") && !is_ident(b[j + 2]) => {
                        refs.push((at, ROOT_ALIAS.to_owned()));
                    }
                    "super" if b[..at].trim_ascii_end().ends_with(b"::") => {}
                    "super" => root_item(b, at, at, depth + inline.len(), &mut refs),
                    _ => {}
                }
                continue;
            }
            _ => {}
        }
        i += 1;
    }
    refs
}

/// Every module `lib.rs` declares at the top level, whatever its visibility.
fn declared_modules(lib: &str) -> Vec<String> {
    let code = code_only(lib);
    let b = code.as_bytes();
    let mut braces = 0usize;
    let mut out = Vec::new();
    for i in 0..b.len() {
        match b[i] {
            b'{' => braces += 1,
            b'}' => braces = braces.saturating_sub(1),
            _ if braces == 0
                && b[i..].starts_with(b"mod")
                && (i == 0 || !is_ident(b[i - 1]))
                && b.get(i + 3).is_some_and(u8::is_ascii_whitespace) =>
            {
                out.push(ident_at(&b[skip_space(b, i + 3)..]).to_owned());
            }
            _ => {}
        }
    }
    out
}

/// The modules `lib.rs` re-exports from another crate with a top-level `pub use <crate>::…;`,
/// by the name they take here. `crate::`, `self::` and `super::` re-exports are not lower crates.
fn reexported_modules(lib: &str) -> Vec<String> {
    let code = code_only(lib);
    let b = code.as_bytes();
    let mut braces = 0usize;
    let mut out = Vec::new();
    for i in 0..b.len() {
        match b[i] {
            b'{' => braces += 1,
            b'}' => braces = braces.saturating_sub(1),
            _ if braces == 0
                && b[i..].starts_with(b"pub use")
                && (i == 0 || !is_ident(b[i - 1])) =>
            {
                let from = skip_space(b, i + "pub use".len());
                let krate = ident_at(&b[from..]);
                let rest = skip_space(b, from + krate.len());
                if matches!(krate, "crate" | "self" | "super") || !b[rest..].starts_with(b"::") {
                    continue;
                }
                let end = rest + code[rest..].find(';').unwrap_or(code.len() - rest);
                let items = code[rest + 2..end]
                    .trim()
                    .trim_start_matches('{')
                    .trim_end_matches('}');
                for item in items
                    .split(',')
                    .map(str::trim)
                    .filter(|item| !item.is_empty())
                {
                    let name = item.rsplit([' ', ':']).next().unwrap_or(item);
                    out.push(name.to_owned());
                }
            }
            _ => {}
        }
    }
    out
}

/// The macros `code` exports: `#[macro_export]` puts them at the crate root, as `crate::<name>`.
fn exported_macros(code: &str) -> Vec<String> {
    code.match_indices("#[macro_export")
        .filter_map(|(at, _)| {
            let rules = at + code[at..].find("macro_rules!")? + "macro_rules!".len();
            Some(ident_at(&code.as_bytes()[skip_space(code.as_bytes(), rules)..]).to_owned())
        })
        .collect()
}

fn outside_kernel(name: &str) -> bool {
    !KERNEL.contains(&name)
}

#[test]
fn every_top_level_module_is_kernel_or_feature() {
    for (root, list) in [(src(), FEATURES), (kernel_src(), KERNEL)] {
        let lib = fs::read_to_string(root.join("lib.rs")).unwrap();
        let mut declared = declared_modules(&lib);
        declared.sort_unstable();
        let mut listed = list.to_vec();
        listed.sort_unstable();
        assert_eq!(
            declared,
            listed,
            "{}/lib.rs and its list in tests/kernel_boundary.rs differ: memry-desktop declares the \
             FEATURES, memry-desktop-kernel the KERNEL; put each top-level module in exactly one list",
            root.display()
        );
    }
}

#[test]
fn no_kernel_module_references_a_feature_module() {
    let mut files = Vec::new();
    for module in KERNEL {
        let file = kernel_src().join(format!("{module}.rs"));
        let root = if file.exists() {
            file
        } else {
            kernel_src().join(module).join("mod.rs")
        };
        module_files(root, 1, &mut files);
    }
    let files: Vec<(PathBuf, usize, String)> = (files.into_iter())
        .map(|(path, depth)| {
            let code = code_only(&fs::read_to_string(&path).unwrap());
            (path, depth, code)
        })
        .collect();
    let macros: Vec<String> = files
        .iter()
        .flat_map(|(_, _, code)| exported_macros(code))
        .collect();
    let reexported = reexported_modules(&fs::read_to_string(kernel_src().join("lib.rs")).unwrap());
    let mut violations = Vec::new();
    for (path, depth, code) in &files {
        let rel = path.strip_prefix(kernel_src()).unwrap_or(path);
        for (at, target) in root_refs(code, *depth) {
            if outside_kernel(&target) && !macros.contains(&target) && !reexported.contains(&target)
            {
                let line = code[..at].matches('\n').count() + 1;
                violations.push(format!("src/{}:{line} -> {target}", rel.display()));
            }
        }
    }
    assert!(
        violations.is_empty(),
        "kernel modules reference modules outside the kernel:\n  {}\nThe kernel names only \
         kernel modules. Move the shared item into a kernel module (the feature keeps its old \
         path with a `pub use`), or move the kernel file to the feature side (#7704). A new \
         top-level module joins KERNEL or FEATURES; a root alias (`crate as x`) hides what it \
         names, so name the module instead.",
        violations.join("\n  ")
    );
}

mod scanner {
    use super::*;

    fn names(code: &str, depth: usize) -> Vec<String> {
        root_refs(&code_only(code), depth)
            .into_iter()
            .map(|(_, name)| name)
            .collect()
    }

    #[test]
    fn groups_count_and_comments_and_strings_do_not() {
        let code = "use crate::{a::X, b::{c, d}, e};\n// crate::f\nlet s = \"crate::g\"; let r = \
                    r#\"crate::h\"#;\nlet c = '\"'; crate::i::j();\n/* crate::k */ $crate::l::m";
        assert_eq!(names(code, 1), ["a", "b", "e", "i", "l"]);
    }

    #[test]
    fn a_mod_of_any_visibility_is_declared_and_a_name_outside_the_kernel_is_flagged() {
        let lib = "pub mod a;\nmod stray;\npub(crate) mod stray2;\n";
        assert_eq!(declared_modules(lib), ["a", "stray", "stray2"]);
        let flagged: Vec<String> = names("crate::stray::f(); crate::stray2::g();", 1)
            .into_iter()
            .filter(|name| outside_kernel(name))
            .collect();
        assert_eq!(flagged, ["stray", "stray2"]);
    }

    #[test]
    fn a_super_chain_that_climbs_to_the_root_is_seen() {
        assert_eq!(names("use super::super::readwise::X;", 2), ["readwise"]);
        assert_eq!(
            names("use super::super::readwise::X;", 3),
            Vec::<String>::new()
        );
        assert_eq!(
            names("use super::{super::readwise::X, a};", 2),
            ["readwise"]
        );
        let inline = "mod tests { use super::super::readwise::X; }\nuse super::super::export::Y;";
        assert_eq!(names(inline, 2), ["export"]);
        assert_eq!(
            names("mod tests { use super::super::readwise::X; }", 1),
            ["readwise"]
        );
    }

    #[test]
    fn a_raw_identifier_reads_as_its_name() {
        assert_eq!(names("use crate::r#readwise::X;", 1), ["readwise"]);
    }

    #[test]
    fn a_raw_byte_string_ends_at_its_quote() {
        let code = r#"let p = br"C:\"; use crate::readwise::X; let s = "";"#;
        assert_eq!(names(code, 1), ["readwise"]);
    }

    #[test]
    fn a_module_reexported_from_a_lower_crate_is_read_from_lib_rs() {
        let lib = "pub mod a;\npub use memry_web::{uri, web};\npub use memry_x::y as z;\n\
                   pub use crate::a::B;\nuse other::c;\nmod m { pub use inner::d; }\n";
        assert_eq!(reexported_modules(lib), ["uri", "web", "z"]);
        assert_eq!(declared_modules(lib), ["a", "m"]);
        assert!(outside_kernel("web") && outside_kernel("uri"));
    }

    #[test]
    fn a_macro_a_kernel_file_exports_is_named_at_the_root() {
        let code = "#[macro_export]\nmacro_rules! node { () => {}; }";
        assert_eq!(exported_macros(&code_only(code)), ["node"]);
    }

    #[test]
    fn an_alias_of_the_crate_root_is_flagged() {
        let code = "use crate as root; root::readwise::X; use crate::{self as r2};";
        assert_eq!(names(code, 1), [ROOT_ALIAS, ROOT_ALIAS]);
        assert!(outside_kernel(ROOT_ALIAS));
    }
}
