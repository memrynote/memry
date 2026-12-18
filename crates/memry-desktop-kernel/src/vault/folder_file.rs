//! `<folder>/.folder.md`: the one owner of a folder's settings file (`readFolderConfig`,
//! `writeFolderConfig` of `apps/desktop/src/main/vault/folders.ts`).
//!
//! The file is shared with Electron builds and with older and newer builds of this app, and the
//! folder views (Step 30) keep their views in it too. YAML frontmatter, read as gray-matter
//! reads it:
//!
//! - `icon` and `template` are strings, `inherit` is true unless it is `false`, `views` is a
//!   list, and `formulas`, `properties` and `summaries` are objects (a list too, as JavaScript
//!   counts one); a key of another type reads as absent ([`FolderFile::config`]) and, as in
//!   Electron, is dropped by the next write. Only keys no build models survive a write as they
//!   are;
//! - a date inside them reads as its ISO string, as Electron hands a `Date` on, and a string
//!   that comes back unchanged where the date was is written as the date again, so js-yaml's
//!   round trip keeps its bytes. A modelled key holding what JSON cannot (bytes, a NaN, an
//!   infinity) reads as absent, and a write that would change it refuses
//!   ([`FolderFileError::Unreadable`]) instead of replacing it with what the reader saw;
//! - a file that cannot be read is never replaced: not UTF-8, larger than
//!   [`MAX_FOLDER_FILE_BYTES`], frontmatter that does not parse or is not a map, or aliases
//!   that expand past [`node_budget`]. Electron reads the first ones as no file and its next
//!   write replaces them, the folder's saved views with them (#720); here the write refuses
//!   ([`FolderFileError::Unreadable`]);
//! - the bytes are `matter.stringify('', config)` with the modelled keys in Electron's order
//!   (`icon`, `template`, `inherit: false`, `views`, `formulas`, `properties`, `summaries`),
//!   each only when it says something. For every file Electron writes these are its bytes
//!   (`tests/fixtures/electron-vault/folder-md.json`). Two things Electron drops are kept, for
//!   the newer build or the person that wrote them: keys no build here models, after the
//!   modelled ones, and text after the frontmatter;
//! - a file left with nothing to say is removed, as Electron removes it; one whose bytes would
//!   not change is not written.
//!
//! Writes are serialized by one process-wide lock and each reads the file again under it, so
//! two edits of one folder never lose each other. The vault watcher ignores dot files, so the
//! own-write record is not told.

use std::collections::HashMap;

use memry_core::markdown::frontmatter::{
    Eol, YamlMap, YamlValue, gray_matter_data, gray_matter_parts, stringify_frontmatter_block,
};
use serde_json::Value;

mod io;
mod json;

pub use io::{read, template_of, try_update, update, update_checked};
use json::{revive, to_json};

const SCOPE: &str = "folder_file";

pub const FOLDER_FILE: &str = ".folder.md";
/// A real file is a few hundred bytes, a folder with many saved views a few kilobytes. Past
/// this it is not read, and a write refuses it.
pub const MAX_FOLDER_FILE_BYTES: u64 = 256 * 1024;
/// The deepest value a file may hold; the YAML dumper refuses deeper ones too.
const MAX_DEPTH: usize = 256;

const ICON: &str = "icon";
const ICON_COLOR: &str = "iconColor";
const TEMPLATE: &str = "template";
const INHERIT: &str = "inherit";
const VIEWS: &str = "views";
/// The keys holding an object, in the order Electron writes them, after `views`.
const OBJECTS: [&str; 3] = ["formulas", "properties", "summaries"];

#[derive(Debug, thiserror::Error)]
pub enum FolderFileError {
    /// The file is there and cannot be read; a write would replace it, so it refuses. The
    /// message holds no file content.
    #[error("the folder's settings file {path} cannot be read: {message}")]
    Unreadable { path: String, message: String },
    #[error("the folder's settings file {path} cannot be written: {message}")]
    Write { path: String, message: String },
}

/// A folder's settings as the renderer reads them (`FolderConfig` of `@memry/rpc/notes`).
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FolderConfigView {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub icon: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub icon_color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub template: Option<String>,
    pub inherit: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub views: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub formulas: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub properties: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub summaries: Option<Value>,
}

