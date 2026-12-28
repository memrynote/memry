//! Streaming mapping helpers over typed [`RoamPage`] values.
//!
//! Mirrors [`super::map`] exactly while keeping at most one page and the map of referenced
//! block quotes in RAM.

use std::collections::HashMap;

use tokio_util::sync::CancellationToken;

use super::map::{
    ENTRY_COST, INDENT, MapError, NotePlan, REF, ROOT, UID_DATE, count_quoted_bytes,
    parse_daily_note_title, scrub_markup, split_title_path, to_iso,
};
use super::stream::{BlockItem, BlockString, ChildrenValue, PageUid, RoamBlock, RoamPage};
use crate::web::extract::utils::date::iso_string;
use crate::web::extract::utils::js::{self, is_js_whitespace};

/// Counts the bytes the notes would hold against the run's budget.
pub(super) struct Budget(pub(super) usize);

impl Budget {
    pub(super) fn spend(&mut self, bytes: usize) -> Result<(), MapError> {
        self.0 = self.0.checked_sub(bytes).ok_or(MapError::TooLarge)?;
        Ok(())
    }
}

fn push_children<'a>(
    children: &'a ChildrenValue,
    depth: usize,
    stack: &mut Vec<(Option<&'a RoamBlock>, usize)>,
    budget: Option<&mut Budget>,
    charge_multiplier: usize,
) -> Result<(), MapError> {
    match children {
        ChildrenValue::Empty => Ok(()),
        ChildrenValue::StringLen(n) => {
            if let Some(budget) = budget {
                budget.spend(
                    n.saturating_mul(ENTRY_COST)
                        .saturating_mul(charge_multiplier),
                )?;
            }
            for _ in 0..*n {
                stack.push((None, depth));
            }
            Ok(())
        }
        ChildrenValue::Blocks(items) => {
            if let Some(budget) = budget {
                budget.spend(
                    items
                        .len()
                        .saturating_mul(ENTRY_COST)
                        .saturating_mul(charge_multiplier),
                )?;
            }
            for item in items.iter().rev() {
                match item {
                    BlockItem::Null => {
                        return Err(MapError::Shape("Cannot read properties of null"));
                    }
                    BlockItem::Empty => stack.push((None, depth)),
                    BlockItem::Block(block) => stack.push((Some(block.as_ref()), depth)),
                }
            }
            Ok(())
        }
        ChildrenValue::NotIterable => Err(MapError::Shape("children is not iterable")),
    }
}

fn block_text(block: Option<&RoamBlock>) -> Result<&str, MapError> {
    match block {
        None => Ok(""),
        Some(block) => match &block.string {
            BlockString::Text(s) => Ok(s.as_str()),
            BlockString::NotString => Err(MapError::Shape("A block's text is not a string")),
        },
    }
}

fn heading_prefix(level: u8) -> &'static str {
    match level {
        1 => "# ",
        2 => "## ",
        3 => "### ",
        4 => "#### ",
        5 => "##### ",
        6 => "###### ",
        _ => "",
    }
}

fn detect_daily_note(title: &str, uid: &PageUid) -> Result<Option<String>, MapError> {
    if let Some(iso) = parse_daily_note_title(title) {
        return Ok(Some(iso));
    }
    match uid {
        PageUid::String(uid) => Ok(UID_DATE.captures(uid).and_then(|caps| {
            to_iso(
                caps[3].parse().ok()?,
                caps[1].parse().ok()?,
                caps[2].parse().ok()?,
            )
        })),
        PageUid::TruthyNonString => Err(MapError::Shape("A page uid is not a string")),
        PageUid::None => Ok(None),
    }
}

/// Pass 1 over a single streamed page: validates page/block shapes, counts every `((uid))`
/// reference in `ref_counts`, and accumulates the base outline byte cost.
pub(super) fn scan_page(
    page: &RoamPage,
    ref_counts: &mut HashMap<String, usize>,
    budget: &mut Budget,
    cancel: &CancellationToken,
) -> Result<(), MapError> {
    let _ = detect_daily_note(&page.title, &page.uid)?;
    let mut stack = Vec::new();
    // Matches `map_pages`: `index_blocks` + `convert_blocks` each charge `ENTRY_COST`.
    push_children(&page.children, 0, &mut stack, Some(budget), 2)?;
    while let Some((block, depth)) = stack.pop() {
        if cancel.is_cancelled() {
            return Err(MapError::Cancelled);
        }
        let scrubbed = scrub_markup(block_text(block)?);
        let prefix = block.map_or("", |b| heading_prefix(b.heading));
        let line = format!("{}- {prefix}{scrubbed}", INDENT.repeat(depth));
        let trimmed = line.trim_end_matches(is_js_whitespace);
        budget.spend(trimmed.len() + 1)?;
        for caps in REF.captures_iter(trimmed) {
            let uid = caps.get(1).or_else(|| caps.get(2)).expect("one uid group");
            *ref_counts.entry(uid.as_str().to_owned()).or_insert(0) += 1;
        }
        if let Some(block) = block {
            push_children(&block.children, depth + 1, &mut stack, Some(budget), 2)?;
        }
    }
    Ok(())
}

