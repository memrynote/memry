//! Sidecar marker lines (`shared/src/block-markers.ts` `parseSidecarMarkerLine`):
//! a whole line that sets props on the block after it. The seed builds the two
//! that set a block's own props, the colours (`<!-- colors:{…} -->`,
//! `shared/src/block-colors.ts` `BLOCK_COLORS_LINE_REGEX`) and the text
//! alignment (`<!-- align:… -->`, `BLOCK_ALIGN_LINE_REGEX`), the three table
//! markers ([`super::table_sidecars`]) and the link card
//! (`<!-- link-card:{…} -->`, [`super::link_cards`]), which sets a wiki link's
//! display.

use serde_json::Value;

use super::link_cards::{self, Display};
use super::table_sidecars::TablePatch;
use super::{SeedBlock, Unsupported};

/// The props marker lines set on one block. `None` keeps the block type's
/// default, and a block type that declares no such prop drops it, as
/// ProseMirror drops an attribute its node does not declare.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SeedStyle {
    pub text_color: Option<String>,
    pub background_color: Option<String>,
    pub text_alignment: Option<String>,
}

impl SeedStyle {
    /// `{ ...block.props, ...patch }`: each prop `patch` sets wins.
    pub(super) fn merge(&mut self, patch: SeedStyle) {
        for (prop, set) in [
            (&mut self.text_color, patch.text_color),
            (&mut self.background_color, patch.background_color),
            (&mut self.text_alignment, patch.text_alignment),
        ] {
            if set.is_some() {
                *prop = set;
            }
        }
    }

    /// The value the block's prop `name` takes, when a marker set it.
    pub(super) fn prop(&self, name: &str) -> Option<&str> {
        match name {
            "textColor" => self.text_color.as_deref(),
            "backgroundColor" => self.background_color.as_deref(),
            "textAlignment" => self.text_alignment.as_deref(),
            _ => None,
        }
    }
}

/// What one marker line does to the block after it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Patch {
    /// The block's own colours or alignment.
    Style(SeedStyle),
    /// A table's cell colours, cell alignments or column widths.
    Table(TablePatch),
    /// The display of the wiki link that is the whole paragraph.
    LinkCard(Display),
}

impl Patch {
    /// The patch `trimmed` reads as, or `None` when it is no marker this seed
    /// builds: the line then stays a line of its block.
    pub(super) fn of_line(trimmed: &str) -> Option<Patch> {
        block_align(trimmed)
            .or_else(|| block_colors(trimmed))
            .map(Patch::Style)
            .or_else(|| TablePatch::of_line(trimmed).map(Patch::Table))
            .or_else(|| link_cards::marker(trimmed).map(Patch::LinkCard))
    }

    /// Sets the patch on `block`. `Err` when this port cannot decide what
    /// desktop makes of it on that block; the marker lines then stay literal.
    pub(super) fn apply(self, block: &mut SeedBlock) -> Result<(), Unsupported> {
        match self {
            Patch::Style(style) => block.style.merge(style),
            Patch::Table(patch) => return patch.apply(block),
            Patch::LinkCard(display) => link_cards::apply(&display, block),
        }
        Ok(())
    }
}

/// `BLOCK_ALIGN_LINE_REGEX`: the alignment a `<!-- align:… -->` line sets.
fn block_align(trimmed: &str) -> Option<SeedStyle> {
    let alignment = trimmed.strip_prefix("<!-- align:")?.strip_suffix(" -->")?;
    matches!(alignment, "center" | "right" | "justify").then(|| SeedStyle {
        text_alignment: Some(alignment.to_owned()),
        ..SeedStyle::default()
    })
}

/// `BLOCK_COLORS_LINE_REGEX` and `parseBlockColorsMarker`: the colours a
/// `<!-- colors:{…} -->` line sets. A JSON object holding anything but string
/// `textColor` and `backgroundColor` values is `None`: desktop spreads the
/// whole object into the props, and this port does not decide what the editor
/// makes of another key or value.
pub(super) fn block_colors(trimmed: &str) -> Option<SeedStyle> {
    let json = trimmed.strip_prefix("<!-- colors:")?.strip_suffix(" -->")?;
    // `(\{[^}]*\})`: one object holding no other `}`.
    if !json.starts_with('{') || json.find('}') != Some(json.len() - 1) {
        return None;
    }
    let Ok(Value::Object(colors)) = serde_json::from_str::<Value>(json) else {
        return None;
    };
    colors_of(colors)
}

/// The colours of one marker object: string `textColor` and `backgroundColor`
/// values only. `None` for anything else, which this port does not decide.
pub(super) fn colors_of(colors: serde_json::Map<String, Value>) -> Option<SeedStyle> {
    let mut style = SeedStyle::default();
    for (key, value) in colors {
        let Value::String(value) = value else {
            return None;
        };
        match key.as_str() {
            "textColor" => style.text_color = Some(value),
            "backgroundColor" => style.background_color = Some(value),
            _ => return None,
        }
    }
    Some(style)
}
