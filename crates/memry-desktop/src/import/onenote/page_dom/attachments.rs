//! The attachment half of `page-dom.ts`: the files and Graph images a page references, and the
//! paragraph a saved file's marker goes into. The downloads are the importer's.

use std::collections::HashMap;
use std::sync::LazyLock;

use regex::Regex;
use url::Url;

use super::PageDom;
use crate::import::html_md::HtmlMdError;
use crate::web::extract::dom::NodeId;
use crate::web::extract::utils::js::{is_js_whitespace, trim};

/// `sanitizeOcrText`: OneNote's OCR alt text, letters, digits, white space and `.,!?-` only,
/// collapsed, cut to 50 UTF-16 units plus `…`.
pub fn sanitize_ocr_text(text: &str) -> String {
    static DROP: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"[^\p{L}\p{N}.,!?\-\t\n\x0B\x0C\r \u{a0}\u{1680}\u{2000}-\u{200a}\u{2028}\u{2029}\u{202f}\u{205f}\u{3000}\u{feff}]")
            .expect("valid pattern")
    });
    let kept = DROP.replace_all(text, "");
    let mut collapsed = String::with_capacity(kept.len());
    for c in kept.chars() {
        if !is_js_whitespace(c) {
            collapsed.push(c);
        } else if !collapsed.ends_with(' ') {
            collapsed.push(' ');
        }
    }
    let cleaned = trim(&collapsed);
    if cleaned.encode_utf16().count() <= 50 {
        return cleaned.to_owned();
    }
    let mut out = String::new();
    let mut units = 0;
    for c in cleaned.chars() {
        let len = c.len_utf16();
        if units + len > 50 {
            // `substring` keeps half a pair, which the note file stores as U+FFFD.
            if units < 50 {
                out.push('\u{fffd}');
            }
            break;
        }
        out.push(c);
        units += len;
    }
    out.push('…');
    out
}

/// Graph serves images and attachments from its own host; any other URL must never receive the
/// Microsoft token.
pub fn is_graph_resource_url(url: &str) -> bool {
    Url::parse(url).is_ok_and(|u| {
        u.scheme() == "https" && u.host_str().is_some_and(|h| h == "graph.microsoft.com")
    })
}

/// An `<img>` on Graph to download and rewrite.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImageRef {
    pub el: NodeId,
    /// The full-resolution URL when it is on Graph, else `src`.
    pub url: String,
    pub mime: Option<String>,
    /// Sanitized OCR text; empty for a `data:` alt.
    pub alt: String,
}

/// An `<object data-attachment>` file on Graph to download.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileRef {
    pub el: NodeId,
    pub original_name: String,
    pub url: String,
}

/// Elements the converter renders inline, so a block inside one would not start a line.
const INLINE_CONTAINERS: [&str; 16] = [
    "P", "SPAN", "A", "B", "I", "EM", "STRONG", "MARK", "U", "S", "FONT", "SMALL", "SUB", "SUP",
    "CITE", "LABEL",
];

impl PageDom {
    /// `collectFileAttachments`: each `<object>`'s children move out after it; objects without
    /// a name or a Graph URL are removed.
    pub fn collect_file_attachments(&mut self) -> Result<Vec<FileRef>, HtmlMdError> {
        let mut refs = Vec::new();
        for object in self.select("object")? {
            let kids = self.doc.child_nodes(object);
            self.charge(kids.len())?;
            if let Some(parent) = self.doc.parent_node(object) {
                let next = self.doc.next_sibling(object);
                self.insert(parent, &kids, next);
            }
            let name = self.attr(object, "data-attachment").unwrap_or_default();
            let url = self.attr(object, "data").unwrap_or_default();
            if name.is_empty() || !is_graph_resource_url(&url) {
                self.doc.remove(object);
                continue;
            }
            refs.push(FileRef {
                el: object,
                original_name: name,
                url,
            });
        }
        Ok(refs)
    }

    /// `collectRemoteImages`: images on Graph, the full-resolution URL first.
    pub fn collect_remote_images(&mut self) -> Result<Vec<ImageRef>, HtmlMdError> {
        let mut refs = Vec::new();
        for image in self.select("img")? {
            let src = match self.attr(image, "data-fullres-src") {
                Some(full) if is_graph_resource_url(&full) => full,
                _ => self.attr(image, "src").unwrap_or_default(),
            };
            if !is_graph_resource_url(&src) {
                continue;
            }
            let raw_alt = self.attr(image, "alt").unwrap_or_default();
            let alt = if raw_alt
                .get(..5)
                .is_some_and(|h| h.eq_ignore_ascii_case("data:"))
            {
                String::new()
            } else {
                sanitize_ocr_text(&raw_alt)
            };
            refs.push(ImageRef {
                el: image,
                url: src,
                mime: self
                    .attr(image, "data-fullres-src-type")
                    .or_else(|| self.attr(image, "data-src-type")),
                alt,
            });
        }
        Ok(refs)
    }

    /// `body.querySelector('img[src="<placeholder>"]')` for each placeholder, from one walk: the
    /// first `<img>` whose `src` is it, or `None`.
    pub fn placeholder_images(
        &mut self,
        placeholders: &[String],
    ) -> Result<Vec<Option<NodeId>>, HtmlMdError> {
        let mut by_src: HashMap<String, NodeId> = HashMap::new();
        for img in self.select("img")? {
            if let Some(src) = self.attr(img, "src") {
                by_src.entry(src).or_insert(img);
            }
        }
        Ok(placeholders
            .iter()
            .map(|p| by_src.get(p).copied())
            .collect())
    }

    /// `replaceWithParagraphText`: `text` in its own paragraph after the outermost inline
    /// ancestor (a file-block marker renders only alone on its line), and `el` removed.
    pub fn replace_with_paragraph_text(
        &mut self,
        el: NodeId,
        text: &str,
    ) -> Result<(), HtmlMdError> {
        let paragraph = self.element_with_text("p", text);
        let mut anchor = el;
        while let Some(parent) = self.doc.parent_element(anchor)
            && INLINE_CONTAINERS.contains(&self.node_name(parent).as_str())
        {
            self.charge(1)?;
            anchor = parent;
        }
        if let Some(parent) = self.doc.parent_node(anchor) {
            let next = self.doc.next_sibling(anchor);
            self.insert(parent, &[paragraph], next);
        }
        self.doc.remove(el);
        Ok(())
    }
}
