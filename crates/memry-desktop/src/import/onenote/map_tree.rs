//! The import plan of a OneNote account: `packages/importers/src/onenote/{map-tree,types}.ts`.
//!
//! Each page lands in `OneNote/<notebook>/<section group…>/<section>`, and subpages (Graph
//! `level` 1-2) nest under their parent page: a parent with subpages moves into a folder named
//! after itself, so `…/Section/Parent/Parent.md` sits beside `…/Section/Parent/Child.md`.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::web::extract::utils::js::{is_js_whitespace, trim};

const ROOT: &str = "OneNote";

/// A Graph `/me/onenote/notebooks` item.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OneNoteNotebook {
    pub id: String,
    pub display_name: String,
}

/// A Graph section, with its notebook and the section-group names between them.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OneNoteSection {
    pub id: String,
    pub display_name: String,
    pub notebook_id: String,
    #[serde(default)]
    pub group_path: Vec<String>,
}

/// A Graph page, in OneNote's own order (`$orderby=order`, `pagelevel=true`).
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OneNotePage {
    pub id: String,
    pub title: String,
    pub section_id: String,
    #[serde(default)]
    pub created_date_time: Option<String>,
    #[serde(default)]
    pub last_modified_date_time: Option<String>,
    /// 0 for a top-level page, 1-2 for a subpage.
    #[serde(default)]
    pub level: Option<f64>,
}

/// One page of the plan, with the vault folder it goes to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PagePlan {
    pub page_id: String,
    pub title: String,
    pub folder: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub created: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modified: Option<String>,
}

/// One folder segment: path separators and reserved filename characters dropped, white space
/// collapsed, and leading dots stripped so `..` cannot leave the import root. Empty is
/// `Untitled`.
fn folder_segment(name: &str) -> String {
    let mut collapsed = String::with_capacity(name.len());
    let mut in_space = false;
    for c in name.chars() {
        if matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
            continue;
        }
        if is_js_whitespace(c) {
            if !in_space {
                collapsed.push(' ');
            }
            in_space = true;
        } else {
            collapsed.push(c);
            in_space = false;
        }
    }
    let mut cleaned = trim(&collapsed);
    while let Some(rest) = cleaned.strip_prefix('.') {
        cleaned = trim(rest);
    }
    if cleaned.is_empty() {
        "Untitled".into()
    } else {
        cleaned.to_owned()
    }
}

fn page_title(page: &OneNotePage) -> String {
    match trim(&page.title) {
        "" => "Untitled".into(),
        title => title.to_owned(),
    }
}

/// A non-empty Graph timestamp.
fn stamp(value: &Option<String>) -> Option<String> {
    value.clone().filter(|v| !v.is_empty())
}

/// Folders of one section's pages: a subpage's parent is the nearest earlier page of a lower
/// level.
fn plan_section(pages: &[&OneNotePage], section_folder: &str, plans: &mut Vec<PagePlan>) {
    let level = |page: &OneNotePage| page.level.unwrap_or(0.0);
    let mut parents: Vec<(f64, String)> = Vec::new();
    for (i, page) in pages.iter().enumerate() {
        let here = level(page);
        while parents.last().is_some_and(|(l, _)| *l >= here) {
            parents.pop();
        }
        let has_subpages = pages.get(i + 1).is_some_and(|next| level(next) > here);
        let mut segments: Vec<String> = parents.iter().map(|(_, s)| s.clone()).collect();
        if has_subpages {
            let segment = folder_segment(&page_title(page));
            segments.push(segment.clone());
            parents.push((here, segment));
        }
        let mut folder = section_folder.to_owned();
        for segment in &segments {
            folder.push('/');
            folder.push_str(segment);
        }
        plans.push(PagePlan {
            page_id: page.id.clone(),
            title: page_title(page),
            folder,
            created: stamp(&page.created_date_time),
            modified: stamp(&page.last_modified_date_time),
        });
    }
}

/// `mapTree`: the plan for every page whose section and notebook were fetched, section by
/// section in the order given.
pub fn map_tree(
    notebooks: &[OneNoteNotebook],
    sections: &[OneNoteSection],
    pages: &[OneNotePage],
) -> Vec<PagePlan> {
    let notebook_by_id: HashMap<&str, &OneNoteNotebook> =
        notebooks.iter().map(|n| (n.id.as_str(), n)).collect();
    let mut pages_by_section: HashMap<&str, Vec<&OneNotePage>> = HashMap::new();
    for page in pages {
        pages_by_section
            .entry(page.section_id.as_str())
            .or_default()
            .push(page);
    }
    let mut plans = Vec::new();
    for section in sections {
        let Some(notebook) = notebook_by_id.get(section.notebook_id.as_str()) else {
            continue;
        };
        let Some(section_pages) = pages_by_section.get(section.id.as_str()) else {
            continue;
        };
        let mut folder = format!("{ROOT}/{}", folder_segment(&notebook.display_name));
        for group in &section.group_path {
            folder.push('/');
            folder.push_str(&folder_segment(group));
        }
        folder.push('/');
        folder.push_str(&folder_segment(&section.display_name));
        plan_section(section_pages, &folder, &mut plans);
    }
    plans
}
