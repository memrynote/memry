//! One Notion HTML page: `notion-utils.ts`, `parse-info.ts` and `convert-to-md.ts` of
//! `apps/desktop/src/main/import/notion/`.

use std::sync::LazyLock;

use jiff::tz::TimeZone;
use memry_core::markdown::frontmatter::{YamlMap, YamlValue, js_trim};
use regex::Regex;

use super::resolver::{PageInfo, Resolver};
use crate::import::html_md::{
    HtmlHooks, HtmlMarkdown, decode_ref, has_class, html_to_markdown, select, tag, text_content,
};
use crate::import::ticktick::dates::parse_instant;
use crate::web::extract::dom::{Document, NodeId};
use crate::web::extract::utils::date::iso_string;

static NOTION_ID: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"([a-z0-9]{32})(?:\?|\.|$)").expect("valid regex"));
static ID_AT_END: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r" ?[0-9a-fA-F]{32}(\.[^.]*)?$").expect("valid regex"));
static PROPERTY_TYPE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"property-row-([a-z_]+)").expect("valid regex"));
static FILE_WORD: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?-u:\b)file(?-u:\b)").expect("valid regex"));

/// `getNotionId`: the 32-character id at the end of a file name or URL path, dashes ignored.
pub fn get_notion_id(name: &str) -> Option<String> {
    let undashed = name.replace('-', "");
    NOTION_ID.captures(&undashed).map(|caps| caps[1].to_owned())
}

/// `path.posix.dirname` of a zip entry path, which never starts or ends with `/`.
pub(super) fn posix_dirname(path: &str) -> &str {
    path.rsplit_once('/').map_or(".", |(parent, _)| parent)
}

/// `parseParentIds`: the ids of the entry's folders, outermost first.
pub fn parse_parent_ids(path: &str) -> Vec<String> {
    let parent = posix_dirname(path);
    if parent == "." || parent.is_empty() {
        return Vec::new();
    }
    parent.split('/').filter_map(get_notion_id).collect()
}

/// `stripNotionId`: the trailing id of a file name taken off, its extension kept.
pub fn strip_notion_id(name: &str) -> String {
    ID_AT_END.replace(name, "$1").into_owned()
}

/// `parsePageInfo`: the page's id and what the import needs of it. `Err` is the message the
/// page is skipped with.
pub(super) fn parse_page_info(
    doc: &mut Document,
    path: &str,
    local: &TimeZone,
) -> Result<(String, PageInfo), String> {
    let id = doc
        .body()
        .map(|body| doc.children(body))
        .unwrap_or_default()
        .into_iter()
        .find_map(|child| get_notion_id(&doc.get_attribute(child, "id").unwrap_or_default()))
        .ok_or_else(|| format!("No Notion id found for: {path}"))?;
    let doc = &*doc;
    // Notion cuts long file names, so the title comes from `<title>`.
    let title = first(doc, doc.root(), "title")
        .map(|node| text_content(doc, node))
        .filter(|text| !text.is_empty())
        .unwrap_or_else(|| "Untitled".to_owned());
    let page = PageInfo {
        title: strip_to_200(&sanitize_title(&title)),
        parent_ids: parse_parent_ids(path),
        path: path.to_owned(),
        created: extract_time(doc, "property-row-created_time", local),
        modified: extract_time(doc, "property-row-last_edited_time", local),
    };
    Ok((id, page))
}

fn first(doc: &Document, root: NodeId, name: &str) -> Option<NodeId> {
    let mut found = None;
    crate::import::html_md::walk(doc, root, &mut |_| false, &mut |node| {
        if tag(doc, node).as_deref() == Some(name) {
            found = Some(node);
            return true;
        }
        false
    });
    found
}

fn first_with_class(doc: &Document, root: NodeId, name: &str, class: &str) -> Option<NodeId> {
    let mut found = None;
    crate::import::html_md::walk(doc, root, &mut |_| false, &mut |node| {
        if tag(doc, node).as_deref() == Some(name) && has_class(doc, node, class) {
            found = Some(node);
            return true;
        }
        false
    });
    found
}

