use std::cell::RefCell;
use std::io::Cursor;

use image::{ImageFormat, Rgba, RgbaImage};

use super::*;

const WHITE: Rgba<u8> = Rgba([255, 255, 255, 255]);
const BLACK: Rgba<u8> = Rgba([0, 0, 0, 255]);
/// The export's code block background.
const CODE_GREY: Rgba<u8> = Rgba([0xf5, 0xf5, 0xf5, 255]);
const RED: Rgba<u8> = Rgba([220, 40, 40, 255]);

struct Page {
    size: (f32, f32),
    image: RgbaImage,
}

/// Pages rendered once, at whatever scale the test drew them, whatever edge is asked.
struct FakeSource {
    pages: Vec<Page>,
    count: Option<u32>,
    asked_edges: RefCell<Vec<u32>>,
}

impl FakeSource {
    fn new(pages: Vec<Page>) -> Self {
        Self {
            pages,
            count: None,
            asked_edges: RefCell::default(),
        }
    }
}

impl PageSource for FakeSource {
    fn page_count(&self) -> u32 {
        self.count
            .unwrap_or(u32::try_from(self.pages.len()).unwrap())
    }

    fn page_size(&self, page: u32) -> Result<(f32, f32), String> {
        Ok(self.pages[page as usize - 1].size)
    }

    fn page_text(&self, page: u32) -> Result<String, String> {
        Ok(format!("text of page {page}"))
    }

    fn render_page(&self, page: u32, max_edge: u32) -> Result<Vec<u8>, String> {
        self.asked_edges.borrow_mut().push(max_edge);
        let mut png = Vec::new();
        self.pages[page as usize - 1]
            .image
            .write_to(&mut Cursor::new(&mut png), ImageFormat::Png)
            .unwrap();
        Ok(png)
    }
}

/// A white page of `width` x `height` points drawn at `scale` px per point.
fn paper(width: u32, height: u32, scale: u32) -> Page {
    Page {
        size: (width as f32, height as f32),
        image: RgbaImage::from_pixel(width * scale, height * scale, WHITE),
    }
}

/// Fills the pixel rect from (`x`, `y`) of `w` x `h` px.
fn fill(page: &mut Page, (x, y, w, h): (u32, u32, u32, u32), colour: Rgba<u8>) {
    for py in y..y + h {
        for px in x..x + w {
            page.image.put_pixel(px, py, colour);
        }
    }
}

fn one(page: Page) -> PdfPage {
    let mut inspection = inspect(&FakeSource::new(vec![page]), None).expect("inspect");
    inspection.pages.remove(0)
}

#[test]
fn a_page_with_half_inch_margins_has_ink_36_pt_from_every_edge() {
    let mut page = paper(200, 300, 1);
    fill(&mut page, (36, 36, 128, 228), BLACK);
    let page = one(page);
    assert_eq!(
        page.ink,
        Some(Ink {
            left: 36.0,
            top: 36.0,
            right: 36.0,
            bottom: 36.0
        })
    );
    assert_eq!((page.width_pt, page.height_pt), (200.0, 300.0));
    assert_eq!(page.text, "text of page 1");
}

#[test]
fn pages_render_at_one_pixel_per_point_and_measure_in_points_at_any_scale() {
    let letter = paper(612, 792, 1);
    let mut doubled = paper(100, 150, 2);
    fill(&mut doubled, (20, 40, 100, 100), BLACK);
    let source = FakeSource::new(vec![letter, doubled]);
    let inspection = inspect(&source, None).expect("inspect");
    assert_eq!(*source.asked_edges.borrow(), vec![792, 150]);
    assert_eq!(
        inspection.pages[1].ink,
        Some(Ink {
            left: 10.0,
            top: 20.0,
            right: 40.0,
            bottom: 80.0
        })
    );
}

#[test]
fn a_blank_page_has_no_ink_and_near_white_or_transparent_pixels_are_paper() {
    let mut page = paper(100, 100, 1);
    fill(&mut page, (0, 0, 50, 50), Rgba([253, 253, 253, 255]));
    fill(&mut page, (50, 50, 50, 50), Rgba([0, 0, 0, 0]));
    let page = one(page);
    assert_eq!(page.ink, None);
    assert_eq!((page.tinted_ratio, page.saturated_ratio), (0.0, 0.0));
}

#[test]
fn a_table_running_off_the_right_edge_leaves_no_right_margin() {
    let mut page = paper(200, 100, 1);
    fill(&mut page, (36, 36, 164, 20), BLACK);
    assert_eq!(one(page).ink.map(|ink| ink.right), Some(0.0));
}

#[test]
fn a_code_block_background_is_tinted_and_its_text_is_not() {
    let mut page = paper(100, 100, 1);
    fill(&mut page, (0, 0, 100, 50), CODE_GREY);
    fill(&mut page, (10, 10, 20, 10), BLACK);
    fill(&mut page, (0, 60, 100, 10), Rgba([0xfa, 0xfa, 0xfa, 255]));
    let page = one(page);
    assert_eq!(page.tinted_ratio, (5000.0 - 200.0 + 1000.0) / 10_000.0);
    assert_eq!(page.saturated_ratio, 0.0);
}

#[test]
fn an_image_is_saturated_and_not_tinted() {
    let mut page = paper(100, 100, 1);
    fill(&mut page, (0, 0, 50, 20), RED);
    // A pale tint of colour is neither grey nor saturated.
    fill(&mut page, (0, 50, 50, 20), Rgba([240, 230, 250, 255]));
    let page = one(page);
    assert_eq!(page.saturated_ratio, 0.1);
    assert_eq!(page.tinted_ratio, 0.0);
}

#[test]
fn a_document_over_the_page_cap_is_refused_before_any_render() {
    let mut source = FakeSource::new(vec![paper(10, 10, 1)]);
    source.count = Some(MAX_PAGES + 1);
    let error = inspect(&source, None).expect_err("over the cap");
    assert!(error.contains("page cap"), "{error}");
    assert!(source.asked_edges.borrow().is_empty());
    source.count = Some(1);
    assert!(inspect(&source, None).is_ok());
}

#[test]
fn renders_are_written_to_the_render_dir_by_page_number() {
    let dir = tempfile::tempdir().expect("temp dir");
    let renders = dir.path().join("renders");
    let source = FakeSource::new(vec![paper(10, 20, 1), paper(30, 10, 1)]);
    inspect(&source, Some(&renders)).expect("inspect");
    for (page, size) in [(1, (10, 20)), (2, (30, 10))] {
        let render = image::open(renders.join(format!("page-{page}.png"))).expect("render");
        assert_eq!((render.width(), render.height()), size);
    }
}
