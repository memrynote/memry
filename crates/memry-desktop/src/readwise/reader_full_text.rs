//! `reader-full-text.ts`: a Reader document's `html_content` as markdown, through the converter
//! the importers share (`import::html_md`, D11). Images are kept: the writer downloads
//! [`ReaderFullText::image_urls`] into the vault once the note exists and calls
//! [`ReaderFullText::render`] with the refs (D14). An image with a caption is written the way
//! the editor writes one, `<figure><img><figcaption>`, which it reads back byte for byte; one
//! without is `![alt](ref)`. An image that was not saved is left out with its caption, so no
//! remote URL reaches the note.
//!
//! The HTML is untrusted: it parses and converts within `html_md`'s caps, and an article past
//! them fails the document (`HtmlMdError`), as a page that overflowed Electron's stack did.

use std::cell::Cell;
use std::collections::{HashMap, HashSet};

use url::Url;

use super::highlights::image_target;
use super::text::collapse_whitespace;
use super::types::SavedImages;
use crate::import::html_md::{self, HtmlHooks, HtmlMdError, tag};
use crate::web::extract::dom::{Document, NodeId};
use crate::web::extract::utils::js::{is_js_whitespace, parse_float, trim as js_trim};

const DROPPED_TAGS: [&str; 3] = ["script", "style", "noscript"];

/// Attributes lazy-loading pages put the real image URL in, while `src` holds a placeholder.
const LAZY_SRC_ATTRIBUTES: [&str; 3] = ["data-src", "data-lazy-src", "data-original"];

/// More images than any article needs. Beyond this the rest are left out, so one page cannot
/// start a flood of downloads.
pub const MAX_ARTICLE_IMAGES: usize = 50;

thread_local! {
    static SOURCE_VISITS: Cell<usize> = const { Cell::new(0) };
}

/// Nodes this thread's `<picture>` source scans have visited.
#[doc(hidden)]
pub fn source_visits() -> usize {
    SOURCE_VISITS.with(Cell::get)
}

/// `ReaderFullText`: the parsed article, its image sources settled.
pub struct ReaderFullText {
    doc: Document,
    nodes: Vec<NodeId>,
    input_len: usize,
    /// Remote images the article shows, in document order, at most [`MAX_ARTICLE_IMAGES`].
    pub image_urls: Vec<String>,
}

impl ReaderFullText {
    /// `prepareReaderFullText`. `base_url` (the document's own URL) resolves relative image URLs.
    pub fn prepare(html: &str, base_url: Option<&str>) -> Result<Self, HtmlMdError> {
        let mut doc = html_md::parse_html(&format!("<html><body>{html}</body></html>"))?;
        let body = doc.body().unwrap_or_else(|| doc.root());
        // A picture's `<source>` answer is the same for each of its images: read once.
        let mut pictures: HashMap<NodeId, Option<String>> = HashMap::new();
        for (img, picture) in images_in(&doc, body) {
            let src = own_source(&doc, img, base_url).or_else(|| {
                let picture = picture?;
                let source = pictures.entry(picture);
                source
                    .or_insert_with(|| picture_source(&doc, picture, base_url))
                    .clone()
            });
            doc.set_attribute(img, "src", &src.unwrap_or_default());
        }
        let mut article = Self {
            nodes: doc.child_nodes(body),
            doc,
            input_len: html.len(),
            image_urls: Vec::new(),
        };
        let mut found = Found::default();
        article.convert(None, &mut found)?;
        found.urls.truncate(MAX_ARTICLE_IMAGES);
        article.image_urls = found.urls;
        Ok(article)
    }

    /// `render(images)`: the article as markdown, `images` mapping a remote URL to the vault ref
    /// it was saved under.
    pub fn render(&self, images: &SavedImages) -> Result<String, HtmlMdError> {
        self.convert(Some(images), &mut Found::default())
    }

