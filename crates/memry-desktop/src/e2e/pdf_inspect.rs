//! What a printed export looks like, read back through the app's own `memry-ml-worker` sidecar
//! (pdfium) for the e2e build's `e2e_pdf_inspect` (#3551). Each page answers its size in points,
//! its text layer, and measurements of its render at 72 DPI (one pixel per point): how far the
//! nearest ink sits from each edge, and the share of light-grey and of coloured pixels. The export
//! specs hold these to Electron's `printToPDF` output (`notes-handlers.ts:1046-1062`: 0.5 in
//! margins, backgrounds printed). The measurements are plain functions over decoded RGBA, so the
//! tests feed synthetic pages.

use std::path::Path;

use image::{ImageFormat, RgbaImage};
use memry_ml_worker::{MAX_RENDER_EDGE, PdfDocument};
use serde::Serialize;

/// More pages than any export spec prints (the long fixture is 12, the PDF budget 20) are refused
/// before a page is rendered.
pub const MAX_PAGES: u32 = 200;

/// A channel at or above this is paper. pdfium clears the page to white before it renders.
const PAPER: u8 = 252;
/// The lightest channel of a tinted pixel: the export's code block (`#f5f5f5`) and table header
/// (`#f0f0f0`) backgrounds, not text or its anti-aliased edges.
const TINT_FLOOR: u8 = 224;
/// The widest spread between channels a tinted (grey) pixel has.
const TINT_CHROMA: u8 = 12;
/// The narrowest spread between channels a saturated (coloured) pixel has.
const SATURATED_CHROMA: u8 = 64;

/// One open PDF: `memry_ml_worker::PdfDocument` in the app, synthetic pages in the tests. Pages
/// count from 1.
pub trait PageSource {
    fn page_count(&self) -> u32;
    fn page_size(&self, page: u32) -> Result<(f32, f32), String>;
    fn page_text(&self, page: u32) -> Result<String, String>;
    /// The page as PNG, its long edge at most `max_edge` px.
    fn render_page(&self, page: u32, max_edge: u32) -> Result<Vec<u8>, String>;
}

impl PageSource for PdfDocument<'_> {
    fn page_count(&self) -> u32 {
        PdfDocument::page_count(self)
    }

    fn page_size(&self, page: u32) -> Result<(f32, f32), String> {
        PdfDocument::page_size(self, page).map_err(|error| error.to_string())
    }

    fn page_text(&self, page: u32) -> Result<String, String> {
        PdfDocument::page_text(self, page).map_err(|error| error.to_string())
    }

    fn render_page(&self, page: u32, max_edge: u32) -> Result<Vec<u8>, String> {
        PdfDocument::render_page(self, page, max_edge)
            .map(|rendered| rendered.png)
            .map_err(|error| error.to_string())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfInspection {
    pub pages: Vec<PdfPage>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfPage {
    pub width_pt: f32,
    pub height_pt: f32,
    pub text: String,
    /// `None` for a blank page.
    pub ink: Option<Ink>,
    /// Light-grey pixels over all pixels.
    pub tinted_ratio: f64,
    /// Coloured pixels over all pixels.
    pub saturated_ratio: f64,
}

/// The distance in points from each page edge to the nearest ink. Zero on a side means ink runs
/// off that edge (a clipped table).
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Ink {
    pub left: f32,
    pub top: f32,
    pub right: f32,
    pub bottom: f32,
}

/// Reads every page of `source`; with `render_dir`, writes each render there as `page-<n>.png`.
pub fn inspect(
    source: &dyn PageSource,
    render_dir: Option<&Path>,
) -> Result<PdfInspection, String> {
    let count = source.page_count();
    if count > MAX_PAGES {
        return Err(format!("{count} pages is over the {MAX_PAGES} page cap"));
    }
    if let Some(dir) = render_dir {
        std::fs::create_dir_all(dir)
            .map_err(|error| format!("{} could not be created: {error}", dir.display()))?;
    }
    let pages = (1..=count)
        .map(|page| inspect_page(source, page, render_dir))
        .collect::<Result<_, _>>()?;
    Ok(PdfInspection { pages })
}

fn inspect_page(
    source: &dyn PageSource,
    page: u32,
    render_dir: Option<&Path>,
) -> Result<PdfPage, String> {
    let (width_pt, height_pt) = source.page_size(page)?;
    // One pixel per point. `as` saturates, and the clamp keeps the request inside the worker's cap.
    let max_edge = (width_pt.max(height_pt).round() as u32).clamp(1, MAX_RENDER_EDGE);
    let png = source.render_page(page, max_edge)?;
    if let Some(dir) = render_dir {
        let path = dir.join(format!("page-{page}.png"));
        std::fs::write(&path, &png)
            .map_err(|error| format!("{} could not be written: {error}", path.display()))?;
    }
    let image = image::load_from_memory_with_format(&png, ImageFormat::Png)
        .map_err(|error| format!("page {page} render is not a PNG: {error}"))?
        .to_rgba8();
    let pixels = measure(&image);
    let (x_scale, y_scale) = (
        image.width() as f32 / width_pt,
        image.height() as f32 / height_pt,
    );
    Ok(PdfPage {
        width_pt,
        height_pt,
        text: source.page_text(page)?,
        ink: pixels.ink.map(|ink| Ink {
            left: ink.left as f32 / x_scale,
            top: ink.top as f32 / y_scale,
            right: ink.right as f32 / x_scale,
            bottom: ink.bottom as f32 / y_scale,
        }),
        tinted_ratio: pixels.tinted_ratio,
        saturated_ratio: pixels.saturated_ratio,
    })
}

/// The pixel counts of one render, in pixels.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Pixels {
    ink: Option<InkPx>,
    tinted_ratio: f64,
    saturated_ratio: f64,
}

/// Paper pixels between each edge and the nearest ink.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct InkPx {
    left: u32,
    top: u32,
    right: u32,
    bottom: u32,
}

fn measure(image: &RgbaImage) -> Pixels {
    let (mut tinted, mut saturated) = (0u64, 0u64);
    let mut bounds: Option<(u32, u32, u32, u32)> = None;
    for (x, y, pixel) in image.enumerate_pixels() {
        let [r, g, b, a] = pixel.0;
        // A transparent pixel shows the paper under it.
        if a < 16 || r.min(g).min(b) >= PAPER {
            continue;
        }
        let (low, chroma) = (r.min(g).min(b), r.max(g).max(b) - r.min(g).min(b));
        if chroma >= SATURATED_CHROMA {
            saturated += 1;
        } else if chroma <= TINT_CHROMA && low >= TINT_FLOOR {
            tinted += 1;
        }
        bounds = Some(match bounds {
            None => (x, y, x, y),
            Some((x0, y0, x1, y1)) => (x0.min(x), y0.min(y), x1.max(x), y1.max(y)),
        });
    }
    let total = (u64::from(image.width()) * u64::from(image.height())).max(1) as f64;
    Pixels {
        ink: bounds.map(|(x0, y0, x1, y1)| InkPx {
            left: x0,
            top: y0,
            right: image.width() - 1 - x1,
            bottom: image.height() - 1 - y1,
        }),
        tinted_ratio: tinted as f64 / total,
        saturated_ratio: saturated as f64 / total,
    }
}

#[cfg(test)]
#[path = "pdf_inspect_tests.rs"]
mod tests;
