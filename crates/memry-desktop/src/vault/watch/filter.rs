//! Which paths the watcher looks at: the `ignored` function of the chokidar options in
//! `vault/watcher.ts`, over vault-relative `/` paths.
//!
//! Ignored: any name starting with a dot (`.memry`, `.git`, `.obsidian`, editor temp files),
//! the vault root's `attachments` folder (the app's own; a nested one is the user's, #3161), and
//! any folder or file named like an exclude pattern. Electron matched the pattern against the
//! absolute path, so a vault that itself sat inside a folder named `node_modules` ignored
//! everything; matching the relative path does not.

use super::super::file_types::{is_canvas_file_path, is_supported_path};
use super::super::layout::ATTACHMENTS_DIR;

pub struct WatchFilter {
    exclude: Vec<String>,
}

impl WatchFilter {
    pub fn new(exclude: Vec<String>) -> Self {
        Self { exclude }
    }

    /// Whether `rel` or any folder above it is ignored.
    pub fn ignores(&self, rel: &str) -> bool {
        rel.split('/').any(|name| name.starts_with('.'))
            // The root attachments folder, or a file named so at the root.
            || rel.split('/').next() == Some(ATTACHMENTS_DIR)
            || self.excludes(rel)
    }

    /// Whether `rel` is the root attachments folder or under it, and not hidden: what the
    /// locked attachments look at (Electron's `attachment-watch.ts` ignores only hidden names).
    pub fn in_attachments(&self, rel: &str) -> bool {
        rel.split('/').next() == Some(ATTACHMENTS_DIR)
            && !rel.split('/').any(|name| name.starts_with('.'))
    }

    /// Whether an exclude pattern covers `rel` or a folder above it: the user's own exclusion,
    /// without the hidden names and the root attachments folder the watcher skips as well.
    pub fn excludes(&self, rel: &str) -> bool {
        if rel
            .split('/')
            .any(|name| self.exclude.iter().any(|pattern| pattern == name))
        {
            return true;
        }
        // A pattern with a separator (`vendor/cache`) names a path, not a name.
        let framed = format!("/{rel}/");
        self.exclude
            .iter()
            .any(|p| p.contains('/') && framed.contains(&format!("/{p}/")))
    }

    /// A file the index takes: a supported type. Canvas documents are watched in Electron
    /// only so a removal becomes a canvas delete, which is the canvas step's.
    pub fn takes_file(&self, rel: &str) -> bool {
        !self.ignores(rel) && is_supported_path(rel) && !is_canvas_file_path(rel)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn filter() -> WatchFilter {
        WatchFilter::new(vec!["node_modules".into(), "vendor/cache".into()])
    }

    #[test]
    fn hidden_excluded_and_the_root_attachments_folder_are_ignored() {
        let f = filter();
        for rel in [
            ".memry/core/data.db",
            "notes/.hidden.md",
            ".git/x.md",
            "attachments",
            "attachments/a.png",
            "attachments/n1/a.png",
            "node_modules/p/readme.md",
            "a/node_modules/x.md",
            "vendor/cache/x.md",
            "a/vendor/cache/deep/x.md",
        ] {
            assert!(f.ignores(rel), "{rel}");
        }
        for rel in [
            "notes/a.md",
            "notes/attachments/b.md",
            // Matched by name, not prefix (Electron's watcher-windows-paths.test.ts).
            "attachments-old/a.png",
            "Projects/attachments",
            "Projects/attachments/a.png",
            "vendor/other.md",
            "node_modules_not.md",
        ] {
            assert!(!f.ignores(rel), "{rel}");
        }
        assert!(f.in_attachments("attachments/n1/a.png"));
        assert!(!f.in_attachments("attachments-old/a.png"));
        assert!(!f.in_attachments("Projects/attachments/a.png"));
    }

    #[test]
    fn only_supported_non_canvas_files_are_taken() {
        let f = filter();
        assert!(f.takes_file("a.md"));
        assert!(f.takes_file("img/p.PNG"));
        assert!(!f.takes_file("a.txt"));
        assert!(!f.takes_file("canvases/c.excalidraw"));
    }
}
