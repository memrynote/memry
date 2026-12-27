//! Streaming `.enex` XML state machine over `BufReader` + `quick-xml`.
//!
//! Keeps memory bounded to a single `<note>` and a 64 KiB read buffer: `<resource><data>`
//! base64 payloads stream directly from the `BufRead` buffer into [`Base64Sink`].

use std::io::{self, BufRead, BufReader, Cursor, Read};
use std::path::Path;

use memry_core::markdown::frontmatter::js_trim;
use quick_xml::Reader;
use quick_xml::events::{BytesStart, Event};
use tokio_util::sync::CancellationToken;

use super::base64_sink::{
    BUF_CAPACITY, Base64Sink, CappedReader, StreamError, StreamedEnexNote, open_enex_file,
    wrap_capped_lossy,
};
use super::builders::{NoteBuilder, ResourceBuilder};
use super::{EnexError, EnexNote, decode_entities, decode_single_ref};

#[derive(Clone, Copy, PartialEq, Eq)]
enum Mode {
    Prescan,
    Stream,
    RawVec,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum TrackedKind {
    EnExport,
    Note,
    Title,
    Content,
    Created,
    Updated,
    Tag,
    Resource,
    Data,
    Mime,
    ResourceAttrs,
    FileName,
    Other,
}

struct OpenFrame {
    kind: TrackedKind,
    has_attrs: bool,
    has_children: bool,
    has_cdata: bool,
    raw_text: String,
    text: String,
    cdata: Vec<String>,
    data_text: Option<Base64Sink>,
    data_cdata: Option<Base64Sink>,
    raw_b64_text: String,
    raw_b64_cdata: Vec<String>,
}

impl OpenFrame {
    fn new(kind: TrackedKind, has_attrs: bool) -> Self {
        Self {
            kind,
            has_attrs,
            has_children: false,
            has_cdata: false,
            raw_text: String::new(),
            text: String::new(),
            cdata: Vec::new(),
            data_text: None,
            data_cdata: None,
            raw_b64_text: String::new(),
            raw_b64_cdata: Vec::new(),
        }
    }

    fn is_string(&self) -> bool {
        !self.has_attrs && !self.has_cdata && !self.has_children
    }

    fn flush_text(&mut self) {
        if self.raw_text.is_empty() {
            return;
        }
        let trimmed = js_trim(&self.raw_text);
        if !trimmed.is_empty() {
            self.text.push_str(&decode_entities(trimmed));
        }
        self.raw_text.clear();
    }
}

struct ParserState {
    mode: Mode,
    frames: Vec<OpenFrame>,
    extra_depth: usize,
    en_export_count: u8,
    en_export_is_string: bool,
    note_count: usize,
    current_note: Option<NoteBuilder>,
}

impl ParserState {
    fn new(mode: Mode) -> Self {
        Self {
            mode,
            frames: Vec::with_capacity(6),
            extra_depth: 0,
            en_export_count: 0,
            en_export_is_string: false,
            note_count: 0,
            current_note: None,
        }
    }

    fn active_data_stream(&self) -> bool {
        self.extra_depth == 0
            && self
                .frames
                .last()
                .is_some_and(|f| f.kind == TrackedKind::Data)
    }

    fn active_skip_text(&self) -> bool {
        if self.extra_depth > 0 || self.mode == Mode::Prescan {
            return true;
        }
        matches!(
            self.frames.last().map(|f| f.kind),
            None | Some(
                TrackedKind::Other
                    | TrackedKind::EnExport
                    | TrackedKind::Note
                    | TrackedKind::Resource
                    | TrackedKind::ResourceAttrs
            )
        )
    }

    fn flush_top_text(&mut self) {
        if self.extra_depth == 0
            && let Some(top) = self.frames.last_mut()
        {
            top.flush_text();
        }
    }

