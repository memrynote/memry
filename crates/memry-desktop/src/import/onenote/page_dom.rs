//! The DOM pass over a OneNote page, between the string passes and the shared HTML to Markdown
//! converter: `apps/desktop/src/main/import/onenote/page-dom.ts`, in the order
//! `onenote-importer.ts` runs it.
//!
//! OneNote encodes meaning the converter cannot see: `data-tag` to-dos and tags, Consolas runs
//! for code, style-only bold, italic, strike-through and highlight, `onenote:` links, MathML,
//! and attachments in `<object>`, `<img>` and `<iframe>`. Each step rewrites those into elements
//! the converter reads. The page is a server's answer, so every step charges its work against a
//! budget proportional to the page, as the converter does: nested links, formulas, code
//! paragraphs and inline wrappers cannot make it quadratic without failing the page.

mod attachments;
mod serialize;

use std::cell::Cell;
use std::collections::HashSet;
use std::hash::{Hash, Hasher};

pub use attachments::{FileRef, ImageRef, is_graph_resource_url, sanitize_ocr_text};
use serialize::outer_html;

use super::css::font_family;
use super::mathml::mathml_to_latex;
use crate::import::assets::encode_attachment_url;
use crate::import::html_md::{
    BASE_STEPS, HtmlHooks, HtmlMdError, STEPS_PER_INPUT_BYTE, html_to_markdown, parse_html, walk,
};
use crate::web::extract::dom::{Document, NodeId, NodeKind};
use crate::web::extract::utils::js::{is_js_whitespace, trim};

thread_local! {
    static STEPS: Cell<usize> = const { Cell::new(0) };
}

/// Steps this thread's page passes have taken.
#[doc(hidden)]
pub fn steps_taken() -> usize {
    STEPS.with(Cell::get)
}

/// A tag name whose every equality comparison counts in [`steps_taken`] (not in the page budget:
/// the count exists for the guard test, which a quadratic dedup over the tag list fails).
struct Tag(String);

impl Hash for Tag {
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.0.hash(state);
    }
}

impl PartialEq for Tag {
    fn eq(&self, other: &Self) -> bool {
        STEPS.with(|count| count.set(count.get().saturating_add(1)));
        self.0 == other.0
    }
}

impl Eq for Tag {}

/// The hooks `importPage` gives the converter: saved attachments keep their encoded URL.
pub struct OneNoteHooks;

impl HtmlHooks for OneNoteHooks {
    fn image(&mut self, src: &str, alt: &str, _assets: &mut Vec<String>) -> Option<String> {
        src.starts_with("memry-file://")
            .then(|| format!("![{alt}]({})", encode_attachment_url(src)))
    }
}

/// A parsed page and the work its passes have taken.
pub struct PageDom {
    pub doc: Document,
    pub body: NodeId,
    input_len: usize,
    steps: usize,
    budget: usize,
}

impl PageDom {
    /// `new JSDOM(html).window.document.body`.
    pub fn parse(html: &str) -> Result<Self, HtmlMdError> {
        let mut doc = parse_html(html)?;
        let body = doc.body().ok_or(HtmlMdError::TooComplex)?;
        Ok(Self {
            doc,
            body,
            input_len: html.len(),
            steps: 0,
            budget: html
                .len()
                .saturating_mul(STEPS_PER_INPUT_BYTE)
                .saturating_add(BASE_STEPS),
        })
    }

    fn charge(&mut self, steps: usize) -> Result<(), HtmlMdError> {
        self.steps = self.steps.saturating_add(steps);
        STEPS.with(|count| count.set(count.get().saturating_add(steps)));
        if self.steps > self.budget {
            return Err(HtmlMdError::TooComplex);
        }
        Ok(())
    }

    /// `querySelectorAll` for elements named `name` (any namespace), or every element for `*`.
    fn select(&mut self, name: &str) -> Result<Vec<NodeId>, HtmlMdError> {
        let mut found = Vec::new();
        let mut visited = 0;
        let doc = &self.doc;
        walk(doc, self.body, &mut |_| false, &mut |n| {
            visited += 1;
            if doc.local_name(n).is_some_and(|l| name == "*" || l == name) {
                found.push(n);
            }
            false
        });
        self.charge(visited)?;
        Ok(found)
    }

    fn select_with(&mut self, attr: &str) -> Result<Vec<NodeId>, HtmlMdError> {
        let all = self.select("*")?;
        Ok(all
            .into_iter()
            .filter(|&n| self.doc.has_attribute(n, attr))
            .collect())
    }