fn sanitize_title(raw: &str) -> String {
    let replaced = raw
        .replace('\n', " ")
        .replace([':', '/'], "-")
        .replace('#', "");
    js_trim(&replaced)
        .chars()
        .filter(|c| !matches!(c, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
        .collect()
}

fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

/// `stripTo200`: a title of 200 UTF-16 units or more keeps whole words up to about 200, then
/// `...`. An empty word (two spaces in a row) ends it there, without the dots.
fn strip_to_200(title: &str) -> String {
    if utf16_len(title) < 200 {
        return title.to_owned();
    }
    let words: Vec<&str> = title.split(' ').collect();
    let mut kept = Vec::new();
    let mut length = 0;
    let mut complete = false;
    let mut at = 0;
    while length < 200 {
        match words.get(at) {
            Some(word) if !word.is_empty() => {
                kept.push(*word);
                length += utf16_len(word) + 1;
                at += 1;
            }
            _ => {
                complete = true;
                break;
            }
        }
    }
    let joined = kept.join(" ");
    if complete { joined } else { joined + "..." }
}

/// `extractTime`: the `<time>` of the first row with the class, read as `new Date` reads it.
fn extract_time(doc: &Document, row_class: &str, local: &TimeZone) -> Option<String> {
    let row = first_with_class(doc, doc.root(), "tr", row_class)?;
    let text = text_content(doc, first(doc, row, "time")?);
    if text.is_empty() {
        return None;
    }
    let cleaned = match text.strip_prefix('@') {
        Some(rest) => js_trim(rest),
        None => js_trim(&text),
    };
    iso_string(Some(parse_instant(cleaned, local)?)).ok()
}

/// What [`convert_page`] gives: the body, the frontmatter properties and tags, and the
/// attachment refs the body uses.
pub(super) struct Converted {
    pub body: String,
    pub properties: YamlMap,
    pub tags: Vec<String>,
    pub assets: Vec<String>,
}

/// `convertHtmlToMarkdown`.
pub(super) fn convert_page(
    doc: &mut Document,
    input_len: usize,
    info: &mut Resolver,
) -> Result<Converted, String> {
    let (properties, tags) = extract_properties(doc);
    let page_body = first_with_class(doc, doc.root(), "div", "page-body");
    let root = match page_body.or_else(|| first(doc, doc.root(), "article")) {
        Some(root) => Some(root),
        None => doc.body(),
    };
    let Some(root) = root else {
        return Ok(Converted {
            body: String::new(),
            properties,
            tags,
            assets: Vec::new(),
        });
    };
    let nodes = doc.child_nodes(root);
    let HtmlMarkdown {
        markdown, assets, ..
    } = html_to_markdown(doc, &nodes, input_len, &mut PageHooks { info })
        .map_err(|error| error.to_string())?;
    Ok(Converted {
        body: markdown,
        properties,
        tags,
        assets,
    })
}

/// The `anchor`, `image` and `skipBlock` hooks of `convertHtmlToMarkdown`.
struct PageHooks<'a> {
    info: &'a mut Resolver,
}

impl HtmlHooks for PageHooks<'_> {
    fn anchor(&mut self, href: &str, text: &str, assets: &mut Vec<String>) -> Option<String> {
        if href.is_empty() {
            return Some(text.to_owned());
        }
        let decoded = decode_ref(href);
        if let Some(page) = get_notion_id(&decoded).and_then(|id| self.info.page(&id))
            && decoded.ends_with(".html")
        {
            return Some(format!("[[{}]]", page.title));
        }
        if let Some(attachment) = self.info.find_attachment(&decoded) {
            let label = if text.is_empty() { &decoded } else { text };
            let md = format!("[{label}]({attachment})");
            assets.push(attachment);
            return Some(md);
        }
        let external = ["http://", "https://", "mailto:"].iter().any(|prefix| {
            href.get(..prefix.len())
                .is_some_and(|head| head.eq_ignore_ascii_case(prefix))
        });
        Some(if external {
            format!("[{text}]({href})")
        } else {
            text.to_owned()
        })
    }

    fn image(&mut self, src: &str, alt: &str, assets: &mut Vec<String>) -> Option<String> {
        if src.is_empty() {
            return Some(String::new());
        }
        let decoded = decode_ref(src);
        if let Some(attachment) = self.info.find_attachment(&decoded) {
            let md = format!("![{alt}]({attachment})");
            assets.push(attachment);
            return Some(md);
        }
        Some(format!("![{alt}]({src})"))
    }

    fn skip_block(&mut self, doc: &Document, el: NodeId) -> bool {
        match tag(doc, el).as_deref() {
            Some("header") => true,
            Some("table") => has_class(doc, el, "properties"),
            _ => false,
        }
    }
}