    fn convert(
        &self,
        images: Option<&SavedImages>,
        found: &mut Found,
    ) -> Result<String, HtmlMdError> {
        let mut hooks = Hooks { images, found };
        let md = html_md::html_to_markdown(&self.doc, &self.nodes, self.input_len, &mut hooks)?;
        Ok(md.markdown)
    }
}

/// The image sources met, deduped in first-seen order.
#[derive(Default)]
struct Found {
    urls: Vec<String>,
    seen: HashSet<String>,
}

struct Hooks<'a> {
    images: Option<&'a SavedImages>,
    found: &'a mut Found,
}

impl Hooks<'_> {
    /// The saved ref of `src`, after noting `src` as found.
    fn saved(&mut self, src: &str) -> Option<&str> {
        if self.found.seen.insert(src.to_owned()) {
            self.found.urls.push(src.to_owned());
        }
        self.images?.get(src).map(String::as_str)
    }
}

impl HtmlHooks for Hooks<'_> {
    fn image(&mut self, src: &str, alt: &str, _assets: &mut Vec<String>) -> Option<String> {
        if src.is_empty() {
            return Some(String::new());
        }
        let alt = alt_text(alt);
        let saved = self.saved(src);
        Some(saved.map_or_else(String::new, |r| format!("![{alt}]({})", image_target(r))))
    }

    fn captioned_image(&mut self, src: &str, _alt: &str, caption: &str) -> Option<String> {
        if src.is_empty() {
            return Some(String::new());
        }
        let Some(saved) = self.saved(src) else {
            return Some(String::new());
        };
        let src = escape_html(saved).replace('"', "&quot;");
        Some(format!(
            "<figure><img src=\"{src}\"><figcaption>{}</figcaption></figure>",
            escape_html(caption)
        ))
    }

    fn skip_block(&mut self, doc: &Document, el: NodeId) -> bool {
        tag(doc, el).is_some_and(|name| DROPPED_TAGS.contains(&name.as_str()))
    }
}

/// `altText`: alt text on one line, without the characters that end or reshape a markdown image.
fn alt_text(alt: &str) -> String {
    let plain = alt.replace(['[', ']', '\\', '|'], " ");
    collapse_whitespace(&plain)
}