    /// `textContent` of an element, each node visited charged.
    fn text(&mut self, id: NodeId) -> Result<String, HtmlMdError> {
        let mut out = String::new();
        let mut visited = 0;
        let doc = &self.doc;
        walk(doc, id, &mut |_| false, &mut |n| {
            visited += 1;
            if let NodeKind::Text(t) | NodeKind::CData(t) = &doc.node(n).kind {
                out.push_str(t);
            }
            false
        });
        self.charge(visited + out.len())?;
        Ok(out)
    }

    /// `parent.insertBefore(node, before)` through a fragment, which skips the ancestor check
    /// a deep parent would pay for on every insert.
    fn insert(&mut self, parent: NodeId, nodes: &[NodeId], before: Option<NodeId>) {
        let fragment = self.doc.create_document_fragment();
        for &node in nodes {
            let _ = self.doc.append_child(fragment, node);
        }
        // `before` is a child of `parent` or `None`, so this cannot fail.
        let _ = self.doc.insert_before(parent, fragment, before);
    }

    fn attr(&self, id: NodeId, name: &str) -> Option<String> {
        self.doc.get_attribute(id, name).map(|v| v.into_owned())
    }

    /// `nodeName` as the DOM gives it: upper case for HTML elements only.
    fn node_name(&self, id: NodeId) -> String {
        match self.doc.element(id) {
            Some(e) if !e.svg => e.name.to_ascii_uppercase(),
            Some(e) => e.name.clone(),
            None => self.doc.node_name(id),
        }
    }

    fn is_code(&self, id: NodeId) -> bool {
        self.doc.is_element(id)
            && self
                .doc
                .get_attribute(id, "style")
                .is_some_and(|style| font_family(&style).contains("Consolas"))
    }

    fn is_br(&self, id: NodeId) -> bool {
        self.node_name(id) == "BR"
    }

    fn is_blank_text(&self, id: NodeId) -> bool {
        matches!(&self.doc.node(id).kind, NodeKind::Text(t) if trim(t).is_empty())
    }

    fn replace(&mut self, old: NodeId, new: NodeId) {
        // The replaced node is in the tree, so this cannot fail.
        let _ = self.doc.replace_with(old, &[new]);
    }

    fn element_with_text(&mut self, name: &str, text: &str) -> NodeId {
        let el = self.doc.create_element(name);
        if !text.is_empty() {
            let t = self.doc.create_text_node(text);
            let _ = self.doc.append_child(el, t);
        }
        el
    }

    /// `importPage`'s DOM steps before the attachments: the distinct non-to-do tags.
    pub fn transform(&mut self) -> Result<Vec<String>, HtmlMdError> {
        let tags = self.convert_tags()?;
        self.convert_internal_links()?;
        self.convert_video_embeds()?;
        self.convert_math()?;
        self.merge_code_paragraphs()?;
        self.convert_code_runs()?;
        self.convert_styled_elements()?;
        Ok(tags)
    }

    /// `convertOneNoteTags`: to-dos become task prefixes (a checkbox in a list item); the other
    /// tags are returned with `:` as `-`.
    fn convert_tags(&mut self) -> Result<Vec<String>, HtmlMdError> {
        // `new Set()`: first-seen order, linear dedup.
        let mut tags: Vec<Tag> = Vec::new();
        let mut seen: HashSet<Tag> = HashSet::new();
        for el in self.select_with("data-tag")? {
            let Some(value) = self.attr(el, "data-tag").filter(|v| !v.is_empty()) else {
                continue;
            };
            self.doc.remove_attribute(el, "data-tag");
            for part in value.split(',').map(trim).filter(|p| !p.is_empty()) {
                self.charge(1)?;
                if !part.starts_with("to-do") {
                    let tag = part.replace(':', "-");
                    if seen.insert(Tag(tag.clone())) {
                        tags.push(Tag(tag));
                    }
                    continue;
                }
                let completed = part == "to-do:completed";
                let marker = if self.node_name(el) == "LI" {
                    let box_ = self.doc.create_element("input");
                    self.doc.set_attribute(box_, "type", "checkbox");
                    if completed {
                        self.doc.set_attribute(box_, "checked", "");
                    }
                    box_
                } else {
                    let mark = if completed { "- [x] " } else { "- [ ] " };
                    self.doc.create_text_node(mark)
                };
                let first = self.doc.first_child(el);
                self.insert(el, &[marker], first);
            }
        }
        Ok(tags.into_iter().map(|tag| tag.0).collect())
    }

