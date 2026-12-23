//! Compare the native printer's PDFium measurements with Electron's export on the same OS.
//! Read the spec checkout's fixture at run time: CI can reuse a previously built e2e binary.

use std::collections::HashMap;
use std::path::PathBuf;

use memry_desktop::e2e::pdf_inspect::PdfPage;
use serde::Deserialize;

#[derive(Deserialize)]
pub struct Case {
    path: PathBuf,
    note: String,
    size: String,
}

#[derive(Deserialize)]
struct Baselines {
    default: String,
    platforms: HashMap<String, Platform>,
}

#[derive(Deserialize)]
struct Platform {
    notes: HashMap<String, HashMap<String, Export>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Export {
    page_count: usize,
    first_line: Line,
    last_line: Line,
    pages: Vec<Page>,
}

#[derive(Deserialize)]
struct Line {
    text: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Page {
    ink: Option<Ink>,
    tinted_ratio: f64,
    saturated_ratio: f64,
}

#[derive(Deserialize)]
struct Ink {
    left: f64,
    top: f64,
}

impl Case {
    pub fn compare(self, pages: &[PdfPage]) -> Result<Vec<String>, String> {
        let bytes = std::fs::read(&self.path)
            .map_err(|error| format!("{}: {error}", self.path.display()))?;
        let file: Baselines = serde_json::from_slice(&bytes)
            .map_err(|error| format!("{}: {error}", self.path.display()))?;
        let os = match std::env::consts::OS {
            "macos" => "darwin",
            "windows" => "win32",
            other => other,
        };
        let at = format!("{} {}", self.note, self.size);
        let expected = file
            .platforms
            .get(os)
            .or_else(|| file.platforms.get(&file.default))
            .and_then(|platform| platform.notes.get(&self.note))
            .and_then(|sizes| sizes.get(&self.size))
            .ok_or_else(|| format!("missing Electron baseline for {os} {at}"))?;
        let mut problems = Vec::new();
        if pages.len().abs_diff(expected.page_count) > 1 {
            problems.push(format!(
                "{at}: {} pages, Electron {}",
                pages.len(),
                expected.page_count
            ));
        }
        for (where_, page, line) in [
            ("page 1", pages.first(), &expected.first_line),
            ("last page", pages.last(), &expected.last_line),
        ] {
            let text = page.map_or("", |p| p.text.as_str());
            if line.text.is_empty()
                || !text
                    .split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ")
                    .contains(&line.text)
            {
                problems.push(format!("{at}: {where_} lacks {:?}", line.text));
            }
        }
        for (side, left) in [("left", true), ("top", false)] {
            let mut low = f64::INFINITY;
            let mut high = f64::NEG_INFINITY;
            for ink in expected.pages.iter().filter_map(|p| p.ink.as_ref()) {
                // Electron centres and clips the table. Tauri must fit it at the half-inch margin.
                let value = if !left {
                    ink.top
                } else if self.note == "table" {
                    36.0
                } else {
                    ink.left
                };
                low = low.min(value);
                high = high.max(value);
            }
            if low > high {
                return Err(format!("{at}: no Electron ink measurements"));
            }
            for (index, page) in pages.iter().enumerate() {
                let Some(ink) = page.ink else { continue };
                let value = f64::from(if left { ink.left } else { ink.top });
                if !(low - 4.0..=high + 4.0).contains(&value) {
                    problems.push(format!(
                        "{at} page {}: {side} ink {value} pt, expected {low}..{high} ±4",
                        index + 1
                    ));
                }
            }
        }
        let (label, actual, reference) = match self.note.as_str() {
            "code" | "table" => (
                "grey background",
                pages.iter().map(|p| p.tinted_ratio).fold(0.0, f64::max),
                expected
                    .pages
                    .iter()
                    .map(|p| p.tinted_ratio)
                    .fold(0.0, f64::max),
            ),
            "image" => (
                "image colour",
                pages.iter().map(|p| p.saturated_ratio).fold(0.0, f64::max),
                expected
                    .pages
                    .iter()
                    .map(|p| p.saturated_ratio)
                    .fold(0.0, f64::max),
            ),
            _ => return Ok(problems),
        };
        let floor = reference * 0.5;
        if actual < floor {
            problems.push(format!("{at}: {label} {actual}, under {floor}"));
        }
        Ok(problems)
    }
}
