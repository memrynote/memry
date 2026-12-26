//! A suggestion belongs to a visible array item, not to its reusable Markdown id.
use super::COMMENTS_ROOT;
use crate::crdt::{
    BODY_FRAGMENT,
    utf16::{Utf16Copy, detach},
};
use std::collections::HashMap;
use yrs::branch::{Branch, BranchID};
use yrs::types::text::YChange;
use yrs::{
    Any, Array, Assoc, ClientID, ID, IndexedSequence, Map, Out, ReadTxn, StickyIndex, Text,
    Transact, XmlFragment, XmlOut, XmlTextRef,
};

type Fields = HashMap<String, Any>;

/// JSON normalization omits undefined fields. An invalid endpoint must not
/// turn a suggestion into an unanchored legacy record.
pub(crate) fn has_endpoint<T: ReadTxn>(value: &Out, txn: &T) -> bool {
    match value {
        Out::Any(Any::Map(fields)) => {
            fields.contains_key("anchorStart") || fields.contains_key("anchorEnd")
        }
        Out::YMap(map) => {
            map.contains_key(txn, "anchorStart") || map.contains_key(txn, "anchorEnd")
        }
        _ => false,
    }
}

fn fields(value: &Any) -> Option<&Fields> {
    match value {
        Any::Map(map) => Some(map),
        _ => None,
    }
}

fn id(value: &Any) -> Option<ID> {
    let map = fields(value)?;
    let (Any::Number(client), Any::Number(clock)) = (map.get("client")?, map.get("clock")?) else {
        return None;
    };
    if !(0.0..=9_007_199_254_740_991.0).contains(client)
        || client.fract() != 0.0
        || !(0.0..=f64::from(u32::MAX)).contains(clock)
        || clock.fract() != 0.0
    {
        return None;
    }
    Some(ID::new(ClientID::new(*client as u64), *clock as u32))
}

struct Pair {
    owner: ID,
    first: ID,
    last: ID,
}

impl Pair {
    fn parse(map: &Fields) -> Option<Self> {
        let start = fields(map.get("anchorStart")?)?;
        let end = fields(map.get("anchorEnd")?)?;
        let owner = id(start.get("type")?)?;
        if start.contains_key("tname")
            || end.contains_key("tname")
            || start.get("assoc") != Some(&Any::Number(0.0))
            || end.get("assoc") != Some(&Any::Number(-1.0))
            || owner != id(end.get("type")?)?
        {
            return None;
        }
        Some(Self {
            owner,
            first: id(start.get("item")?)?,
            last: id(end.get("item")?)?,
        })
    }

    fn effective<T: ReadTxn>(txn: &T, slot: u32) -> Option<Self> {
        let array = txn.get_array(COMMENTS_ROOT)?;
        let Out::Any(Any::Map(mark)) = array.get(txn, slot)? else {
            return None;
        };
        let inline = Self::parse(&mark)?;
        let Some(remaps) = txn.get_map("criticMarkupUndoAnchors") else {
            return Some(inline);
        };
        let key = generation(txn, slot)?;
        match remaps.get(txn, &key) {
            None => Some(inline),
            Some(Out::Any(Any::Map(winner))) => Self::parse(&winner),
            _ => None,
        }
    }
}

pub(crate) fn generation<T: ReadTxn>(txn: &T, slot: u32) -> Option<String> {
    // sticky_index includes the clock offset inside a packed array item.
    let position = txn
        .get_array(COMMENTS_ROOT)?
        .sticky_index(txn, slot, Assoc::After)?;
    let id = position.id()?;
    Some(format!("{}:{}", id.client.get(), id.clock))
}

struct Run {
    text: XmlTextRef,
    from: u32,
    to: u32,
    base: u32,
    #[cfg(feature = "markdown")]
    attributes: Option<Box<yrs::types::Attrs>>,
}

pub(crate) struct Layout {
    snapshot: Utf16Copy,
    runs: Vec<Run>,
    rendered: String,
}

pub(crate) struct Range {
    pub start: u32,
    pub end: u32,
    pub visible: String,
}

impl Layout {
    pub fn read<T: ReadTxn>(txn: &T) -> Option<Self> {
        // The wire copy has no replica-local redone links and counts clocks in UTF-16.
        let snapshot = detach(txn)?;
        let txn = snapshot.transact();
        let fragment = txn.get_xml_fragment(BODY_FRAGMENT)?;
        let mut runs = Vec::new();
        let mut rendered = String::new();
        let mut base = 0;
        for node in fragment.successors(&txn) {
            let XmlOut::Text(text) = node else { continue };
            if !runs.is_empty() {
                rendered.push_str("\n\n");
                base += 2;
            }
            let mut from = 0;
            for chunk in text.diff(&txn, YChange::identity) {
                let Out::Any(Any::String(s)) = chunk.insert else {
                    return None;
                };
                let style = chunk
                    .attributes
                    .as_ref()
                    .filter(|attrs| attrs.len() == 1)
                    .and_then(|attrs| attrs.keys().next())
                    .map(|key| key.as_ref());
                let token = match style {
                    Some("bold") => "**",
                    Some("italic") => "*",
                    Some("strike") => "~~",
                    Some("code") => "`",
                    _ => "",
                };
                let width = s.encode_utf16().count() as u32;
                let to = from + width;
                rendered.push_str(token);
                rendered.push_str(&s);
                rendered.push_str(token);
                runs.push(Run {
                    text: text.clone(),
                    from,
                    to,
                    base: base + token.len() as u32,
                    #[cfg(feature = "markdown")]
                    attributes: chunk.attributes,
                });
                base += width + 2 * token.len() as u32;
                from = to;
            }
        }
        drop(txn);
        Some(Self {
            snapshot,
            runs,
            rendered,
        })
    }