/// A `.folder.md` as read: its frontmatter keys in the file's order, and the text after them.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct FolderFile {
    data: YamlMap,
    body: String,
}

impl FolderFile {
    fn text(&self, key: &str) -> Option<&str> {
        match self.data.get(key) {
            Some(YamlValue::String(text)) => Some(text),
            _ => None,
        }
    }

    pub fn icon(&self) -> Option<&str> {
        self.text(ICON)
    }

    pub fn icon_color(&self) -> Option<&str> {
        self.text(ICON_COLOR)
    }

    pub fn template(&self) -> Option<&str> {
        self.text(TEMPLATE)
    }

    /// `data.inherit !== false`.
    pub fn inherit(&self) -> bool {
        self.data.get(INHERIT) != Some(&YamlValue::Bool(false))
    }

    /// Whether the file names `inherit` at all, whatever its value (`parseFolderConfig` of the
    /// TypeScript CLI shows the key only then).
    pub fn names_inherit(&self) -> bool {
        self.data.get(INHERIT).is_some()
    }

    /// `data.views` when it is a list.
    fn views(&self) -> Option<&YamlValue> {
        self.data
            .get(VIEWS)
            .filter(|v| matches!(v, YamlValue::Seq(_)))
    }

    /// `data[key]` when it is a truthy object: a map, a list, a date or bytes.
    fn object(&self, key: &str) -> Option<&YamlValue> {
        self.data.get(key).filter(|v| {
            matches!(
                v,
                YamlValue::Map(_) | YamlValue::Seq(_) | YamlValue::Date(_) | YamlValue::Binary(_)
            )
        })
    }

    /// What `parseFolderConfig` returns, a date as its ISO string. A value holding what JSON
    /// cannot (bytes, a NaN, an infinity) reads as absent.
    pub fn config(&self) -> FolderConfigView {
        let json = |value: Option<&YamlValue>| value.and_then(to_json);
        FolderConfigView {
            icon: self.icon().map(str::to_owned),
            icon_color: self.icon_color().map(str::to_owned),
            template: self.template().map(str::to_owned),
            inherit: self.inherit(),
            views: json(self.views()),
            formulas: json(self.object(OBJECTS[0])),
            properties: json(self.object(OBJECTS[1])),
            summaries: json(self.object(OBJECTS[2])),
        }
    }

    /// `notes:set-folder-config`: the icon, the template and `inherit` as given; the views,
    /// formulas, properties and summaries stay as the file holds them.
    pub fn set(&mut self, icon: Option<&str>, template: Option<&str>, inherit: bool) {
        let color = self.icon_color().map(str::to_owned);
        self.set_with_color(icon, icon.and(color.as_deref()), template, inherit);
    }

    /// [`Self::set`] with an explicit `iconColor` (omitted when `None` or empty).
    pub fn set_with_color(
        &mut self,
        icon: Option<&str>,
        icon_color: Option<&str>,
        template: Option<&str>,
        inherit: bool,
    ) {
        let mut put = |key: &str, value: Option<YamlValue>| match value {
            Some(value) => self.data.insert(key.to_owned(), value),
            None => {
                self.data.remove(key);
            }
        };
        put(ICON, icon.map(|icon| YamlValue::String(icon.to_owned())));
        put(
            ICON_COLOR,
            icon_color
                .filter(|c| !c.is_empty())
                .map(|c| YamlValue::String(c.to_owned())),
        );
        put(TEMPLATE, template.map(|t| YamlValue::String(t.to_owned())));
        put(INHERIT, (!inherit).then_some(YamlValue::Bool(false)));
    }

    /// The saved folder views, in their order; none when `views` is not a list or holds what
    /// JSON cannot, which a write then refuses to change ([`update`]).
    pub fn view_list(&self) -> Vec<Value> {
        match self.views().and_then(to_json) {
            Some(Value::Array(views)) => views,
            _ => Vec::new(),
        }
    }

