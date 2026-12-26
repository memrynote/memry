//! `createImportedNote`'s checklist step: the `- [ ] …` lines of an imported note's body that
//! become task rows before the note is written, and the rewrite of each converted line to the
//! `{task:<id>}` form the editor emits. Ports `planChecklistTasks` of
//! `apps/desktop/src/main/import/_shared/checklist-tasks.ts` and `convertChecklistsToTasks` of
//! `apps/desktop/src/main/import/_shared/imported-note.ts`.
//!
//! The rules are the editor's:
//! - a line inside a code fence, an ordered item, a line already carrying `{task:<id>}`, a line
//!   with the plain marker (`{check}`) and a line `obsidian_task_import_blocker` names stay
//!   byte-identical;
//! - plugin fields come off the title through [`build_obsidian_task_import`];
//! - a checkbox nested under a converted checkbox, or under a `{task:<id>}` line, is its
//!   subtask, at any depth with `tasks.nestedSubtasks` on, else only under a top-level one;
//! - a title over 500 UTF-16 units stays markdown, and tags are clamped to what
//!   `TaskCreateSchema` accepts ([`tags_for_create`]), so no row lands that the person's next
//!   edit cannot save.
//!
//! A CRLF file's `\r` is stripped before matching and put back by the rewrite. Each line is
//! independent: a create that fails leaves that line as markdown and the import goes on. A
//! completion that fails keeps the row and rewrites the line ticked, as Electron's
//! `success: false` path does, so the row stays in `created` and the checkbox reconciler
//! completes it on the next open.
//!
//! Departure: a parent-row read that fails (`task_exists`) files the line top-level, where
//! Electron's `getTaskById` throws out of `convertChecklistsToTasks` and leaves the rows already
//! created out of `created`, so `deleteImportedTasks` could not roll them back.

use std::collections::HashSet;
use std::sync::LazyLock;

use chrono::{DateTime, TimeZone, Utc};
use memry_core::domain::tags::fold;
use memry_core::markdown::frontmatter::js_trim;
use memry_core::markdown::shared::markdown_fences::FenceTracker;
use memry_core::markdown::shared::obsidian_tasks::obsidian_task_import_blocker;
use memry_core::markdown::shared::plain_checkbox::has_plain_checkbox_marker;
use memry_core::markdown::shared::task_block::{parse_task_block_suffix, serialize_task_block};
use regex::Regex;
use serde_json::json;

use super::obsidian_tasks::{ObsidianTaskImport, build_obsidian_task_import};
use super::task_writes::{ImportTaskWrites, ImportedChecklistTask};

/// `TaskCreateSchema`'s bounds, in UTF-16 units as zod counts them.
const TITLE_MAX_LENGTH: usize = 500;
const TAG_MAX_LENGTH: usize = 50;
const TAG_MAX_COUNT: usize = 20;

/// `^([ \t]*)([-*+]|\d+[.)]) +(.*)$`.
static LIST_ITEM: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^([ \t]*)([-*+]|[0-9]+[.)]) +(.*)$").expect("list item"));
/// `^\[([ xX])\](?: +(.*))?$`.
static CHECKBOX: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\[([ xX])\](?: +(.*))?$").expect("checkbox"));

/// A line `planChecklistTasks` turns into a task.
#[derive(Debug, Clone, PartialEq)]
pub struct PlannedChecklistTask {
    /// Index into the markdown's `\n`-split lines.
    pub line_index: usize,
    /// The line's own leading whitespace, kept so the rewrite preserves nesting.
    pub indent: String,
    /// `-`, `*` or `+`.
    pub list_marker: String,
    pub checked: bool,
    /// After the Obsidian Tasks field lift. Never empty.
    pub title: String,
    pub tags: Vec<String>,
    /// Index into the plan, when a task of this run is the parent.
    pub parent_index: Option<usize>,
    /// The id on an enclosing line's `{task:<id>}`. Unverified: it may name no row.
    pub parent_task_id: Option<String>,
    pub obsidian: Option<ObsidianTaskImport>,
}

/// `tagsForCreate`: a tag over 50 UTF-16 units is dropped (not cut), the rest are unioned
/// case-insensitively with the first casing kept, as `setTaskTags` stores them, and only the
/// first 20 survive.
pub fn tags_for_create(tags: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    tags.iter()
        .filter(|tag| tag.encode_utf16().count() <= TAG_MAX_LENGTH)
        .filter(|tag| seen.insert(fold(tag)))
        .take(TAG_MAX_COUNT)
        .cloned()
        .collect()
}

