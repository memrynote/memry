//! Port of `normalizeDateMentions`
//! (`packages/editor-schema/src/inline/date-mention-normalize.ts`): `((date:…))`
//! text turned back into `dateMention` nodes, through the traversal every
//! inline token kind shares ([`super::inline_token_promote`]). A token the
//! strict parse refuses is salvaged to a plain date (#1845); one with no usable
//! date stays text. The payload rule is the core's
//! ([`crate::crdt::inline_tokens::date::fate`]); a payload it cannot decide
//! (a lone surrogate escape, a date only V8's legacy parser may read) stays
//! text, the conservative reading.

use std::sync::LazyLock;

use regex::Regex;
use serde_json::{Value as Json, json};

use crate::crdt::inline_tokens::date::fate;
use crate::crdt::inline_tokens::{Fate, InlineToken};
use crate::markdown::schema::inline_token_promote::{Promoter, promote_inline_tokens};

/// `DATE_MENTION_TOKEN_REGEX`.
static DATE_MENTION_TOKEN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\(\(date:([A-Za-z0-9,;_\\-]+)\)\)").expect("static pattern"));

/// Each `((date:…))` in `text` whose payload makes a date, as its node
/// (`createDateMentionContent`).
fn date_mention_nodes(text: &str) -> Vec<(usize, usize, Json)> {
    DATE_MENTION_TOKEN
        .captures_iter(text)
        .filter_map(|caps| {
            let full = caps.get(0).expect("whole match");
            let Fate::Node(InlineToken::Date(date)) = fate(&caps[1]) else {
                return None;
            };
            let node = json!({
                "type": "dateMention",
                "props": {
                    "anchorId": date.anchor_id,
                    "dateISO": date.date_iso,
                    "hasTime": date.has_time,
                    "dateFormat": date.date_format,
                    "remind": date.remind,
                    "timeFormat": date.time_format,
                },
            });
            Some((full.start(), full.end(), node))
        })
        .collect()
}

/// `normalizeDateMentions(blocks)`, in place.
pub fn normalize_date_mentions(blocks: &mut [Json]) {
    promote_inline_tokens(
        &Promoter::Mention {
            marker: "((date:",
            nodes: date_mention_nodes,
        },
        blocks,
    );
}