    /// The saved folder views, whole; an empty list leaves the key out, as Electron writes it.
    /// Each view's dates come back from the stored view of its name ([`revive`]).
    pub fn set_views(&mut self, views: &[Value]) {
        if views.is_empty() {
            self.data.remove(VIEWS);
            return;
        }
        let mut stored: HashMap<&str, &YamlValue> = HashMap::new();
        if let Some(YamlValue::Seq(items)) = self.views() {
            for item in items.iter() {
                if let YamlValue::Map(view) = item
                    && let Some(YamlValue::String(name)) = view.get("name")
                {
                    stored.entry(name).or_insert(item);
                }
            }
        }
        let list = views
            .iter()
            .map(|view| {
                let name = view.get("name").and_then(Value::as_str);
                revive(view, name.and_then(|name| stored.get(name).copied()))
            })
            .collect();
        self.data.insert(VIEWS.to_owned(), YamlValue::seq(list));
    }

    /// The modelled keys whose value JSON cannot hold, as they are: a write must not change them.
    fn lossy(&self) -> Vec<(&'static str, YamlValue)> {
        std::iter::once((VIEWS, self.views()))
            .chain(OBJECTS.map(|key| (key, self.object(key))))
            .filter_map(|(key, value)| {
                let value = value.filter(|value| to_json(value).is_none())?;
                Some((key, value.clone()))
            })
            .collect()
    }

    /// `folder-view:set-config`: each modelled key `config` names replaces the file's, `null`
    /// removing it; `inherit: true` is the default and leaves the key out. The icon stays: the
    /// folder's record owns it (`notes:set-folder-config`). A key of the wrong type refuses the
    /// whole change, as the handler's schema does.
    pub fn merge(&mut self, config: &serde_json::Map<String, Value>) -> Result<(), String> {
        for (key, value) in config {
            let fits = match key.as_str() {
                VIEWS => matches!(value, Value::Array(_) | Value::Null),
                TEMPLATE => matches!(value, Value::String(_) | Value::Null),
                INHERIT => matches!(value, Value::Bool(_) | Value::Null),
                key if OBJECTS.contains(&key) => matches!(value, Value::Object(_) | Value::Null),
                _ => true,
            };
            if !fits {
                return Err(format!("`{key}` has the wrong type"));
            }
        }
        for (key, value) in config {
            let key = key.as_str();
            let modelled = [VIEWS, TEMPLATE, INHERIT].contains(&key) || OBJECTS.contains(&key);
            if !modelled {
                continue;
            }
            match value {
                Value::Null | Value::Bool(true) => {
                    self.data.remove(key);
                }
                Value::Array(views) if key == VIEWS => self.set_views(views),
                value => {
                    let value = revive(value, self.data.get(key));
                    self.data.insert(key.to_owned(), value);
                }
            }
        }
        Ok(())
    }

    /// Whether the file holds nothing but the settings a build writes: no text after the
    /// frontmatter and no key this build does not model. Only such a file goes with its folder.
    pub fn holds_only_settings(&self) -> bool {
        self.body.trim().is_empty()
            && self.data.iter().all(|(key, _)| {
                [ICON, ICON_COLOR, TEMPLATE, INHERIT, VIEWS].contains(&key)
                    || OBJECTS.contains(&key)
            })
    }

    /// A synced icon (`writeMergedFolderConfig`): every other key stays as the file holds it.
    pub fn set_icon(&mut self, icon: Option<&str>) {
        match icon {
            Some(icon) => {
                self.data
                    .insert(ICON.to_owned(), YamlValue::String(icon.to_owned()));
            }
            None => {
                self.data.remove(ICON);
            }
        }
    }

    /// A synced icon color (`writeMergedFolderConfig`): every other key stays as the file holds it.
    pub fn set_icon_color(&mut self, icon_color: Option<&str>) {
        match icon_color.filter(|c| !c.is_empty()) {
            Some(color) => {
                self.data
                    .insert(ICON_COLOR.to_owned(), YamlValue::String(color.to_owned()));
            }
            None => {
                self.data.remove(ICON_COLOR);
            }
        }
    }

