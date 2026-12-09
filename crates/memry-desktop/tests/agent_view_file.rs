//! `vault_view_file` through `DesktopToolHost` over a real opened vault (Step 28c4, #3545): a
//! filed image downscaled to the 1568 px edge, a note's attachment, a page of the real
//! two-page PDF fixture, Electron's refusals (`file-view.ts`), and no read after a switch.

use std::io::Cursor;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use image::{ImageFormat, RgbImage};
use memry_core::domain::file_text::{ExtractedTextMethod, FileTextOwner, OWN_FILE, TextSource};
use memry_desktop::agent::mcp::{CallContext, ToolRegistry};
use memry_desktop::agent::tools::{DesktopToolHost, FileViewer, VAULT_CLOSED};
use memry_desktop::services::file_text::{PdfPages, PdfReader};
use memry_desktop::services::image_processing::ImageService;
use serde_json::{Value, json};

use crate::device_key;
use crate::vault_env::files_too::files_too;
use crate::vault_env::{Env, env};

const PDF_FIXTURE: &str = "../memry-ml-worker/tests/fixtures/two-pages.pdf";

fn pdf_fixture() -> Vec<u8> {
    std::fs::read(Path::new(env!("CARGO_MANIFEST_DIR")).join(PDF_FIXTURE)).unwrap()
}

/// A smooth gradient, which PNG keeps small, so the reply stays PNG.
fn png(width: u32, height: u32) -> Vec<u8> {
    let image = RgbImage::from_fn(width, height, |x, y| {
        image::Rgb([(x % 256) as u8, (y % 256) as u8, 128])
    });
    let mut bytes = Cursor::new(Vec::new());
    image.write_to(&mut bytes, ImageFormat::Png).unwrap();
    bytes.into_inner()
}

/// Opens the real PDF by the path the tool resolved and renders each page as a PNG at the edge
/// it was asked for. Counts opens and closes, and records each `foreground` call and whether the
/// reader was lifted at each open and render.
#[derive(Default)]
struct PageRenderer {
    opened: Mutex<Vec<Vec<u8>>>,
    closes: AtomicUsize,
    renders: Mutex<Vec<(u32, u32)>>,
    lifts: Mutex<Vec<bool>>,
    lifted_at: Mutex<Vec<(&'static str, bool)>>,
    fail_open: AtomicBool,
}

impl PageRenderer {
    fn note_lifted(&self, step: &'static str) {
        let lifts = self.lifts.lock().unwrap();
        let held = lifts.iter().filter(|on| **on).count() > lifts.iter().filter(|on| !**on).count();
        self.lifted_at.lock().unwrap().push((step, held));
    }
}

struct Doc<'a>(&'a PageRenderer);

impl PdfReader for PageRenderer {
    fn open(&self, path: &Path) -> Result<Box<dyn PdfPages + '_>, String> {
        self.note_lifted("open");
        if self.fail_open.load(Ordering::SeqCst) {
            return Err("the worker failed".to_owned());
        }
        self.opened
            .lock()
            .unwrap()
            .push(std::fs::read(path).map_err(|error| error.to_string())?);
        Ok(Box::new(Doc(self)))
    }

    fn release(&self) {}

    fn foreground(&self, on: bool) {
        self.lifts.lock().unwrap().push(on);
    }
}

impl PdfPages for Doc<'_> {
    fn page_count(&self) -> u32 {
        2
    }

    fn page_text(&self, _: u32) -> Result<String, String> {
        Ok(String::new())
    }

    fn render_page(&self, page: u32, max_edge: u32) -> Result<Vec<u8>, String> {
        self.0.note_lifted("render");
        self.0.renders.lock().unwrap().push((page, max_edge));
        Ok(png(max_edge * 612 / 792, max_edge))
    }

    fn close(self: Box<Self>) -> Result<(), String> {
        self.0.closes.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }
}

struct App {
    e: Env,
    registry: ToolRegistry,
    pdf: Arc<PageRenderer>,
}