    #[cfg(feature = "markdown")]
    pub fn intact_shift(&self, plain: &str) -> Option<i64> {
        let needle = self.rendered.strip_suffix('\n').unwrap_or(&self.rendered);
        let start = plain.find(needle)?;
        if needle.is_empty() || plain.rfind(needle)? != start {
            return None;
        }
        i64::try_from(plain[..start].encode_utf16().count()).ok()
    }

    #[cfg(feature = "markdown")]
    pub fn matches(&self, plain: &str) -> bool {
        plain == self.rendered || plain.strip_suffix('\n') == Some(&self.rendered)
    }

    #[cfg(feature = "markdown")]
    pub fn for_markdown<T: ReadTxn>(
        txn: &T,
        plain: &str,
        env: &crate::markdown::convert::Env,
    ) -> Option<Self> {
        let mut layout = Self::read(txn)?;
        if layout.matches(plain) {
            return Some(layout);
        }
        // Block syntax is emitted by the serializer, not stored in the text.
        // Recover run boundaries on a disposable copy and prove every slice.
        let copy = Self::read(txn)?;
        let mut allocate = crate::markdown::shared::writing_tools::create_sentinel_allocator(
            &format!("{plain}{}", layout.rendered),
        );
        let tokens: Vec<_> = (0..copy.runs.len())
            .map(|_| allocate())
            .collect::<Option<_>>()?;
        {
            let mut write = copy.snapshot.transact_mut();
            for (run, token) in copy.runs.into_iter().zip(&tokens).rev() {
                run.text.insert_with_attributes(
                    &mut write,
                    run.from,
                    &token.to_string(),
                    *run.attributes.unwrap_or_default(),
                );
            }
        }
        let rendered = crate::markdown::convert::canonical::serialize_canonical(
            &copy.snapshot.transact(),
            BODY_FRAGMENT,
            env,
            None,
        )?;
        let mut stripped = String::new();
        let mut offset = 0;
        let mut offsets = Vec::new();
        for ch in rendered.chars() {
            if tokens.get(offsets.len()) == Some(&ch) {
                offsets.push(offset);
            } else {
                stripped.push(ch);
                offset += ch.len_utf16() as u32;
            }
        }
        if offsets.len() != layout.runs.len()
            || (plain != stripped && plain.strip_suffix('\n') != Some(&stripped))
        {
            return None;
        }
        let source: Vec<_> = layout.rendered.encode_utf16().collect();
        let target: Vec<_> = plain.encode_utf16().collect();
        for (run, base) in layout.runs.iter_mut().zip(offsets) {
            let width = (run.to - run.from) as usize;
            let at = base as usize;
            let old = run.base as usize;
            if target.get(at..at + width)? != source.get(old..old + width)? {
                return None;
            }
            run.base = base;
        }
        layout.rendered = plain.to_owned();
        Some(layout)
    }

    #[cfg(feature = "markdown")]
    pub fn bind(
        &self,
        start: u32,
        end: u32,
        visible: &str,
    ) -> Option<(serde_json::Value, serde_json::Value)> {
        if start >= end
            || !self
                .rendered
                .encode_utf16()
                .skip(start as usize)
                .take((end - start) as usize)
                .eq(visible.encode_utf16())
        {
            return None;
        }
        let run = self
            .runs
            .iter()
            .find(|r| start >= r.base && end <= r.base + (r.to - r.from))?;
        let txn = self.snapshot.transact();
        let BranchID::Nested(owner) = AsRef::<Branch>::as_ref(&run.text).id() else {
            return None;
        };
        let endpoint = |at: u32, assoc: Assoc| {
            let sticky = run
                .text
                .sticky_index(&txn, run.from + (at - run.base), assoc)?;
            let item = sticky.id()?;
            Some(
                serde_json::json!({"type":{"client":owner.client.get(),"clock":owner.clock},
                "item":{"client":item.client.get(),"clock":item.clock},"assoc":if assoc==Assoc::After{0}else{-1}}),
            )
        };
        Some((
            endpoint(start, Assoc::After)?,
            endpoint(end, Assoc::Before)?,
        ))
    }

    pub fn resolve(&self, slot: u32) -> Option<Range> {
        let txn = self.snapshot.transact();
        let pair = Pair::effective(&txn, slot)?;
        let endpoint = |item, assoc| {
            let offset = StickyIndex::from_id(item, assoc).get_offset(&txn)?;
            let branch: &Branch = &offset.branch;
            if branch.id() != BranchID::Nested(pair.owner) {
                return None;
            }
            // A tombstone also resolves to a gap. Only a live item round-trips.
            let current = StickyIndex::at(&txn, offset.branch, offset.index, assoc)?;
            (current.id() == Some(&item)).then_some(offset.index)
        };
        let first = endpoint(pair.first, Assoc::After)?;
        let last = endpoint(pair.last, Assoc::Before)?;
        if first >= last {
            return None;
        }
        let run = self.runs.iter().find(|run| {
            AsRef::<Branch>::as_ref(&run.text).id() == BranchID::Nested(pair.owner)
                && first >= run.from
                && last <= run.to
        })?;
        let start = run.base + (first - run.from);
        let end = start + (last - first);
        let units: Vec<_> = self
            .rendered
            .encode_utf16()
            .skip(start as usize)
            .take((end - start) as usize)
            .collect();
        Some(Range {
            start,
            end,
            visible: String::from_utf16(&units).ok()?,
        })
    }
}