/// One tab indents as far as four spaces, as CommonMark reads it.
fn indent_width(indent: &str) -> usize {
    indent.chars().map(|c| if c == '\t' { 4 } else { 1 }).sum()
}

/// JavaScript's `.` stops at these, so a line holding one matches no pattern above.
fn js_dot_safe(line: &str) -> bool {
    !line.contains(['\r', '\u{2028}', '\u{2029}'])
}

/// An enclosing list item. Both ids are `None` when it parents nothing.
struct OpenListItem {
    width: usize,
    plan_index: Option<usize>,
    existing_task_id: Option<String>,
    top_level: bool,
}

/// `planChecklistTasks`; `nested` is the `tasks.nestedSubtasks` setting.
pub fn plan_checklist_tasks<Tz: TimeZone>(
    markdown: &str,
    now: DateTime<Utc>,
    tz: &Tz,
    nested: bool,
) -> Vec<PlannedChecklistTask> {
    let mut planned = Vec::new();
    let mut fence = FenceTracker::new();
    let mut open: Vec<OpenListItem> = Vec::new();

    for (line_index, raw) in markdown.split('\n').enumerate() {
        let line = raw.strip_suffix('\r').unwrap_or(raw);
        if fence.consume(line) {
            continue;
        }
        let item = js_dot_safe(line)
            .then(|| LIST_ITEM.captures(line))
            .flatten();
        let Some(item) = item else {
            // A blank line does not close a list; any other line closes every item it is not
            // indented under.
            if js_trim(line).is_empty() {
                continue;
            }
            let indent = line.len() - line.trim_start_matches([' ', '\t']).len();
            let width = indent_width(&line[..indent]);
            while open.last().is_some_and(|o| o.width >= width) {
                open.pop();
            }
            continue;
        };
        let indent = &item[1];
        let width = indent_width(indent);
        while open.last().is_some_and(|o| o.width >= width) {
            open.pop();
        }
        let enclosing = open.last();
        let line = PlanLine {
            line_index,
            indent,
            list_marker: &item[2],
            rest: &item[3],
        };
        let (plan_index, existing_task_id) =
            plan_line(&line, enclosing, nested, &mut planned, now, tz);
        let top_level = enclosing.is_none();
        open.push(OpenListItem {
            width,
            plan_index,
            existing_task_id,
            top_level,
        });
    }
    planned
}

struct PlanLine<'a> {
    line_index: usize,
    indent: &'a str,
    list_marker: &'a str,
    rest: &'a str,
}

/// `planChecklistLine`: appends the line's task when it converts, and answers what it parents.
fn plan_line<Tz: TimeZone>(
    line: &PlanLine<'_>,
    enclosing: Option<&OpenListItem>,
    nested: bool,
    planned: &mut Vec<PlannedChecklistTask>,
    now: DateTime<Utc>,
    tz: &Tz,
) -> (Option<usize>, Option<String>) {
    // Only bullets: the checkbox reconciler reads `-`, `*` and `+` alone.
    if !matches!(line.list_marker, "-" | "*" | "+") {
        return (None, None);
    }
    let Some(checkbox) = CHECKBOX.captures(line.rest) else {
        return (None, None);
    };
    let text = js_trim(checkbox.get(2).map_or("", |m| m.as_str()));
    if text.is_empty() {
        return (None, None);
    }
    if let Some(suffix) = parse_task_block_suffix(text) {
        return (None, Some(suffix.task_id));
    }
    if has_plain_checkbox_marker(text) || obsidian_task_import_blocker(text).is_some() {
        return (None, None);
    }

    let obsidian = build_obsidian_task_import(text, now, tz);
    let title = js_trim(obsidian.as_ref().map_or(text, |o| o.title.as_str())).to_owned();
    if title.is_empty() || title.encode_utf16().count() > TITLE_MAX_LENGTH {
        return (None, None);
    }

    // With nested subtasks off, only a top-level item parents.
    let parent = enclosing.filter(|e| nested || e.top_level);
    let parent_index = parent.and_then(|p| p.plan_index);
    planned.push(PlannedChecklistTask {
        line_index: line.line_index,
        indent: line.indent.to_owned(),
        list_marker: line.list_marker.to_owned(),
        checked: &checkbox[1] != " ",
        title,
        tags: tags_for_create(obsidian.as_ref().map_or(&[], |o| o.tags.as_slice())),
        parent_index,
        parent_task_id: parent
            .filter(|_| parent_index.is_none())
            .and_then(|p| p.existing_task_id.clone()),
        obsidian,
    });
    (Some(planned.len() - 1), None)
}