    /// `convertInternalLinks`: `onenote:` links point into a local OneNote install; keep their
    /// text.
    fn convert_internal_links(&mut self) -> Result<(), HtmlMdError> {
        for link in self.select("a")? {
            let href = self.attr(link, "href").unwrap_or_default();
            if href.to_lowercase().starts_with("onenote:") {
                let text = self.text(link)?;
                let node = self.doc.create_text_node(&text);
                self.replace(link, node);
            }
        }
        Ok(())
    }

    /// `convertVideoEmbeds`: video iframes become `[Embedded video](src)`, others a link.
    fn convert_video_embeds(&mut self) -> Result<(), HtmlMdError> {
        for frame in self.select("iframe")? {
            let src = self.attr(frame, "src").unwrap_or_default();
            if src.is_empty() {
                self.doc.remove(frame);
                continue;
            }
            let lower = src.to_ascii_lowercase();
            let node = if ["youtube.com", "youtu.be", "vimeo.com"]
                .iter()
                .any(|host| lower.contains(host))
            {
                self.doc
                    .create_text_node(&format!("[Embedded video]({src})"))
            } else {
                let anchor = self.element_with_text("a", &src);
                self.doc.set_attribute(anchor, "href", &src);
                anchor
            };
            self.replace(frame, node);
        }
        Ok(())
    }

    /// `convertMathToLatex`: each `<math>` becomes inline `$LaTeX$`, or its text when the
    /// formula does not convert.
    fn convert_math(&mut self) -> Result<(), HtmlMdError> {
        for math in self.select("math")? {
            let html = outer_html(&self.doc, math);
            self.charge(html.len())?;
            let text = match mathml_to_latex(&html) {
                Some(latex) => format!("${latex}$"),
                None => self.text(math)?,
            };
            let node = self.doc.create_text_node(&text);
            self.replace(math, node);
        }
        Ok(())
    }

    /// Only code spans, line breaks and blank text, and at least one child.
    fn is_code_paragraph(&mut self, id: NodeId) -> Result<bool, HtmlMdError> {
        if self.node_name(id) != "P" {
            return Ok(false);
        }
        let kids = self.doc.child_nodes(id);
        self.charge(kids.len())?;
        Ok(!kids.is_empty()
            && kids
                .iter()
                .all(|&k| self.is_code(k) || self.is_br(k) || self.is_blank_text(k)))
    }

    /// `mergeCodeParagraphs`: code lines OneNote splits into `<p>`s joined by a `<br>` become
    /// one paragraph, so one fence comes out. Electron merged from the last paragraph back;
    /// merging forward gives the same tree and moves each child once.
    fn merge_code_paragraphs(&mut self) -> Result<(), HtmlMdError> {
        let mut merged: HashSet<NodeId> = HashSet::new();
        for paragraph in self.select("p")? {
            if merged.contains(&paragraph) || !self.is_code_paragraph(paragraph)? {
                continue;
            }
            while let Some(line_break) = self.doc.next_element_sibling(paragraph) {
                if !self.is_br(line_break) {
                    break;
                }
                let Some(next) = self.doc.next_element_sibling(line_break) else {
                    break;
                };
                if !self.is_code_paragraph(next)? {
                    break;
                }
                let mut moved = vec![line_break];
                moved.extend(self.doc.child_nodes(next));
                self.charge(moved.len())?;
                self.insert(paragraph, &moved, None);
                self.doc.remove(next);
                merged.insert(next);
            }
        }
        Ok(())
    }

    /// `convertCodeRuns`: a Consolas run becomes `<code>` (one span on one line) or `<pre>`.
    /// Electron walked a snapshot and skipped detached nodes; this walk resumes after each
    /// replacement, which visits the same elements.
    fn convert_code_runs(&mut self) -> Result<(), HtmlMdError> {
        let mut current = self.doc.first_child(self.body);
        while let Some(node) = current {
            self.charge(1)?;
            let resume = if self.is_code(node) {
                Some(self.convert_code_run(node)?)
            } else {
                None
            };
            current = match resume {
                Some(done) => self.next_after(done),
                None => self.doc.first_child(node).or_else(|| self.next_after(node)),
            };
        }
        Ok(())
    }

    fn next_after(&self, mut node: NodeId) -> Option<NodeId> {
        loop {
            if let Some(next) = self.doc.next_sibling(node) {
                return Some(next);
            }
            node = self.doc.parent_node(node)?;
            if node == self.body {
                return None;
            }
        }
    }

