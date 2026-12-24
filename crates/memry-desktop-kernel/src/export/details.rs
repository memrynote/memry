use std::fmt::Write;

use chrono::NaiveDate;
use memry_core::domain::property_values::property_type;
use memry_core::markdown::frontmatter::json_to_yaml;
use memry_core::markdown::shared::critic_markup::{CriticMarkupKind, CriticMarkupMark};
use serde_json::{Map, Value};

use super::{escape_html, header::format_date};
use crate::vault::properties_file::{Definitions, PropertyKind};

pub(super) fn properties(values: &Map<String, Value>, definitions: &Definitions) -> String {
    let mut rows = String::new();
    for (key, value) in values {
        let kind = definitions.get(key).map(|definition| &definition.kind);
        let resolved = property_type(key, &json_to_yaml(value), kind.map(PropertyKind::type_name));
        let values = match value {
            Value::Array(items) => items.as_slice(),
            _ => std::slice::from_ref(value),
        };
        let cells = values
            .iter()
            .filter(|v| !v.is_null() && v.as_str() != Some(""))
            .map(|v| property_value(v, kind, &resolved))
            .collect::<Vec<_>>()
            .join(" ");
        let name = escape_html(key);
        let cells = if cells.is_empty() { "—" } else { &cells };
        write!(
            rows,
            r#"<div><dt dir="auto">{name}</dt><dd dir="auto">{cells}</dd></div>"#
        )
        .unwrap();
    }
    if rows.is_empty() {
        return rows;
    }
    format!(r#"<dl class="properties">{rows}</dl>"#)
}

fn property_value(value: &Value, kind: Option<&PropertyKind>, resolved: &str) -> String {
    if let Some(checked) = value.as_bool() {
        return if checked { "☑" } else { "☐" }.into();
    }
    let Some(raw) = value.as_str() else {
        return escape_html(&value.to_string());
    };
    let label = escape_html(raw);
    let option = match kind {
        Some(PropertyKind::Select(options) | PropertyKind::Multiselect(options)) => {
            options.iter().find(|o| o.value == raw)
        }
        Some(PropertyKind::Status(categories)) => {
            [&categories.todo, &categories.in_progress, &categories.done]
                .into_iter()
                .flat_map(|c| &c.options)
                .find(|o| o.value == raw)
        }
        _ if resolved == "date" => {
            let day = raw.split_once('T').map_or(raw, |(date, _)| date);
            return NaiveDate::parse_from_str(day, "%Y-%m-%d")
                .map(format_date)
                .unwrap_or(label);
        }
        _ if resolved == "url" && (raw.starts_with("https://") || raw.starts_with("http://")) => {
            return format!(r#"<a href="{label}">{label}</a>"#);
        }
        _ => return label,
    };
    let color = option
        .map(|o| option_color(&o.color))
        .filter(|c| {
            c.strip_prefix('#').is_some_and(|hex| {
                matches!(hex.len(), 3 | 6) && hex.bytes().all(|b| b.is_ascii_hexdigit())
            })
        })
        .unwrap_or("#64748b");
    format!(r#"<span class="choice" style="--accent:{color}">{label}</span>"#)
}

// TAG_COLORS in packages/contracts/src/tag-colors.ts. The vault stores palette names or hex.
fn option_color(color: &str) -> &str {
    match color {
        "rose" => "#E07888",
        "coral" => "#D8846C",
        "tangerine" => "#CC9456",
        "amber" => "#C4A44E",
        "lemon" => "#B8B44C",
        "sage" => "#7CB86C",
        "emerald" => "#50B888",
        "mint" => "#4CC0AC",
        "teal" => "#4AB8BE",
        "cyan" => "#52AACC",
        "sky" => "#64A0D8",
        "cobalt" => "#748CE0",
        "indigo" => "#8A7CD6",
        "violet" => "#A470D0",
        "plum" => "#C06CB0",
        "magenta" => "#D46C96",
        "slate" => "#8494A8",
        "sand" => "#ADA088",
        "stone" => "#949490",
        "mauve" => "#A494AA",
        other => other,
    }
}

pub(super) fn comments(marks: &[CriticMarkupMark]) -> String {
    let mut items = String::new();
    for mark in marks.iter().filter(|m| m.kind == CriticMarkupKind::Comment) {
        items.push_str("<li>");
        if !mark.visible_text.is_empty() {
            write!(
                items,
                r#"<q dir="auto">{}</q>"#,
                escape_html(&mark.visible_text)
            )
            .unwrap();
        }
        if let Some(body) = &mark.body {
            write!(items, r#"<div dir="auto">{}</div>"#, escape_html(body)).unwrap();
        }
        for file in mark.attachments.iter().flatten() {
            write!(
                items,
                r#"<small dir="auto">{}</small>"#,
                escape_html(&file.name)
            )
            .unwrap();
        }
        items.push_str("</li>");
    }
    if items.is_empty() {
        return items;
    }
    format!(r#"<section class="comments"><h2>Comments</h2><ol>{items}</ol></section>"#)
}