/// Pass 2 over a single streamed page: retains ONLY blocks whose `uid` appears in `ref_counts`
/// (last definition wins, matching `index_blocks`).
pub(super) fn collect_referenced_blocks(
    page: &RoamPage,
    ref_counts: &HashMap<String, usize>,
    index: &mut HashMap<String, (String, String)>,
) {
    let mut stack = Vec::new();
    if push_children(&page.children, 0, &mut stack, None, 0).is_err() {
        return;
    }
    while let Some((block, depth)) = stack.pop() {
        if let Some(block) = block {
            if let Some(uid) = block.uid.as_deref()
                && !uid.is_empty()
                && ref_counts.contains_key(uid)
            {
                let text = match &block.string {
                    BlockString::Text(s) => s.clone(),
                    BlockString::NotString => String::new(),
                };
                index.insert(uid.to_owned(), (page.title.clone(), text));
            }
            let _ = push_children(&block.children, depth + 1, &mut stack, None, 0);
        }
    }
}

/// Scrubs each referenced block once into `quoted` and charges every reference expansion against
/// `budget` before any note is written.
pub(super) fn finalize_quoted(
    ref_counts: &HashMap<String, usize>,
    index: HashMap<String, (String, String)>,
    budget: &mut Budget,
) -> Result<HashMap<String, String>, MapError> {
    let mut quoted = HashMap::with_capacity(index.len());
    for (uid, &count) in ref_counts {
        let rendered_len = match index.get(uid) {
            None => uid.len(),
            Some((page, text)) => {
                let rendered = quoted.entry(uid.clone()).or_insert_with(|| {
                    count_quoted_bytes(text.len());
                    let clean = scrub_markup(text);
                    let clean = js::split_whitespace_runs(&clean).join(" ");
                    let clean = js::trim(&clean);
                    if clean.is_empty() {
                        format!("[[{page}]]")
                    } else {
                        format!("[[{page}]]: \"{clean}\"")
                    }
                });
                rendered.len()
            }
        };
        budget.spend(rendered_len.saturating_mul(count))?;
    }
    Ok(quoted)
}

/// Pass 3 over a single streamed page: converts blocks and resolves `((uid))` references into
/// one [`NotePlan`] ready to write and immediately drop.
pub(super) fn build_note_plan(
    page: &RoamPage,
    quoted: &HashMap<String, String>,
    cancel: &CancellationToken,
) -> Result<NotePlan, MapError> {
    let daily = detect_daily_note(&page.title, &page.uid)?;
    let mut stack = Vec::new();
    push_children(&page.children, 0, &mut stack, None, 0)?;
    let mut lines: Vec<String> = Vec::new();
    while let Some((block, depth)) = stack.pop() {
        if cancel.is_cancelled() {
            return Err(MapError::Cancelled);
        }
        let prefix = block.map_or("", |b| heading_prefix(b.heading));
        let scrubbed = scrub_markup(block_text(block)?);
        let line = format!("{}- {prefix}{scrubbed}", INDENT.repeat(depth));
        lines.push(line.trim_end_matches(is_js_whitespace).to_owned());
        if let Some(block) = block {
            push_children(&block.children, depth + 1, &mut stack, None, 0)?;
        }
    }
    let converted = lines.join("\n");
    let body = resolve_refs_from_quoted(&converted, quoted);
    let (folder, title) = match &daily {
        Some(iso) => (ROOT.to_owned(), iso.clone()),
        None => split_title_path(&page.title),
    };
    Ok(NotePlan {
        title,
        body,
        folder,
        created: page.create_time.and_then(|ms| iso_string(Some(ms)).ok()),
        modified: page.edit_time.and_then(|ms| iso_string(Some(ms)).ok()),
        is_daily_note: daily.is_some(),
    })
}

fn resolve_refs_from_quoted(markdown: &str, quoted: &HashMap<String, String>) -> String {
    let mut out = String::with_capacity(markdown.len());
    let mut copied = 0;
    for caps in REF.captures_iter(markdown) {
        let whole = caps.get(0).expect("group 0");
        let uid = caps.get(1).or_else(|| caps.get(2)).expect("one uid group");
        out.push_str(&markdown[copied..whole.start()]);
        copied = whole.end();
        let rendered = quoted
            .get(uid.as_str())
            .map_or(uid.as_str(), String::as_str);
        out.push_str(rendered);
    }
    out.push_str(&markdown[copied..]);
    out
}
