//! Port of `dist/removals/hidden.js`: elements hidden by an inline style or a utility class.
//!
//! Defuddle also asks `getComputedStyle` in a real browser. linkedom is never a browser
//! (`window` is undefined), so that branch is not reachable and is not ported.

use std::sync::LazyLock;

use regex::Regex;

use crate::web::extract::dom::{Document, NodeId};
use crate::web::extract::error::ExtractError;
use crate::web::extract::utils::dom::has_responsive_show_class;
use crate::web::extract::utils::js::{WS, is_js_whitespace};

/// `hiddenStylePattern`.
static HIDDEN_STYLE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        "(?:^|;{WS}*)(?:(?i-u:display){WS}*:{WS}*(?i-u:none)|(?i-u:visibility){WS}*:{WS}*(?i-u:hidden)|(?i-u:opacity){WS}*:{WS}*0)(?:{WS}*;|{WS}*$)"
    ))
    .expect("static pattern")
});

/// `removeHiddenElements(doc)`.
pub fn remove_hidden_elements(doc: &mut Document, root: NodeId) -> Result<(), ExtractError> {
    let mut to_remove: Vec<NodeId> = Vec::new();
    for element in doc.query_selector_all(root, "*")? {
        let mut is_hidden = doc
            .get_attribute(element, "style")
            .is_some_and(|style| !style.is_empty() && HIDDEN_STYLE.is_match(&style));
        if !is_hidden
            && let Some(class_name) = doc.get_attribute(element, "class")
            && !class_name.is_empty()
            && !has_responsive_show_class(&class_name)
        {
            is_hidden = class_name.split(is_js_whitespace).any(|token| {
                // Tailwind arbitrary variants contain "[" and are conditional, not unconditional.
                let exact = token == "hidden" || token == "invisible";
                let variant = !token.contains('[')
                    && (token.ends_with(":hidden") || token.ends_with(":invisible"));
                exact || variant
            });
        }
        if !is_hidden {
            continue;
        }
        // Wikipedia wraps MathML in display:none spans; math extraction needs them.
        if doc.tag_name(element).as_deref() == Some("MATH")
            || doc
                .query_selector(element, "math, [data-mathml], .katex-mathml")?
                .is_some()
        {
            continue;
        }
        to_remove.push(element);
    }
    for element in to_remove {
        doc.remove(element);
    }
    Ok(())
}