    /// Replaces one code element and the code and `<br>` siblings after it; returns the node
    /// now in its place.
    fn convert_code_run(&mut self, element: NodeId) -> Result<NodeId, HtmlMdError> {
        let mut run = Vec::new();
        let mut sibling = self.doc.next_sibling(element);
        while let Some(s) = sibling.filter(|&s| self.is_code(s) || self.is_br(s)) {
            run.push(s);
            sibling = self.doc.next_sibling(s);
        }
        while run.last().is_some_and(|&s| self.is_br(s)) {
            run.pop();
        }
        let text = self.text(element)?;
        if run.is_empty() && !text.contains('\n') && self.node_name(element) == "SPAN" {
            let code = self.element_with_text("code", &text);
            self.replace(element, code);
            return Ok(code);
        }
        let mut block = text;
        for &part in &run {
            if self.is_br(part) {
                block.push('\n');
            } else {
                block.push_str(&self.text(part)?);
            }
            self.doc.remove(part);
        }
        let pre = self.element_with_text("pre", &block);
        self.replace(element, pre);
        if let Some(parent) = self.doc.parent_element(pre)
            && self.node_name(parent) == "P"
        {
            let kids = self.doc.child_nodes(parent);
            self.charge(kids.len())?;
            if kids.iter().all(|&k| k == pre || self.is_blank_text(k)) {
                self.replace(parent, pre);
            }
        }
        Ok(pre)
    }

    /// `convertStyledElements`: style-only bold, italic, strike-through and highlight become
    /// `b`, `i`, `s` and `mark`, nested when combined. Table cells only lose the style.
    fn convert_styled_elements(&mut self) -> Result<(), HtmlMdError> {
        const STYLES: [(&str, &str); 4] = [
            ("font-weight:bold", "b"),
            ("font-style:italic", "i"),
            ("text-decoration:line-through", "s"),
            ("background-color", "mark"),
        ];
        for el in self.select_with("style")? {
            let name = self.node_name(el);
            if name == "TD" || name == "TH" {
                self.doc.remove_attribute(el, "style");
                continue;
            }
            if name == "PRE" || name == "CODE" {
                continue;
            }
            let raw = self.attr(el, "style").unwrap_or_default();
            self.charge(raw.len())?;
            let style: String = raw.chars().filter(|c| !is_js_whitespace(*c)).collect();
            self.doc.remove_attribute(el, "style");
            let tags: Vec<&str> = STYLES
                .iter()
                .filter(|(needle, _)| {
                    style.contains(needle)
                        && (*needle != "background-color" || is_highlight(&style))
                })
                .map(|(_, tag)| *tag)
                .collect();
            let Some((first, rest)) = tags.split_first() else {
                continue;
            };
            let outer = self.doc.create_element(first);
            let mut innermost = outer;
            for tag in rest {
                let next = self.doc.create_element(tag);
                let _ = self.doc.append_child(innermost, next);
                innermost = next;
            }
            let kids = self.doc.child_nodes(el);
            self.charge(kids.len())?;
            self.insert(innermost, &kids, None);
            if name == "SPAN" || name == "FONT" {
                self.replace(el, outer);
            } else {
                self.insert(el, &[outer], None);
            }
        }
        Ok(())
    }

    /// The page as Markdown, saved attachments linked by their encoded URL.
    pub fn to_markdown(&self) -> Result<String, HtmlMdError> {
        let nodes = self.doc.child_nodes(self.body);
        html_to_markdown(&self.doc, &nodes, self.input_len, &mut OneNoteHooks).map(|md| md.markdown)
    }
}

/// True when a `background-color` is a real highlight: pasted content often carries an
/// explicit white or transparent one.
fn is_highlight(style: &str) -> bool {
    const KEY: &str = "background-color:";
    // `/background-color:([^;]+)/`: the first declaration with a value.
    let value = style
        .match_indices(KEY)
        .map(|(at, _)| style[at + KEY.len()..].split(';').next().unwrap_or(""))
        .find(|v| !v.is_empty());
    let Some(value) = value else {
        return false;
    };
    ![
        "transparent",
        "white",
        "#fff",
        "#ffffff",
        "rgb(255,255,255)",
        "rgba(255,255,255,1)",
        "inherit",
        "initial",
        "unset",
        "none",
    ]
    .contains(&value.to_lowercase().as_str())
}
