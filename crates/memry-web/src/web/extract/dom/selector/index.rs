//! Dispatch index for `Compiled::Or` selector lists.
//!
//! Large comma-separated selectors (`EXACT_SELECTORS_JOINED`, `BLOCK_ELEMENTS_SELECTOR`,
//! `FOOTNOTE_*`, etc.) contain dozens to hundreds of branches. Testing every branch linearly
//! against every element in a large DOM turns each query into `O(elements * branches)`.
//!
//! Every branch is evaluated right-to-left starting at its subject compound (all steps after the
//! rightmost combinator). Each branch is placed in the most selective bucket that is a necessary
//! condition for its subject compound to match, so `matches` only evaluates branches whose
//! necessary condition holds on `element`.

use std::collections::HashMap;

use super::attrs::AttrRule;
use super::compile::Step;
use crate::web::extract::dom::node::NodeId;
use crate::web::extract::dom::tree::Document;
use crate::web::extract::utils::js::is_js_whitespace;

#[derive(Debug)]
pub(super) struct OrIndex {
    by_id: HashMap<String, Vec<usize>>,
    by_class: HashMap<String, Vec<usize>>,
    by_attr: HashMap<String, Vec<usize>>,
    by_tag: HashMap<String, Vec<usize>>,
    always: Vec<usize>,
}

fn is_combinator(step: &Step) -> bool {
    matches!(
        step,
        Step::Descendant { .. }
            | Step::FlexibleDescendant
            | Step::Parent
            | Step::Child
            | Step::Sibling
            | Step::Adjacent
    )
}

impl OrIndex {
    pub(super) fn build(chains: &[Vec<Step>]) -> Self {
        let mut by_id: HashMap<String, Vec<usize>> = HashMap::new();
        let mut by_class: HashMap<String, Vec<usize>> = HashMap::new();
        let mut by_attr: HashMap<String, Vec<usize>> = HashMap::new();
        let mut by_tag: HashMap<String, Vec<usize>> = HashMap::new();
        let mut always: Vec<usize> = Vec::new();

        for (idx, chain) in chains.iter().enumerate() {
            let mut id_key: Option<&str> = None;
            let mut class_key: Option<&str> = None;
            let mut rare_attr: Option<&str> = None;
            let mut tag_key: Option<&str> = None;
            let mut common_attr: Option<&str> = None;

            for step in chain.iter().rev() {
                if is_combinator(step) {
                    break;
                }
                match step {
                    Step::Attr { name, rule } if name == "id" => {
                        if let AttrRule::Equals { value, ic: false } = rule {
                            id_key.get_or_insert(value.as_str());
                        } else if !matches!(rule, AttrRule::Not { .. }) {
                            rare_attr.get_or_insert(name.as_str());
                        }
                    }
                    Step::Attr { name, rule } if name == "class" => {
                        if let AttrRule::Element { value, ic: false } = rule
                            && !value.is_empty()
                        {
                            class_key.get_or_insert(value.as_str());
                        } else if matches!(rule, AttrRule::Exists)
                            || (!matches!(rule, AttrRule::Not { .. }) && !rule.test(Some("")))
                        {
                            common_attr.get_or_insert(name.as_str());
                        }
                    }
                    Step::Attr { name, rule } => {
                        if !matches!(rule, AttrRule::Not { .. }) {
                            if name == "style" {
                                common_attr.get_or_insert(name.as_str());
                            } else {
                                rare_attr.get_or_insert(name.as_str());
                            }
                        }
                    }
                    Step::Tag(tag) => {
                        tag_key.get_or_insert(tag.as_str());
                    }
                    _ => {}
                }
            }

            if let Some(id) = id_key {
                by_id.entry(id.to_string()).or_default().push(idx);
            } else if let Some(cls) = class_key {
                by_class.entry(cls.to_string()).or_default().push(idx);
            } else if let Some(attr) = rare_attr {
                by_attr.entry(attr.to_string()).or_default().push(idx);
            } else if let Some(tag) = tag_key {
                by_tag.entry(tag.to_string()).or_default().push(idx);
            } else if let Some(attr) = common_attr {
                by_attr.entry(attr.to_string()).or_default().push(idx);
            } else {
                always.push(idx);
            }
        }

        Self {
            by_id,
            by_class,
            by_attr,
            by_tag,
            always,
        }
    }

    pub(super) fn any_match(
        &self,
        doc: &Document,
        element: NodeId,
        mut test: impl FnMut(usize) -> bool,
    ) -> bool {
        if !self.by_tag.is_empty()
            && let Some(local) = doc.local_name(element)
        {
            let bucket = if local.bytes().all(|b| b < 0x80 && !b.is_ascii_uppercase()) {
                self.by_tag.get(local)
            } else {
                let lowered = local.to_lowercase();
                self.by_tag.get(lowered.as_str())
            };
            if let Some(indices) = bucket
                && indices.iter().any(|&i| test(i))
            {
                return true;
            }
        }

        let attrs = doc.attributes(element);
        if !attrs.is_empty()
            && (!self.by_id.is_empty() || !self.by_class.is_empty() || !self.by_attr.is_empty())
        {
            for attr in attrs {
                if !self.by_id.is_empty()
                    && attr.name == "id"
                    && let Some(indices) = self.by_id.get(attr.value.as_str())
                    && indices.iter().any(|&i| test(i))
                {
                    return true;
                }
                if !self.by_class.is_empty() && attr.name == "class" {
                    for token in attr.value.split(is_js_whitespace).filter(|t| !t.is_empty()) {
                        if let Some(indices) = self.by_class.get(token)
                            && indices.iter().any(|&i| test(i))
                        {
                            return true;
                        }
                    }
                }
                if !self.by_attr.is_empty()
                    && let Some(indices) = self.by_attr.get(attr.name.as_str())
                    && indices.iter().any(|&i| test(i))
                {
                    return true;
                }
            }
        }

        self.always.iter().any(|&i| test(i))
    }
}