/// A vault holding a 3000 x 1500 filed image, the PDF fixture filed, and a markdown note.
fn app() -> App {
    let mut e = env(|store| Some(files_too(store)));
    for (rel, bytes) in [
        ("chart.png", png(3000, 1500)),
        ("Docs/report.pdf", pdf_fixture()),
        ("broken.png", b"not an image".to_vec()),
        (
            "note.md",
            b"# Note\n\n![photo](attachments/x/photo.png)\n".to_vec(),
        ),
    ] {
        let path = e.vault.join(rel);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, bytes).unwrap();
    }
    e.open();
    let open = e.session.current().unwrap();
    let pdf = Arc::new(PageRenderer::default());
    let host = DesktopToolHost::new(
        e.session.clone(),
        open.vault_id,
        device_key::with_device_key(),
    )
    .with_file_view(FileViewer {
        images: Arc::new(ImageService::new()),
        pdf: Some(pdf.clone()),
    });
    App {
        e,
        registry: ToolRegistry::new(Arc::new(host)),
        pdf,
    }
}

impl App {
    fn id(&self, path: &str) -> String {
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            if let Some((id, _)) = self.e.rows().into_iter().find(|(_, p)| p == path) {
                return id;
            }
            assert!(Instant::now() < deadline, "no row for {path}");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    async fn call(&self, args: Value) -> Value {
        let result = self
            .registry
            .call(
                "vault_view_file",
                args.as_object().cloned(),
                &CallContext::default(),
            )
            .await;
        serde_json::to_value(&result).unwrap()
    }

    /// The JSON reply and the image part of a call that succeeded.
    async fn ok(&self, args: Value) -> (Value, Value) {
        let result = self.call(args).await;
        assert_ne!(result["isError"], json!(true), "{result}");
        let text: Value =
            serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap();
        (text, result["content"][1].clone())
    }

    /// `{code, message, details}` of a refused call.
    async fn refused(&self, args: Value) -> Value {
        let result = self.call(args).await;
        assert_eq!(result["isError"], json!(true), "{result}");
        serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap()
    }
}

/// The decoded image part: its MIME type and size.
fn shown(part: &Value) -> (String, u32, u32) {
    assert_eq!(part["type"], json!("image"), "{part}");
    let bytes = STANDARD.decode(part["data"].as_str().unwrap()).unwrap();
    let image = image::load_from_memory(&bytes).unwrap();
    (
        part["mimeType"].as_str().unwrap().to_owned(),
        image.width(),
        image.height(),
    )
}

/// The source ref Electron's MCP server adds to a `vault_view_file` reply.
fn note_ref(id: &str, title: &str) -> Value {
    json!({ "kind": "note", "id": id, "title": title, "href": format!("memry://note/{id}") })
}

#[tokio::test(flavor = "multi_thread")]
async fn a_filed_image_is_downscaled_to_the_long_edge() {
    let app = app();
    let id = app.id("chart.png");
    let (reply, part) = app.ok(json!({ "id": id })).await;
    assert_eq!(
        reply,
        json!({
            "id": id,
            "title": "chart",
            "file": "chart.png",
            "file_type": "image",
            "mime_type": "image/png",
            "width": 1568,
            "height": 784,
            "source_width": 3000,
            "source_height": 1500,
            "message": "The image follows as image content at 1568 x 784 px, downscaled from 3000 x 1500 px.",
            "href": format!("memry://note/{id}"),
            "source_ref": note_ref(&id, "chart"),
            "sources": [note_ref(&id, "chart")],
        })
    );
    assert_eq!(shown(&part), ("image/png".to_owned(), 1568, 784));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_notes_attachment_is_shown_at_its_own_size() {
    let app = app();
    let note = app.id("note.md");
    let dir = app.e.vault.join("attachments").join(&note);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("photo.png"), png(40, 20)).unwrap();
    let (reply, part) = app
        .ok(json!({ "id": note, "attachment": "photo.png" }))
        .await;
    assert_eq!(reply["attachment"], json!("photo.png"));
    assert_eq!(
        reply["file"],
        json!(format!("attachments/{note}/photo.png"))
    );
    assert_eq!(
        reply["message"],
        json!("The image follows as image content at 40 x 20 px.")
    );
    assert_eq!(shown(&part), ("image/png".to_owned(), 40, 20));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_pdf_page_is_rendered_at_the_long_edge_and_the_file_closed() {
    let app = app();
    let id = app.id("Docs/report.pdf");
    let (reply, part) = app.ok(json!({ "id": id, "page": 2 })).await;
    assert_eq!(
        reply,
        json!({
            "id": id,
            "title": "report",
            "file": "Docs/report.pdf",
            "file_type": "pdf",
            "page": 2,
            "page_count": 2,
            "mime_type": "image/png",
            "width": 1211,
            "height": 1568,
            "message": "Page 2 of 2 follows as image content at 1211 x 1568 px.",
            "href": format!("memry://note/{id}"),
            "source_ref": note_ref(&id, "report"),
            "sources": [note_ref(&id, "report")],
        })
    );
    assert_eq!(shown(&part), ("image/png".to_owned(), 1211, 1568));
    assert_eq!(app.pdf.opened.lock().unwrap().clone(), vec![pdf_fixture()]);
    assert_eq!(app.pdf.renders.lock().unwrap().clone(), vec![(2, 1568)]);

    let (first, _) = app.ok(json!({ "id": id })).await;
    assert_eq!(first["page"], json!(1));

    let past = app.refused(json!({ "id": id, "page": 3 })).await;
    assert_eq!(
        past,
        json!({
            "code": "VALIDATION",
            "message": "Docs/report.pdf has 2 pages; page 3 does not exist.",
            "details": { "id": id, "page": 3, "page_count": 2 },
        })
    );
    assert_eq!(app.pdf.closes.load(Ordering::SeqCst), 3);
}

/// zod's `.int()` takes `2.0` as the page 2 (schemas.ts:119,141), for both page arguments.
#[tokio::test(flavor = "multi_thread")]
async fn a_page_sent_as_a_whole_float_is_that_page() {
    let app = app();
    let pdf = app.id("Docs/report.pdf");
    let (reply, _) = app.ok(json!({ "id": pdf, "page": 2.0 })).await;
    assert_eq!(reply["page"], json!(2), "{reply}");
    assert_eq!(app.pdf.renders.lock().unwrap().clone(), vec![(2, 1568)]);

    let image = app.id("chart.png");
    let refused = app.refused(json!({ "id": image, "page": 1.0 })).await;
    assert_eq!(refused["code"], json!("VALIDATION"), "{refused}");

    let open = app.e.session.current().unwrap();
    for (part, text) in [(1, "first page"), (2, "second page")] {
        let of = TextSource::new(FileTextOwner::note(&pdf), OWN_FILE);
        open.search
            .save_extracted_text_part(
                of.owner,
                of.source,
                part,
                ExtractedTextMethod::PdfText,
                text.to_owned(),
            )
            .unwrap();
    }
    let result = app
        .registry
        .call(
            "vault_read_note",
            json!({ "id": pdf, "from_page": 2.0 }).as_object().cloned(),
            &CallContext::default(),
        )
        .await;
    let result = serde_json::to_value(&result).unwrap();
    let note: Value = serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(
        note["extracted_text"]["pages"],
        json!([{ "page": 2, "text": "second page" }]),
        "{note}"
    );
}

/// The worker's child runs in background QoS for the file text runner. The agent waits on a view,
/// so the view lifts the child while the open and the render wait, and lets go after, also when
/// the open fails (`Supervisor::foreground`).
#[tokio::test(flavor = "multi_thread")]
async fn a_pdf_view_lifts_the_worker_while_it_waits() {
    let app = app();
    let id = app.id("Docs/report.pdf");
    app.ok(json!({ "id": id, "page": 2 })).await;
    assert_eq!(
        app.pdf.lifted_at.lock().unwrap().clone(),
        [("open", true), ("render", true)]
    );
    assert_eq!(app.pdf.lifts.lock().unwrap().clone(), [true, false]);

    app.pdf.fail_open.store(true, Ordering::SeqCst);
    app.refused(json!({ "id": id })).await;
    assert_eq!(app.pdf.lifted_at.lock().unwrap().len(), 3);
    assert_eq!(
        app.pdf.lifts.lock().unwrap().clone(),
        [true, false, true, false]
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn refusals_match_electron() {
    let app = app();
    let note = app.id("note.md");
    let image = app.id("chart.png");
    let pdf = app.id("Docs/report.pdf");
    let broken = app.id("broken.png");

    let cases = [
        (
            json!({ "id": "nope" }),
            json!({ "code": "NOT_FOUND", "message": "Note nope not found", "details": { "id": "nope" } }),
        ),
        (
            json!({ "id": note }),
            json!({
                "code": "VALIDATION",
                "message": format!("{note} is a markdown note. vault_view_file shows filed images and PDF pages; for an image or PDF a markdown note embeds, pass the note id and its file name as attachment."),
                "details": { "id": note, "file_type": "markdown" },
            }),
        ),
        (
            json!({ "id": pdf, "attachment": "photo.png" }),
            json!({
                "code": "VALIDATION",
                "message": format!("attachment needs the id of a markdown note; {pdf} is a filed pdf file."),
                "details": { "id": pdf, "file_type": "pdf" },
            }),
        ),
        (
            json!({ "id": note, "attachment": "../chart.png" }),
            json!({
                "code": "VALIDATION",
                "message": "attachment must be a file name in the note's attachments folder, such as \"photo.png\".",
                "details": { "id": note, "attachment": "../chart.png" },
            }),
        ),
        (
            json!({ "id": note, "attachment": "notes.txt" }),
            json!({
                "code": "VALIDATION",
                "message": "notes.txt is not an image or a PDF. vault_view_file shows images and PDF pages.",
                "details": { "id": note, "attachment": "notes.txt" },
            }),
        ),
        (
            json!({ "id": image, "page": 1 }),
            json!({
                "code": "VALIDATION",
                "message": "page is only for PDFs; leave it out for an image.",
                "details": { "id": image, "page": 1 },
            }),
        ),
        (
            json!({ "id": note, "attachment": "gone.png" }),
            json!({
                "code": "NOT_FOUND",
                "message": format!("attachments/{note}/gone.png is not in the vault."),
                "details": { "id": note, "attachment": "gone.png" },
            }),
        ),
    ];
    for (args, expected) in cases {
        assert_eq!(app.refused(args.clone()).await, expected, "{args}");
    }

    let unreadable = app.refused(json!({ "id": broken })).await;
    assert_eq!(unreadable["code"], json!("VALIDATION"));
    assert!(
        unreadable["message"]
            .as_str()
            .unwrap()
            .starts_with("broken.png could not be read: "),
        "{unreadable}"
    );
    assert_eq!(unreadable["details"], json!({ "id": broken }));
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn an_attachment_linked_out_of_the_vault_is_refused() {
    let app = app();
    let note = app.id("note.md");
    let outside = app.e.vault.parent().unwrap().join("secret.png");
    std::fs::write(&outside, png(10, 10)).unwrap();
    let dir = app.e.vault.join("attachments").join(&note);
    std::fs::create_dir_all(&dir).unwrap();
    std::os::unix::fs::symlink(&outside, dir.join("secret.png")).unwrap();
    std::os::unix::fs::symlink(&outside, dir.join("secret.pdf")).unwrap();
    for name in ["secret.png", "secret.pdf"] {
        let refused = app.refused(json!({ "id": note, "attachment": name })).await;
        assert_eq!(
            refused,
            json!({
                "code": "PERMISSION_DENIED",
                "message": format!("attachments/{note}/{name} points outside the vault. vault_view_file reads only files inside the vault."),
                "details": { "id": note, "attachment": name },
            })
        );
    }
    assert!(app.pdf.opened.lock().unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_view_after_a_switch_never_reads_the_other_vault() {
    let app = app();
    let id = app.id("chart.png");
    let other = app.e.vault.parent().unwrap().join("other");
    std::fs::create_dir_all(&other).unwrap();
    app.e.session.switch(&other).unwrap();
    let refused = app.refused(json!({ "id": id })).await;
    assert_eq!(refused["code"], json!("PERMISSION_DENIED"));
    assert_eq!(refused["message"], json!(VAULT_CLOSED));
}
