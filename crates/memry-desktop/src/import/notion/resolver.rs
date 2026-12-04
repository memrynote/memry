//! `NotionResolverInfo` (`apps/desktop/src/main/import/notion/resolver.ts`): the pages and
//! attachments the scan found, the folder each page lands in, and the attachment a body ref
//! names.

use std::cell::Cell;
use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

use memchr::memmem::Finder;
use memry_core::markdown::frontmatter::js_trim;
use regex::Regex;

use super::page::posix_dirname;
use crate::import::zip::EntryAt;

/// `ID_SUFFIX`: whitespace, then a Notion id, at the end of a folder name.
static ID_SUFFIX: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"[\t\n\x0B\x0C\r \u{A0}\u{1680}\u{2000}-\u{200A}\u{2028}\u{2029}\u{202F}\u{205F}\u{3000}\u{FEFF}]+[a-z0-9]{32}$")
        .expect("valid regex")
});
static TRAILING_DOT_SPACE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[. ]+$").expect("valid regex"));
static NUMBER_SUFFIX: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r" [0-9]+$").expect("valid regex"));

thread_local! {
    static LOOKUPS: Cell<usize> = const { Cell::new(0) };
}

/// Searches of the attachment paths this thread has run, for the complexity tests.
#[doc(hidden)]
pub fn attachment_lookups() -> usize {
    LOOKUPS.with(Cell::get)
}

/// `NotionFileInfo`, less `fullLinkPathNeeded`, which nothing reads.
#[derive(Debug, Clone)]
pub(super) struct PageInfo {
    pub title: String,
    pub parent_ids: Vec<String>,
    pub path: String,
    /// `toISOString()` of the page's created and last edited times.
    pub created: Option<String>,
    pub modified: Option<String>,
}

/// `NotionAttachmentInfo`, less `targetParentFolder`, which nothing reads; the bytes stay in
/// the zip until a page saves them.
#[derive(Debug, Clone)]
pub(super) struct AttachmentInfo {
    pub path: String,
    pub name: String,
    pub at: EntryAt,
}

/// The two records of `NotionResolverInfo`, in the order a JavaScript object keeps its keys:
/// insertion order, a key set again keeping its place.
#[derive(Default)]
pub(super) struct Resolver {
    pages: Vec<(String, PageInfo)>,
    page_at: HashMap<String, usize>,
    attachments: Vec<AttachmentInfo>,
    attachment_at: HashMap<String, usize>,
    finder: Option<PathFinder>,
}

impl Resolver {
    pub fn insert_page(&mut self, id: String, page: PageInfo) {
        match self.page_at.get(&id) {
            Some(&at) => self.pages[at].1 = page,
            None => {
                self.page_at.insert(id.clone(), self.pages.len());
                self.pages.push((id, page));
            }
        }
    }

    pub fn insert_attachment(&mut self, info: AttachmentInfo) {
        match self.attachment_at.get(&info.path) {
            Some(&at) => self.attachments[at] = info,
            None => {
                self.attachment_at
                    .insert(info.path.clone(), self.attachments.len());
                self.attachments.push(info);
            }
        }
        self.finder = None;
    }

    pub fn page(&self, id: &str) -> Option<&PageInfo> {
        self.page_at.get(id).map(|&at| &self.pages[at].1)
    }

    pub fn attachment(&self, path: &str) -> Option<&AttachmentInfo> {
        self.attachment_at
            .get(path)
            .map(|&at| &self.attachments[at])
    }

    pub fn page_count(&self) -> usize {
        self.pages.len()
    }

    pub fn entry_count(&self) -> usize {
        self.pages.len() + self.attachments.len()
    }

    /// `getPathForFile`: the folder, relative to the import root and ending in `/`, a page
    /// lands in; empty at the root.
    pub fn path_for(&self, page: &PageInfo) -> String {
        if !page.parent_ids.is_empty() {
            let segments: Vec<&str> = page.path.split('/').collect();
            let parts: Vec<String> = page
                .parent_ids
                .iter()
                .filter_map(|id| match self.page(id) {
                    Some(parent) => Some(parent.title.clone()),
                    None => segments
                        .iter()
                        .find(|segment| segment.contains(id.as_str()))
                        .map(|segment| segment.replacen(&format!(" {id}"), "", 1)),
                })
                // Inline databases have no .html file, so they drop out of the tree.
                .filter(|part| !part.is_empty())
                .map(|folder| TRAILING_DOT_SPACE.replace(&folder, "").into_owned())
                .collect();
            if !parts.is_empty() {
                return parts.join("/") + "/";
            }
        }
        // No usable parent ids: the folders of the path, ids stripped.
        let parent = posix_dirname(&page.path);
        if parent == "." || parent.is_empty() {
            return String::new();
        }
        let folders: Vec<String> = parent
            .split('/')
            .filter(|segment| !segment.is_empty())
            .map(|segment| js_trim(&ID_SUFFIX.replace(segment, "")).to_owned())
            .filter(|segment| !segment.is_empty())
            .map(|folder| TRAILING_DOT_SPACE.replace(&folder, "").into_owned())
            .collect();
        if folders.is_empty() {
            String::new()
        } else {
            folders.join("/") + "/"
        }
    }