    fn open(&mut self, e: &BytesStart<'_>) {
        self.flush_top_text();
        if self.extra_depth > 0 {
            self.extra_depth += 1;
            return;
        }
        if let Some(parent) = self.frames.last_mut() {
            parent.has_children = true;
        }
        let name = e.name();
        let name: &str = name.as_ref();
        let has_attrs = e.attributes_raw().contains('=');
        let parent_kind = self.frames.last().map(|f| f.kind);
        let kind = match (self.frames.len(), parent_kind, name) {
            (0, None, "en-export") => {
                self.en_export_count = self.en_export_count.saturating_add(1);
                if self.en_export_count == 1 {
                    TrackedKind::EnExport
                } else {
                    TrackedKind::Other
                }
            }
            (1, Some(TrackedKind::EnExport), "note") => {
                self.current_note = Some(NoteBuilder::default());
                TrackedKind::Note
            }
            (2, Some(TrackedKind::Note), "title") => TrackedKind::Title,
            (2, Some(TrackedKind::Note), "content") => TrackedKind::Content,
            (2, Some(TrackedKind::Note), "created") => TrackedKind::Created,
            (2, Some(TrackedKind::Note), "updated") => TrackedKind::Updated,
            (2, Some(TrackedKind::Note), "tag") => TrackedKind::Tag,
            (2, Some(TrackedKind::Note), "resource") => {
                if let Some(note) = self.current_note.as_mut() {
                    note.current_resource = Some(ResourceBuilder::default());
                }
                TrackedKind::Resource
            }
            (3, Some(TrackedKind::Resource), "data") => TrackedKind::Data,
            (3, Some(TrackedKind::Resource), "mime") => TrackedKind::Mime,
            (3, Some(TrackedKind::Resource), "resource-attributes") => TrackedKind::ResourceAttrs,
            (4, Some(TrackedKind::ResourceAttrs), "file-name") => TrackedKind::FileName,
            _ => {
                if self.frames.len() >= 5 {
                    self.extra_depth = 1;
                    return;
                }
                TrackedKind::Other
            }
        };
        let mut frame = OpenFrame::new(kind, has_attrs);
        if kind == TrackedKind::Data && self.mode == Mode::Stream {
            frame.data_text = Some(Base64Sink::default());
        }
        self.frames.push(frame);
    }

    fn close(
        &mut self,
        on_stream: &mut dyn FnMut(StreamedEnexNote) -> Result<(), StreamError>,
        on_raw: &mut dyn FnMut(EnexNote),
    ) -> Result<(), StreamError> {
        if self.extra_depth > 0 {
            self.extra_depth -= 1;
            return Ok(());
        }
        let Some(mut frame) = self.frames.pop() else {
            return Ok(());
        };
        frame.flush_text();
        let is_str = frame.is_string();
        match frame.kind {
            TrackedKind::EnExport => self.en_export_is_string = is_str,
            TrackedKind::Note => {
                if let Some(mut note) = self.current_note.take() {
                    note.is_string = is_str;
                    match self.mode {
                        Mode::Prescan => {
                            note.validate_dates()?;
                            self.note_count += 1;
                        }
                        Mode::Stream => {
                            let built = note.finish_streamed()?;
                            self.note_count += 1;
                            on_stream(built)?;
                        }
                        Mode::RawVec => {
                            let built = note.finish_raw()?;
                            self.note_count += 1;
                            on_raw(built);
                        }
                    }
                }
            }
            TrackedKind::Title if self.mode != Mode::Prescan => {
                if let Some(note) = self.current_note.as_mut() {
                    note.title.record(is_str, frame.text, frame.cdata);
                }
            }
            TrackedKind::Content if self.mode != Mode::Prescan => {
                if let Some(note) = self.current_note.as_mut() {
                    note.content.record(is_str, frame.text, frame.cdata);
                }
            }
            TrackedKind::Created => {
                if let Some(note) = self.current_note.as_mut() {
                    note.created.record(is_str, frame.text, frame.cdata);
                }
            }
            TrackedKind::Updated => {
                if let Some(note) = self.current_note.as_mut() {
                    note.updated.record(is_str, frame.text, frame.cdata);
                }
            }
            TrackedKind::Tag if self.mode != Mode::Prescan && is_str => {
                if let Some(note) = self.current_note.as_mut() {
                    note.tags.push(frame.text);
                }
            }
            TrackedKind::Resource => {
                if let Some(note) = self.current_note.as_mut()
                    && let Some(mut res) = note.current_resource.take()
                {
                    res.is_string = is_str;
                    match self.mode {
                        Mode::Prescan => {}
                        Mode::Stream => note.resources_streamed.push(res.finish_streamed()?),
                        Mode::RawVec => note.resources_raw.push(res.finish_raw()),
                    }
                }
            }
            TrackedKind::Data => {
                if let Some(note) = self.current_note.as_mut()
                    && let Some(res) = note.current_resource.as_mut()
                {
                    res.data_count = res.data_count.saturating_add(1);
                    if res.data_count == 1 {
                        match self.mode {
                            Mode::Prescan => {}
                            Mode::Stream => {
                                res.data_text = frame.data_text;
                                res.data_cdata = frame.data_cdata;
                            }
                            Mode::RawVec => {
                                let raw = if is_str || !frame.raw_b64_text.is_empty() {
                                    frame.raw_b64_text
                                } else {
                                    frame.raw_b64_cdata.join(",")
                                };
                                res.raw_base64 =
                                    Some(raw.chars().filter(|c| !c.is_whitespace()).collect());
                            }
                        }
                    } else {
                        res.data_text = None;
                        res.data_cdata = None;
                        res.raw_base64 = None;
                    }
                }
            }
            TrackedKind::Mime if self.mode != Mode::Prescan => {
                if let Some(note) = self.current_note.as_mut()
                    && let Some(res) = note.current_resource.as_mut()
                {
                    res.mime.record(is_str, frame.text, frame.cdata);
                }
            }
            TrackedKind::ResourceAttrs if self.mode != Mode::Prescan => {
                if let Some(note) = self.current_note.as_mut()
                    && let Some(res) = note.current_resource.as_mut()
                {
                    res.attrs_count = res.attrs_count.saturating_add(1);
                    res.attrs_is_string = res.attrs_count == 1 && is_str;
                }
            }
            TrackedKind::FileName if self.mode != Mode::Prescan => {
                if let Some(note) = self.current_note.as_mut()
                    && let Some(res) = note.current_resource.as_mut()
                {
                    res.file_name.record(is_str, frame.text, frame.cdata);
                }
            }
            _ => {}
        }
        Ok(())
    }

