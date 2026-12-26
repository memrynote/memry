//! `registry.rs` and `events/mod.rs` hold only the chain of areas. A command or event goes in
//! `registry/<area>.rs` and an event type in `events/<area>.rs`, so PRs in different areas never
//! edit the same file.

use std::path::Path;

fn source(path: &str) -> String {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("src").join(path);
    std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("read {}: {e}", path.display()))
}

/// A line that starts with a module path, as an area's `crate::commands::notes::notes_get,` or
/// `memry_desktop::ai::foo,`. Comments, `use` lines, `.typ::<...>()` calls and type paths such
/// as `Builder::<Wry>` start otherwise.
fn lists_path(line: &str) -> bool {
    line.trim_start().split_once("::").is_some_and(|(head, _)| {
        !head.is_empty()
            && head
                .chars()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
    })
}

fn defines_type(line: &str) -> bool {
    line.trim_start().starts_with("#[derive(")
}

fn assert_lists_none(file: &str, is_entry: fn(&str) -> bool) {
    let text = source(file);
    let line = text.lines().find(|line| is_entry(line));
    assert!(
        line.is_none(),
        "{file} lists `{}`: put it in its area's `registry/<area>.rs` or `events/<area>.rs`",
        line.unwrap_or_default().trim()
    );
}

#[test]
fn shared_registration_files_hold_only_the_chain() {
    assert_lists_none("registry.rs", lists_path);
    assert_lists_none("events/mod.rs", defines_type);
}

#[test]
fn only_code_lines_count_as_entries() {
    let paths = [
        ("    crate::commands::notes::notes_get,", true),
        ("    crate::events::NoteCreatedEvent,", true),
        ("    crate::fonts::system_fonts_list,", true),
        ("    memry_desktop::ai::proxy::ai_status,", true),
        (
            "/// An area lists `crate::commands::<module>::<name>`.",
            false,
        ),
        (
            "    .typ::<memry_desktop::ai::proxy::AiProviderHead>()",
            false,
        ),
        ("    Builder::<Wry>::new()", false),
    ];
    for (line, expected) in paths {
        assert_eq!(lists_path(line), expected, "{line}");
    }
    let types = [
        ("#[derive(Clone, Serialize, tauri_specta::Event)]", true),
        (
            "/// Each event has `#[derive(tauri_specta::Event)]`.",
            false,
        ),
    ];
    for (line, expected) in types {
        assert_eq!(defines_type(line), expected, "{line}");
    }
}
