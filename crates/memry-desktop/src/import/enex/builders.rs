//! Per-note and per-resource builders for streaming `.enex` parsing.

use std::io;

use md5::{Digest, Md5};
use memry_core::markdown::frontmatter::js_trim;

use super::base64_sink::{Base64Sink, ResourcePayload, StreamedEnexNote, StreamedResource};
use super::{EnexError, EnexNote, EnexResource, parse_enex_date};

/// Tracks a fast-xml-parser field that must appear at most once.
#[derive(Default)]
pub(super) struct SingleField {
    pub(super) count: u8,
    pub(super) is_string: bool,
    pub(super) text: String,
    pub(super) cdata: Vec<String>,
}

impl SingleField {
    pub(super) fn record(&mut self, is_string: bool, text: String, cdata: Vec<String>) {
        self.count = self.count.saturating_add(1);
        if self.count == 1 {
            self.is_string = is_string;
            self.text = text;
            self.cdata = cdata;
        } else {
            self.is_string = false;
            self.text.clear();
            self.cdata.clear();
        }
    }

    pub(super) fn as_string(&self) -> Option<&str> {
        (self.count == 1 && self.is_string).then_some(self.text.as_str())
    }
}

#[derive(Default)]
pub(super) struct ResourceBuilder {
    pub(super) is_string: bool,
    pub(super) data_count: u8,
    pub(super) data_text: Option<Base64Sink>,
    pub(super) data_cdata: Option<Base64Sink>,
    pub(super) raw_base64: Option<String>,
    pub(super) mime: SingleField,
    pub(super) attrs_count: u8,
    pub(super) attrs_is_string: bool,
    pub(super) file_name: SingleField,
}

impl ResourceBuilder {
    pub(super) fn finish_streamed(self) -> io::Result<StreamedResource> {
        if self.is_string {
            return Ok(StreamedResource {
                md5: hex::encode(Md5::digest([])),
                mime: String::new(),
                file_name: None,
                payload: ResourcePayload::Inline(Vec::new()),
            });
        }
        let sink = if self.data_count == 1 {
            match (self.data_text, self.data_cdata) {
                (Some(t), _) if t.has_non_ws => t,
                (_, Some(c)) => c,
                (Some(t), None) => t,
                (None, None) => Base64Sink::default(),
            }
        } else {
            Base64Sink::default()
        };
        let (md5, payload) = sink.finish()?;
        let file_name = (self.attrs_count == 1 && !self.attrs_is_string)
            .then(|| self.file_name.as_string().map(str::to_owned))
            .flatten();
        Ok(StreamedResource {
            md5,
            mime: self.mime.as_string().unwrap_or("").to_owned(),
            file_name,
            payload,
        })
    }

    pub(super) fn finish_raw(self) -> EnexResource {
        if self.is_string {
            return EnexResource {
                base64: String::new(),
                mime: String::new(),
                file_name: None,
            };
        }
        let file_name = (self.attrs_count == 1 && !self.attrs_is_string)
            .then(|| self.file_name.as_string().map(str::to_owned))
            .flatten();
        EnexResource {
            base64: self.raw_base64.unwrap_or_default(),
            mime: self.mime.as_string().unwrap_or("").to_owned(),
            file_name,
        }
    }
}

#[derive(Default)]
pub(super) struct NoteBuilder {
    pub(super) is_string: bool,
    pub(super) title: SingleField,
    pub(super) content: SingleField,
    pub(super) created: SingleField,
    pub(super) updated: SingleField,
    pub(super) tags: Vec<String>,
    pub(super) resources_streamed: Vec<StreamedResource>,
    pub(super) resources_raw: Vec<EnexResource>,
    pub(super) current_resource: Option<ResourceBuilder>,
}

impl NoteBuilder {
    pub(super) fn validate_dates(&self) -> Result<(Option<String>, Option<String>), EnexError> {
        if self.is_string {
            return Ok((None, None));
        }
        Ok((check_date(&self.created)?, check_date(&self.updated)?))
    }

    pub(super) fn finish_streamed(self) -> Result<StreamedEnexNote, EnexError> {
        if self.is_string {
            return Ok(StreamedEnexNote {
                title: "Untitled".to_owned(),
                content_html: String::new(),
                created: None,
                updated: None,
                tags: Vec::new(),
                resources: Vec::new(),
            });
        }
        let (created, updated) = self.validate_dates()?;
        let content_html = extract_content(&self.content);
        let title = self
            .title
            .as_string()
            .map_or_else(|| "Untitled".to_owned(), |t| js_trim(t).to_owned());
        Ok(StreamedEnexNote {
            title,
            content_html,
            created,
            updated,
            tags: self.tags,
            resources: self.resources_streamed,
        })
    }

    pub(super) fn finish_raw(self) -> Result<EnexNote, EnexError> {
        if self.is_string {
            return Ok(EnexNote {
                title: "Untitled".to_owned(),
                content_html: String::new(),
                created: None,
                updated: None,
                tags: Vec::new(),
                resources: Vec::new(),
            });
        }
        let (created, updated) = self.validate_dates()?;
        let content_html = extract_content(&self.content);
        let title = self
            .title
            .as_string()
            .map_or_else(|| "Untitled".to_owned(), |t| js_trim(t).to_owned());
        Ok(EnexNote {
            title,
            content_html,
            created,
            updated,
            tags: self.tags,
            resources: self.resources_raw,
        })
    }
}

fn check_date(field: &SingleField) -> Result<Option<String>, EnexError> {
    if field.count == 0 {
        return Ok(None);
    }
    if field.count == 1 && field.is_string {
        return Ok(parse_enex_date(&field.text));
    }
    Err(EnexError("raw.trim is not a function".to_owned()))
}

fn extract_content(field: &SingleField) -> String {
    if field.count != 1 {
        return String::new();
    }
    if field.is_string {
        field.text.clone()
    } else if field.cdata.len() == 1 {
        field.cdata[0].clone()
    } else {
        String::new()
    }
}