    fn push_text(&mut self, text: &str) -> io::Result<()> {
        if self.active_skip_text() {
            return Ok(());
        }
        let Some(top) = self.frames.last_mut() else {
            return Ok(());
        };
        if top.kind == TrackedKind::Data {
            match self.mode {
                Mode::Prescan => {}
                Mode::Stream => {
                    if let Some(sink) = top.data_text.as_mut() {
                        sink.push_bytes(text.as_bytes())?;
                    }
                }
                Mode::RawVec => {
                    let trimmed = js_trim(text);
                    if !trimmed.is_empty() {
                        top.raw_b64_text.push_str(&decode_entities(trimmed));
                    }
                }
            }
        } else {
            top.raw_text.push_str(text);
        }
        Ok(())
    }

    fn push_ref(&mut self, ref_str: &str) -> io::Result<()> {
        if self.active_skip_text() {
            return Ok(());
        }
        let Some(top) = self.frames.last_mut() else {
            return Ok(());
        };
        if top.kind == TrackedKind::Data {
            let decoded = decode_single_ref(ref_str);
            match self.mode {
                Mode::Prescan => {}
                Mode::Stream => {
                    if let Some(sink) = top.data_text.as_mut() {
                        sink.push_bytes(decoded.as_bytes())?;
                    }
                }
                Mode::RawVec => top.raw_b64_text.push_str(&decoded),
            }
        } else {
            top.raw_text.push('&');
            top.raw_text.push_str(ref_str);
            top.raw_text.push(';');
        }
        Ok(())
    }

    fn push_cdata(&mut self, text: &str) -> io::Result<()> {
        self.flush_top_text();
        if self.extra_depth > 0 {
            return Ok(());
        }
        let Some(top) = self.frames.last_mut() else {
            return Ok(());
        };
        top.has_cdata = true;
        if self.mode == Mode::Prescan {
            return Ok(());
        }
        match top.kind {
            TrackedKind::Content => top.cdata.push(text.to_owned()),
            TrackedKind::Data => match self.mode {
                Mode::Stream => {
                    top.data_cdata
                        .get_or_insert_with(Base64Sink::default)
                        .push_bytes(text.as_bytes())?;
                }
                Mode::RawVec => top.raw_b64_cdata.push(text.to_owned()),
                Mode::Prescan => {}
            },
            _ => {}
        }
        Ok(())
    }
}

/// Streams raw text bytes directly from `BufRead` up to the next `<` or `&`, avoiding
/// buffering multi-megabyte `<data>` base64 payloads inside `quick-xml`'s event buffer.
fn stream_direct_text<R: BufRead>(
    reader: &mut Reader<R>,
    state: &mut ParserState,
) -> io::Result<()> {
    let inner = reader.get_mut();
    loop {
        let buf = inner.fill_buf()?;
        if buf.is_empty() {
            return Ok(());
        }
        let stop = if state.mode == Mode::Prescan {
            memchr::memchr(b'<', buf)
        } else {
            memchr::memchr2(b'<', b'&', buf)
        };
        let take = stop.unwrap_or(buf.len());
        // A bare `&` inside `<data>` without a closing `;` within 7 bytes cannot be a
        // standard XML entity; consume it directly so `quick-xml` never buffers megabytes of
        // base64 text after a dangling `&`.
        let skip_dangling_amp = state.mode == Mode::Stream
            && stop.is_some_and(|idx| {
                buf[idx] == b'&'
                    && buf.len().saturating_sub(idx) >= 8
                    && !buf[idx + 1..idx + 8].contains(&b';')
            });
        let consume = if skip_dangling_amp { take + 1 } else { take };
        if consume > 0 {
            if state.mode == Mode::Stream
                && let Some(top) = state.frames.last_mut()
                && let Some(sink) = top.data_text.as_mut()
            {
                sink.push_bytes(&buf[..consume])?;
            }
            inner.consume(consume);
        }
        if stop.is_some() && !skip_dangling_amp {
            return Ok(());
        }
    }
}

fn drive<R: BufRead>(
    input: R,
    mode: Mode,
    cancel: Option<&CancellationToken>,
    on_stream: &mut dyn FnMut(StreamedEnexNote) -> Result<(), StreamError>,
    on_raw: &mut dyn FnMut(EnexNote),
) -> Result<usize, StreamError> {
    let mut reader = Reader::from_reader(input);
    {
        let cfg = reader.config_mut();
        cfg.check_end_names = false;
        cfg.check_comments = false;
        cfg.expand_empty_elements = false;
        cfg.allow_dangling_amp = true;
    }
    let mut state = ParserState::new(mode);
    let mut buf = Vec::with_capacity(4096);
    loop {
        if cancel.is_some_and(CancellationToken::is_cancelled) {
            return Err(StreamError::Cancelled);
        }
        if (state.active_data_stream() && mode == Mode::Stream)
            || (mode == Mode::Prescan && state.active_skip_text())
        {
            stream_direct_text(&mut reader, &mut state)?;
        }
        buf.clear();
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) => state.open(&e),
            Ok(Event::Empty(e)) => {
                state.open(&e);
                state.close(on_stream, on_raw)?;
            }
            Ok(Event::End(_)) => state.close(on_stream, on_raw)?,
            Ok(Event::Text(t)) => state.push_text(t.as_ref())?,
            Ok(Event::GeneralRef(r)) => state.push_ref(r.as_ref())?,
            Ok(Event::CData(c)) => state.push_cdata(c.as_ref())?,
            Ok(Event::Comment(_) | Event::Decl(_) | Event::PI(_) | Event::DocType(_)) => {
                state.flush_top_text();
            }
            Ok(Event::Eof) => break,
            Err(quick_xml::Error::Io(err)) => {
                return Err(StreamError::Io(io::Error::new(err.kind(), err.to_string())));
            }
            Err(_) => break,
        }
    }
    state.extra_depth = 0;
    while !state.frames.is_empty() {
        state.close(on_stream, on_raw)?;
    }
    if state.en_export_count == 1 && !state.en_export_is_string {
        Ok(state.note_count)
    } else {
        Ok(0)
    }
}