    /// `cleanDuplicates`: a page whose folder already holds its title takes the next free
    /// number, in page order. A parent renamed earlier in the loop moves the folders after it.
    pub fn clean_duplicates(&mut self) {
        let mut seen: HashSet<String> = HashSet::new();
        for at in 0..self.pages.len() {
            let folder = self.path_for(&self.pages[at].1);
            let mut title = self.pages[at].1.title.clone();
            if seen.contains(&format!("{folder}{title}")) {
                let mut index = 2;
                title = format!("{title} {index}");
                while seen.contains(&format!("{folder}{title}")) {
                    index += 1;
                    title = format!("{} {index}", NUMBER_SUFFIX.replace(&title, ""));
                }
            }
            seen.insert(format!("{folder}{title}"));
            self.pages[at].1.title = title;
        }
    }

    /// `findAttachmentRef`: the first attachment path, in object key order, that holds
    /// `decoded`. Electron ran `Object.keys(...).find` for every ref; here each distinct ref is
    /// searched once, over all the paths at once.
    pub fn find_attachment(&mut self, decoded: &str) -> Option<String> {
        if self.attachments.is_empty() {
            return None;
        }
        let attachments = &self.attachments;
        let finder = self
            .finder
            .get_or_insert_with(|| PathFinder::new(attachments));
        let at = finder.find(decoded)?;
        Some(self.attachments[at].path.clone())
    }
}

/// The attachment paths joined in object key order, for one substring search per ref.
struct PathFinder {
    haystack: Vec<u8>,
    /// Start of each path in `haystack`, and the attachment it is.
    starts: Vec<usize>,
    order: Vec<usize>,
    found: HashMap<String, Option<usize>>,
}

impl PathFinder {
    fn new(attachments: &[AttachmentInfo]) -> Self {
        let mut order: Vec<usize> = (0..attachments.len()).collect();
        // An array index key comes first, ascending, as in every JavaScript object.
        order.sort_by_key(|&at| array_index(&attachments[at].path).map_or(u64::MAX, u64::from));
        let mut haystack = Vec::new();
        let mut starts = Vec::with_capacity(order.len());
        for &at in &order {
            starts.push(haystack.len());
            haystack.extend_from_slice(attachments[at].path.as_bytes());
            haystack.push(b'/');
        }
        Self {
            haystack,
            starts,
            order,
            found: HashMap::new(),
        }
    }

    fn find(&mut self, decoded: &str) -> Option<usize> {
        if let Some(found) = self.found.get(decoded) {
            return *found;
        }
        LOOKUPS.with(|count| count.set(count.get() + 1));
        let finder = Finder::new(decoded.as_bytes());
        let mut from = 0;
        let found = loop {
            let Some(hit) = finder.find(&self.haystack[from..]) else {
                break None;
            };
            let start = from + hit;
            let key = self.starts.partition_point(|&s| s <= start) - 1;
            // The path ends one byte before the next path starts.
            let end = self.starts.get(key + 1).map_or(self.haystack.len(), |&s| s) - 1;
            if start + decoded.len() <= end {
                break Some(self.order[key]);
            }
            from = start + 1;
        };
        self.found.insert(decoded.to_owned(), found);
        found
    }
}

/// A canonical array index (`0` to `2^32 - 2`), which a JavaScript object orders first.
fn array_index(key: &str) -> Option<u32> {
    let bytes = key.as_bytes();
    if bytes.is_empty()
        || bytes.len() > 10
        || !bytes.iter().all(u8::is_ascii_digit)
        || (bytes.len() > 1 && bytes[0] == b'0')
    {
        return None;
    }
    key.parse::<u64>()
        .ok()
        .filter(|value| *value < u64::from(u32::MAX))
        .map(|value| value as u32)
}

#[cfg(test)]
mod tests {
    use super::*;

    // resolver.test.ts:1-72
    const ID_A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const ID_B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

    fn page(path: String, parent_ids: &[&str], title: &str) -> PageInfo {
        PageInfo {
            title: title.to_owned(),
            parent_ids: parent_ids.iter().map(|id| (*id).to_owned()).collect(),
            path,
            created: None,
            modified: None,
        }
    }

    #[test]
    fn builds_a_nested_folder_path_from_parent_ids() {
        let mut info = Resolver::default();
        info.insert_page(
            ID_A.into(),
            page(format!("Parent {ID_A}.html"), &[], "Parent"),
        );
        let child = page(format!("Parent {ID_A}/Child {ID_B}.html"), &[ID_A], "Child");
        info.insert_page(ID_B.into(), child);
        assert_eq!(info.path_for(info.page(ID_B).unwrap()), "Parent/");
    }

    #[test]
    fn falls_back_to_folder_structure_with_stripped_ids_when_no_parent_ids() {
        let info = Resolver::default();
        let note = page(format!("Notes {ID_A}/Note {ID_B}.html"), &[], "Note");
        assert_eq!(info.path_for(&note), "Notes/");
    }

    #[test]
    fn returns_empty_path_for_a_root_level_page() {
        let info = Resolver::default();
        assert_eq!(
            info.path_for(&page(format!("Root {ID_A}.html"), &[], "Root")),
            ""
        );
    }

    #[test]
    fn de_duplicates_colliding_titles() {
        let mut info = Resolver::default();
        info.insert_page(ID_A.into(), page(format!("One {ID_A}.html"), &[], "Same"));
        info.insert_page(ID_B.into(), page(format!("Two {ID_B}.html"), &[], "Same"));
        info.clean_duplicates();
        assert_eq!(info.page(ID_A).unwrap().title, "Same");
        assert_eq!(info.page(ID_B).unwrap().title, "Same 2");
    }
}
