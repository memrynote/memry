//! `readReadwiseOptions` (`apps/desktop/src/main/readwise/settings.ts`): the synced `readwise`
//! group read over its defaults. A value only a newer build knows reads as the default.

use serde_json::Value;

use super::plan_note::default_category_switch;
use super::types::{CategorySwitches, FolderLayout, ReadwiseCategory};

/// `READWISE_OPTIONS_DEFAULTS.rootFolder`.
pub const DEFAULT_ROOT: &str = "Readwise";

const CATEGORIES: [ReadwiseCategory; 5] = [
    ReadwiseCategory::Books,
    ReadwiseCategory::Articles,
    ReadwiseCategory::Tweets,
    ReadwiseCategory::Podcasts,
    ReadwiseCategory::Supplementals,
];

/// The options a run reads. The cadence is the scheduler's (33e).
#[derive(Debug, Clone, PartialEq)]
pub struct ReadwiseOptions {
    pub root_folder: String,
    pub folder_layout: FolderLayout,
    /// Only the switches the user set; the planner fills in the defaults.
    pub categories: CategorySwitches,
    pub reader_documents: bool,
    /// `readerFullText`: a new Reader note gets the article below its section.
    pub reader_full_text: bool,
    pub journal_highlights: bool,
}

/// `followFolderRenameInReadwise`: the root once the folder `from` moved to `to`, when `root` is
/// `from` or below it. `Readwise2` is not below `Readwise`.
pub fn followed_root(root: &str, from: &str, to: &str) -> Option<String> {
    let rest = root.strip_prefix(from)?;
    (rest.is_empty() || rest.starts_with('/')).then(|| format!("{to}{rest}"))
}

impl ReadwiseOptions {
    /// `group` is the stored `readwise` object; any other value reads as `{}`.
    pub fn from_group(group: &Value) -> Self {
        let field = |name: &str| group.get(name);
        let flag = |name: &str| field(name).and_then(Value::as_bool).unwrap_or(false);
        let categories = field("categories");
        let category = |name: &str| {
            categories
                .and_then(|c| c.get(name))
                .and_then(Value::as_bool)
        };
        Self {
            root_folder: field("rootFolder")
                .and_then(Value::as_str)
                .filter(|root| !root.trim().is_empty())
                .unwrap_or(DEFAULT_ROOT)
                .to_owned(),
            folder_layout: match field("folderLayout").and_then(Value::as_str) {
                Some("flat") => FolderLayout::Flat,
                _ => FolderLayout::ByCategory,
            },
            categories: CategorySwitches {
                books: category("books"),
                articles: category("articles"),
                tweets: category("tweets"),
                podcasts: category("podcasts"),
                supplementals: category("supplementals"),
            },
            reader_documents: flag("readerDocuments"),
            reader_full_text: flag("readerFullText"),
            journal_highlights: flag("journalHighlights"),
        }
    }

    /// `flagCategoriesSwitchedOn` (`settings.ts:97-110`): a category or the Reader switch went
    /// from off to on since `before`, so the next run reads the whole export once. The export
    /// has no category filter, and the Reader pass learns which documents have a note from the
    /// v2 books (D7, D11).
    pub fn switched_on_since(&self, before: &Self) -> bool {
        let on = |options: &Self, category| {
            (options.categories.get(category)).unwrap_or(default_category_switch(category))
        };
        (self.reader_documents && !before.reader_documents)
            || (CATEGORIES.iter()).any(|&category| on(self, category) && !on(before, category))
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::ReadwiseOptions;

    fn options(group: serde_json::Value) -> ReadwiseOptions {
        ReadwiseOptions::from_group(&group)
    }

    #[test]
    fn only_a_category_or_the_reader_switch_going_on_asks_for_a_full_read() {
        let off = options(json!({"categories": {"tweets": false}}));
        let on = options(json!({"categories": {"tweets": true}}));
        let defaults = options(json!({}));
        assert!(on.switched_on_since(&off), "off to on");
        assert!(defaults.switched_on_since(&off), "off to the default, on");
        assert!(!off.switched_on_since(&on), "on to off");
        assert!(!off.switched_on_since(&off), "off to off");
        assert!(!on.switched_on_since(&defaults), "on to on");
        let supplementals = options(json!({"categories": {"supplementals": true}}));
        assert!(
            supplementals.switched_on_since(&defaults),
            "default off, then on"
        );
        let reader = options(json!({"readerDocuments": true}));
        assert!(reader.switched_on_since(&defaults), "Reader documents");
        assert!(!defaults.switched_on_since(&reader));
        let other = options(json!({"cadence": "daily", "readerFullText": true, "rootFolder": "R"}));
        assert!(
            !other.switched_on_since(&defaults),
            "no other option counts"
        );
    }
}