/// `extractProperties`: the rows of the page's property table, less its created and edited
/// times, as frontmatter; a `Tags` row as the note's tags. A row's cells are looked up below the
/// row, so a row nested in a row is read again at each level; the parser's depth cap
/// ([`crate::import::html_md::MAX_PARSE_DEPTH`]) holds the levels to a few hundred.
fn extract_properties(doc: &Document) -> (YamlMap, Vec<String>) {
    let mut properties = YamlMap::new();
    let mut tags = Vec::new();
    let Some(table) = first_with_class(doc, doc.root(), "table", "properties") else {
        return (properties, tags);
    };
    for row in select(doc, table, |n| tag(doc, n).as_deref() == Some("tr")) {
        let class = doc.get_attribute(row, "class").unwrap_or_default();
        if class.contains("property-row-created_time")
            || class.contains("property-row-last_edited_time")
        {
            continue;
        }
        let cells = select(doc, row, |n| {
            matches!(tag(doc, n).as_deref(), Some("th" | "td"))
        });
        if cells.len() < 2 {
            continue;
        }
        let name = js_trim(&text_content(doc, cells[0])).to_owned();
        if name.is_empty() {
            continue;
        }
        let value_cell = cells[cells.len() - 1];
        let is_tags = name.to_lowercase() == "tags";
        match property_type(doc, &class, value_cell).as_str() {
            "multi_select" | "relation" | "file" => {
                let values = chips(doc, value_cell);
                if is_tags {
                    tags.extend(values);
                } else if !values.is_empty() {
                    let seq = values.into_iter().map(YamlValue::String).collect();
                    properties.insert(name, YamlValue::seq(seq));
                }
            }
            _ if is_tags => tags.extend(chips(doc, value_cell)),
            _ => {
                let text = js_trim(&text_content(doc, value_cell)).to_owned();
                if !text.is_empty() {
                    properties.insert(name, YamlValue::String(text));
                }
            }
        }
    }
    (properties, tags)
}

/// `detectPropertyType`: the row's `property-row-<type>` class, else the cell's class.
fn property_type(doc: &Document, row_class: &str, cell: NodeId) -> String {
    if let Some(caps) = PROPERTY_TYPE.captures(row_class)
        && &caps[1] != "property"
    {
        return caps[1].to_owned();
    }
    let cell_class = doc.get_attribute(cell, "class").unwrap_or_default();
    if cell_class.contains("multi_select") {
        "multi_select"
    } else if cell_class.contains("relation") {
        "relation"
    } else if FILE_WORD.is_match(&cell_class) {
        "file"
    } else {
        "text"
    }
    .to_owned()
}