    /// The bytes `writeFolderConfig` writes for this config, or `None` when it would remove the
    /// file. Keys no build models follow the modelled ones; text after the frontmatter stays.
    pub fn serialize(&self) -> Result<Option<String>, String> {
        let mut out = YamlMap::new();
        let non_empty = |v: &YamlValue| match v {
            YamlValue::Map(map) => !map.is_empty(),
            YamlValue::Seq(items) => !items.is_empty(),
            YamlValue::Binary(bytes) => !bytes.is_empty(),
            _ => false,
        };
        let modelled = [
            (
                ICON,
                self.data
                    .get(ICON)
                    .filter(|_| !self.icon().unwrap_or("").is_empty()),
            ),
            (
                ICON_COLOR,
                self.data
                    .get(ICON_COLOR)
                    .filter(|_| !self.icon_color().unwrap_or("").is_empty()),
            ),
            (
                TEMPLATE,
                self.data
                    .get(TEMPLATE)
                    .filter(|_| !self.template().unwrap_or("").is_empty()),
            ),
            (INHERIT, self.data.get(INHERIT).filter(|_| !self.inherit())),
            (VIEWS, self.views().filter(|v| non_empty(v))),
            (OBJECTS[0], self.object(OBJECTS[0]).filter(|v| non_empty(v))),
            (OBJECTS[1], self.object(OBJECTS[1]).filter(|v| non_empty(v))),
            (OBJECTS[2], self.object(OBJECTS[2]).filter(|v| non_empty(v))),
        ];
        for (key, value) in modelled {
            if let Some(value) = value {
                out.insert(key.to_owned(), value.clone());
            }
        }
        for (key, value) in self.data.iter() {
            if ![ICON, ICON_COLOR, TEMPLATE, INHERIT, VIEWS].contains(&key)
                && !OBJECTS.contains(&key)
            {
                out.insert(key.to_owned(), value.clone());
            }
        }
        if out.is_empty() && self.body.trim().is_empty() {
            return Ok(None);
        }
        let block = stringify_frontmatter_block(&out, Eol::Lf).map_err(|e| e.to_string())?;
        // gray-matter's `newline(body)`: an empty body is one line break.
        let end = if self.body.ends_with('\n') { "" } else { "\n" };
        Ok(Some(block + &self.body + end))
    }
}

/// Values a file may hold, counted with every alias expanded: eight per byte and 64, the
/// bound of every reader of vault files (`memry-test-kit`'s `output_bound`).
pub fn node_budget(len: usize) -> usize {
    len.saturating_mul(8).saturating_add(64)
}

/// `raw` as a `.folder.md`, or why it cannot be read.
pub fn parse(raw: &str) -> Result<FolderFile, String> {
    let text = raw.strip_prefix('\u{FEFF}').unwrap_or(raw);
    let Some((_, body)) = gray_matter_parts(text) else {
        return Ok(FolderFile {
            data: YamlMap::new(),
            body: text.to_owned(),
        });
    };
    let data =
        gray_matter_data(text).map_err(|e| format!("its frontmatter does not parse: {e}"))?;
    let YamlValue::Map(data) = data else {
        return Err("its frontmatter is not a map".to_owned());
    };
    check_size(&data, node_budget(raw.len()))?;
    Ok(FolderFile {
        data: (*data).clone(),
        body: body.to_owned(),
    })
}

/// Walks every value, aliases expanded, on a stack of its own: refuses more than `budget`
/// values or a value deeper than [`MAX_DEPTH`], so reading it as JSON or writing it back stays
/// bounded by the file's size.
fn check_size(data: &YamlMap, budget: usize) -> Result<(), String> {
    let mut stack: Vec<(&YamlValue, usize)> = data.iter().map(|(_, v)| (v, 1)).collect();
    let mut visited = 0usize;
    while let Some((value, depth)) = stack.pop() {
        visited += 1;
        STEPS.with(|steps| steps.set(steps.get() + 1));
        if visited > budget {
            return Err("its aliases expand past the file's own size".to_owned());
        }
        if depth > MAX_DEPTH {
            return Err(format!("it nests deeper than {MAX_DEPTH} levels"));
        }
        match value {
            YamlValue::Seq(items) => stack.extend(items.iter().map(|v| (v, depth + 1))),
            YamlValue::Map(map) => stack.extend(map.iter().map(|(_, v)| (v, depth + 1))),
            _ => {}
        }
    }
    Ok(())
}

thread_local! {
    static STEPS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// Values [`parse`] visited on this thread, for tests that bound it.
#[doc(hidden)]
pub fn steps() -> usize {
    STEPS.with(std::cell::Cell::get)
}