/// A task row the checklist step created.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CreatedChecklistTask {
    pub id: String,
    pub title: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConvertedChecklist {
    pub markdown: String,
    /// Parents before their children.
    pub created: Vec<CreatedChecklistTask>,
}

/// `convertChecklistsToTasks`: creates a task for each planned line in the project
/// `import_target` answers (`None` when the vault has nowhere to file one) and rewrites the
/// line to it. The target is asked only once a line needs a task, as Electron calls
/// `resolveImportTarget` after planning: a note with no checkbox reads no project.
/// `keep_line` names lines to leave as they are; a kept line's nested checkboxes become
/// top-level tasks, as under a failed create.
pub fn convert_checklists_to_tasks<Tz: TimeZone>(
    writes: &ImportTaskWrites,
    import_target: impl FnOnce() -> Option<String>,
    note_id: &str,
    markdown: &str,
    keep_line: impl Fn(usize) -> bool,
    now: DateTime<Utc>,
    tz: &Tz,
) -> ConvertedChecklist {
    let unchanged = || ConvertedChecklist {
        markdown: markdown.to_owned(),
        created: Vec::new(),
    };
    let planned = plan_checklist_tasks(markdown, now, tz, writes.nested_subtasks());
    if planned.iter().all(|item| keep_line(item.line_index)) {
        return unchanged();
    }
    let Some(project_id) = import_target() else {
        tracing::warn!(
            scope = "import",
            note_id,
            checkboxes = planned.len(),
            "no project to import checklist tasks into; leaving checkboxes as markdown"
        );
        return unchanged();
    };

    let mut lines: Vec<String> = markdown.split('\n').map(str::to_owned).collect();
    let mut created_ids: Vec<Option<String>> = Vec::with_capacity(planned.len());
    let mut created = Vec::new();
    for item in planned {
        if keep_line(item.line_index) {
            created_ids.push(None);
            continue;
        }
        // An id out of the note's own text may name a row of another vault or a deleted one:
        // unresolvable means top-level, never a dangling parent.
        let parent_id = match item.parent_index {
            Some(index) => created_ids[index].clone(),
            None => item
                .parent_task_id
                .clone()
                .filter(|id| writes.task_exists(id)),
        };
        let completed_at = item.obsidian.as_ref().and_then(|o| o.completed_at.clone());
        let task = ImportedChecklistTask {
            project_id: project_id.to_owned(),
            parent_id,
            title: item.title.clone(),
            tags: item.tags.clone(),
            note_id: note_id.to_owned(),
            obsidian: item.obsidian.clone(),
        };
        let id = match writes.create_checklist_task(task) {
            Ok(id) => id,
            Err(error) => {
                tracing::warn!(scope = "import", note_id, %error, "checklist task create failed; leaving the line as markdown");
                created_ids.push(None);
                continue;
            }
        };
        // Markdown wins: a ticked line, or one with a done date, lands done.
        let checked = item.checked || completed_at.is_some();
        // Electron ignores a `success: false` completion: the row and its ticked line stay.
        if checked && let Err(error) = writes.complete_task(&id, completed_at.as_deref()) {
            tracing::warn!(scope = "import", note_id, %error, "completing an imported checklist task failed");
        }
        let original = &lines[item.line_index];
        let eol = if original.ends_with('\r') { "\r" } else { "" };
        let canonical =
            serialize_task_block(&json!({ "taskId": id, "title": item.title, "checked": checked }));
        lines[item.line_index] = format!(
            "{}{}{}{eol}",
            item.indent,
            item.list_marker,
            &canonical[1..]
        );
        created.push(CreatedChecklistTask {
            id: id.clone(),
            title: item.title,
        });
        created_ids.push(Some(id));
    }
    ConvertedChecklist {
        markdown: lines.join("\n"),
        created,
    }
}