/// `collectChips`: the text of each `<span>` child (else each element child), or the cell's
/// whole text.
fn chips(doc: &Document, cell: NodeId) -> Vec<String> {
    let children = doc.children(cell);
    let spans: Vec<NodeId> = children
        .iter()
        .copied()
        .filter(|&child| tag(doc, child).as_deref() == Some("span"))
        .collect();
    let nodes = if spans.is_empty() { children } else { spans };
    let values: Vec<String> = nodes
        .into_iter()
        .map(|node| js_trim(&text_content(doc, node)).to_owned())
        .filter(|text| !text.is_empty())
        .collect();
    if !values.is_empty() {
        return values;
    }
    let text = js_trim(&text_content(doc, cell)).to_owned();
    if text.is_empty() {
        Vec::new()
    } else {
        vec![text]
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::import::html_md::parse_html;

    const ID: &str = "0123456789abcdef0123456789abcdef";
    const PARENT: &str = "fedcba9876543210fedcba9876543210";

    // notion-utils.test.ts:5-34
    #[test]
    fn extracts_the_32_hex_id_from_a_notion_name() {
        assert_eq!(
            get_notion_id(&format!("My Page {ID}.html")).as_deref(),
            Some(ID)
        );
    }

    #[test]
    fn extracts_the_id_from_a_dashed_uuid_attribute() {
        assert_eq!(
            get_notion_id("01234567-89ab-cdef-0123-456789abcdef").as_deref(),
            Some(ID)
        );
    }

    #[test]
    fn returns_none_when_there_is_no_id() {
        assert_eq!(get_notion_id("index.html"), None);
    }

    #[test]
    fn parses_parent_ids_from_a_nested_path() {
        let path = format!("Parent {ID}/Child {PARENT}.html");
        assert!(parse_parent_ids(&path).contains(&ID.to_owned()));
    }

    #[test]
    fn strips_the_id_suffix_from_a_folder_or_file_name() {
        assert_eq!(strip_notion_id(&format!("My Page {ID}")), "My Page");
    }

    #[test]
    fn strips_the_id_but_keeps_the_extension() {
        assert_eq!(strip_notion_id(&format!("cat {ID}.png")), "cat.png");
    }

    // parse-info.test.ts:5-48
    fn page_html(id: &str, title: &str) -> String {
        format!(
            r#"<!DOCTYPE html><html><head><title>{title}</title></head>
  <body><div id="{id}" class="page">
    <table><tbody>
      <tr class="property-row property-row-created_time"><td><time>@January 1, 2024 10:00 AM</time></td></tr>
      <tr class="property-row property-row-last_edited_time"><td><time>@January 2, 2024 11:00 AM</time></td></tr>
    </tbody></table>
  </div></body></html>"#
        )
    }

    fn parse(html: &str, path: &str) -> Result<(String, PageInfo), String> {
        let mut doc = parse_html(html).expect("parse");
        parse_page_info(&mut doc, path, &TimeZone::UTC)
    }

    #[test]
    fn extracts_id_title_ctime_mtime() {
        let (id, info) = parse(&page_html(ID, "My Page"), &format!("My Page {ID}.html")).unwrap();
        assert_eq!(id, ID);
        assert_eq!(info.title, "My Page");
        assert_eq!(info.created.as_deref(), Some("2024-01-01T10:00:00.000Z"));
        assert_eq!(info.modified.as_deref(), Some("2024-01-02T11:00:00.000Z"));
    }

    #[test]
    fn records_parent_ids_from_the_filepath() {
        let path = format!("Parent {PARENT}/Child {ID}.html");
        let (_, info) = parse(&page_html(ID, "Child"), &path).unwrap();
        assert_eq!(info.parent_ids, [PARENT]);
        assert_eq!(info.path, path);
    }

    #[test]
    fn falls_back_to_untitled_and_no_times_when_absent() {
        let html = format!(r#"<html><head></head><body><div id="{ID}"></div></body></html>"#);
        let (_, info) = parse(&html, &format!("x {ID}.html")).unwrap();
        assert_eq!(info.title, "Untitled");
        assert_eq!(info.created, None);
        assert_eq!(info.modified, None);
    }

    #[test]
    fn errs_when_no_notion_id_is_present() {
        let html = "<html><head><title>x</title></head><body><div>no id</div></body></html>";
        assert_eq!(
            parse(html, "index.html").err().as_deref(),
            Some("No Notion id found for: index.html")
        );
    }
}
