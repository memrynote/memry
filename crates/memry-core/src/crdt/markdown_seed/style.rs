//! Standalone colour and alignment markers used by the seed and toggle reader.

use serde_json::Value;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(super) struct SeedStyle {
    text_color: Option<String>,
    background_color: Option<String>,
    text_alignment: Option<String>,
}

impl SeedStyle {
    pub(super) fn from_line(line: &str) -> Option<Self> {
        if let Some(alignment @ ("center" | "right" | "justify")) = line
            .strip_prefix("<!-- align:")
            .and_then(|value| value.strip_suffix(" -->"))
        {
            return Some(Self {
                text_alignment: Some(alignment.to_owned()),
                ..Self::default()
            });
        }
        Self::colors_from_line(line)
    }

    pub(super) fn colors_from_line(line: &str) -> Option<Self> {
        let json = line.strip_prefix("<!-- colors:")?.strip_suffix(" -->")?;
        if !json.starts_with('{') || json.find('}') != Some(json.len() - 1) {
            return None;
        }
        let Value::Object(colors) = serde_json::from_str(json).ok()? else {
            return None;
        };
        let mut style = Self::default();
        // Unknown keys or non-string props are not safe to consume as styles.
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

    pub(super) fn merge(&mut self, patch: Self) {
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

    pub(super) fn prop(&self, name: &str) -> Option<&str> {
        match name {
            "textColor" => self.text_color.as_deref(),
            "backgroundColor" => self.background_color.as_deref(),
            "textAlignment" => self.text_alignment.as_deref(),
            _ => None,
        }
    }
}