fn escape_html(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

/// `body.querySelectorAll('img')`, each with its `closest('picture')`, in one walk.
fn images_in(doc: &Document, body: NodeId) -> Vec<(NodeId, Option<NodeId>)> {
    let mut nearest: HashMap<NodeId, Option<NodeId>> = HashMap::new();
    let mut images = Vec::new();
    html_md::walk(doc, body, &mut |_| false, &mut |node| {
        let parent = doc.parent_node(node);
        let picture = match parent {
            Some(p) if tag(doc, p).as_deref() == Some("picture") => Some(p),
            Some(p) => nearest.get(&p).copied().flatten(),
            None => None,
        };
        match tag(doc, node).as_deref() {
            Some("img") => images.push((node, picture)),
            Some(_) => {
                nearest.insert(node, picture);
            }
            None => {}
        }
        false
    });
    images
}

/// `normalizeImageSource`: the image a reader would see. `src` itself, else a lazy attribute,
/// else the largest `srcset` candidate, else the `<picture>`'s `<source>` ([`picture_source`]).
/// Anything that is not an http(s) URL off this machine's network (a data: placeholder, a blob)
/// gives `None`, and the converter drops the image.
fn own_source(doc: &Document, img: NodeId, base: Option<&str>) -> Option<String> {
    let attr = |name: &str| doc.get_attribute(img, name).map(|v| v.into_owned());
    let mut own = std::iter::once(attr("src"))
        .chain(LAZY_SRC_ATTRIBUTES.iter().map(|name| attr(*name)))
        .chain(std::iter::once_with(|| {
            let srcset = attr("srcset").or_else(|| attr("data-srcset"));
            largest_srcset_url(&srcset.unwrap_or_default())
        }));
    own.find_map(|candidate| absolute_http_url(candidate.as_deref(), base))
}

/// The first `<source>` of `picture` whose largest `srcset` candidate is usable.
fn picture_source(doc: &Document, picture: NodeId, base: Option<&str>) -> Option<String> {
    let sources = html_md::select(doc, picture, |n| {
        SOURCE_VISITS.with(|visits| visits.set(visits.get() + 1));
        tag(doc, n).as_deref() == Some("source")
    });
    sources.into_iter().find_map(|source| {
        let srcset = doc.get_attribute(source, "srcset").unwrap_or_default();
        absolute_http_url(largest_srcset_url(&srcset).as_deref(), base)
    })
}

/// `srcset.split(/,\s+|,$/)`.
fn srcset_candidates(srcset: &str) -> Vec<&str> {
    let mut parts = Vec::new();
    let mut start = 0;
    for (at, _) in srcset.match_indices(',') {
        if at < start {
            continue;
        }
        let rest = &srcset[at + 1..];
        let space = rest.len() - rest.trim_start_matches(is_js_whitespace).len();
        if space > 0 || rest.is_empty() {
            parts.push(&srcset[start..at]);
            start = at + 1 + space;
        }
    }
    parts.push(&srcset[start..]);
    parts
}

/// `largestSrcsetUrl`: the candidate with the largest width descriptor, the first on a tie.
fn largest_srcset_url(srcset: &str) -> Option<String> {
    let mut best: Option<(&str, f64)> = None;
    for candidate in srcset_candidates(srcset) {
        let mut words = js_trim(candidate)
            .split(is_js_whitespace)
            .filter(|w| !w.is_empty());
        let Some(url) = words.next() else { continue };
        // `None` is NaN, which never beats a width.
        let width = match words.next() {
            Some(descriptor) if descriptor.ends_with('w') => parse_float(descriptor),
            _ => Some(0.0),
        };
        let wins = match (best, width) {
            (None, _) => true,
            (Some((_, top)), Some(width)) => width > top,
            (Some(_), None) => false,
        };
        if wins {
            best = Some((url, width.unwrap_or(0.0)));
        }
    }
    best.map(|(url, _)| url.to_owned())
}

/// `absoluteHttpUrl`: `value` against `base` as `new URL(value, base)`, kept only when it is
/// http(s) and not on this machine or its network.
fn absolute_http_url(value: Option<&str>, base: Option<&str>) -> Option<String> {
    let trimmed = js_trim(value?);
    if trimmed.is_empty() {
        return None;
    }
    let base = base.map(Url::parse).transpose().ok()?;
    let url = Url::options().base_url(base.as_ref()).parse(trimmed).ok()?;
    let http = matches!(url.scheme(), "http" | "https");
    (http && !url.host_str().is_some_and(is_local_host)).then(|| url.into())
}

/// `isLocalHost`: a literal loopback, private or link-local host. An article must not make this
/// device fetch from its own network.
fn is_local_host(hostname: &str) -> bool {
    let host = hostname.strip_prefix('[').unwrap_or(hostname);
    let host = host.strip_suffix(']').unwrap_or(host).to_ascii_lowercase();
    if host == "localhost" || host.ends_with(".localhost") || host.ends_with(".local") {
        return true;
    }
    if host.contains(':') {
        return host == "::1" || ["fc", "fd", "fe80"].iter().any(|p| host.starts_with(*p));
    }
    let octets: Vec<u64> = match host
        .split('.')
        .map(str::parse::<u64>)
        .collect::<Result<_, _>>()
    {
        Ok(octets) => octets,
        Err(_) => return false,
    };
    match octets[..] {
        [a, b, _, _] => {
            a == 10
                || a == 127
                || a == 0
                || (a == 169 && b == 254)
                || (a == 172 && (16..=31).contains(&b))
                || (a == 192 && b == 168)
        }
        _ => false,
    }
}

#[cfg(test)]
#[path = "reader_full_text_tests.rs"]
mod tests;