/// Fast pre-scan over an already-opened reader: validates file cap, root `<en-export>`, and
/// every note's `<created>`/`<updated>` dates without allocating note bodies or base64 resources.
pub fn prescan_enex_reader<R: Read>(
    input: R,
    cap: u64,
    cancel: &CancellationToken,
) -> Result<usize, StreamError> {
    let reader = wrap_capped_lossy(input, cap);
    drive(
        reader,
        Mode::Prescan,
        Some(cancel),
        &mut |_| Ok(()),
        &mut |_| {},
    )
}

/// Streams `<note>` elements one at a time from an already-opened reader, decoding
/// `<resource><data>` base64 payloads directly to inline buffers or auto-cleaned temp files.
pub fn stream_enex_reader<R: Read>(
    input: R,
    cap: u64,
    cancel: &CancellationToken,
    mut on_note: impl FnMut(StreamedEnexNote) -> Result<(), StreamError>,
) -> Result<(), StreamError> {
    let reader = wrap_capped_lossy(input, cap);
    drive(
        reader,
        Mode::Stream,
        Some(cancel),
        &mut on_note,
        &mut |_| {},
    )?;
    Ok(())
}

/// Streams `<note>` elements one at a time from `path`, decoding `<resource><data>` base64
/// payloads directly to inline buffers or auto-cleaned temp files.
pub fn stream_enex_file(
    path: &Path,
    cap: u64,
    cancel: &CancellationToken,
    on_note: impl FnMut(StreamedEnexNote) -> Result<(), StreamError>,
) -> Result<(), StreamError> {
    let file = open_enex_file(path, cap)?;
    stream_enex_reader(file, cap, cancel, on_note)
}

/// In-memory `parse_enex` over `&str` backed by the same streaming scanner.
pub(super) fn parse_enex_str(xml: &str) -> Result<Vec<EnexNote>, EnexError> {
    let reader = BufReader::with_capacity(
        BUF_CAPACITY,
        CappedReader {
            inner: Cursor::new(xml.as_bytes()),
            cap: u64::MAX,
            read: 0,
            count_steps: true,
        },
    );
    let mut notes = Vec::new();
    match drive(reader, Mode::RawVec, None, &mut |_| Ok(()), &mut |note| {
        notes.push(note);
    }) {
        Ok(0) => Ok(Vec::new()),
        Ok(_) => Ok(notes),
        Err(StreamError::Enex(err)) => Err(err),
        Err(StreamError::Io(_) | StreamError::Cancelled) => Ok(Vec::new()),
    }
}
