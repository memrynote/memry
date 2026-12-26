//! `memry-html://`: attached HTML documents, served sandboxed.

use super::*;

fn html_url(path: &Path) -> String {
    Fixture::url(path).replacen("memry-file", "memry-html", 1)
}

#[test]
fn memry_html_serves_an_attachment_with_the_sandbox_policy() {
    let fx = fixture();
    let file = fx.vault.join("attachments/n1/abc123-page.html");
    fs::write(&file, "<html><body>hi</body></html>").unwrap();
    let served = serve_html(&html_url(&file), true, &fx.roots(), WINDOWS);
    assert_eq!(served.status, 200);
    assert_eq!(
        header(&served, "Content-Security-Policy"),
        Some(HTML_EMBED_CSP)
    );
    assert_eq!(header(&served, "Referrer-Policy"), Some("no-referrer"));
    assert_eq!(header(&served, "X-Content-Type-Options"), Some("nosniff"));
    assert_eq!(header(&served, "Cache-Control"), Some("no-store"));
    assert_eq!(
        header(&served, "Content-Type"),
        Some("text/html; charset=utf-8")
    );
    assert_eq!(
        bytes_of(served),
        [
            b"<html><body>hi</body></html>",
            EMBED_LINK_SCRIPT.as_bytes()
        ]
        .concat()
    );

    let latin = fx.vault.join("attachments/n1/abc123-latin.htm");
    fs::write(&latin, "<meta charset=windows-1254>").unwrap();
    let served = serve_html(&html_url(&latin), true, &fx.roots(), WINDOWS);
    assert_eq!(header(&served, "Content-Type"), Some("text/html"));
}

#[test]
fn memry_html_refuses_everything_but_get_of_a_vault_html_attachment() {
    let fx = fixture();
    let page = fx.vault.join("attachments/n1/abc123-page.html");
    fs::write(&page, "x").unwrap();
    assert_eq!(
        serve_html(&html_url(&page), false, &fx.roots(), WINDOWS).status,
        405
    );
    assert_eq!(
        serve_html(
            &html_url(&page),
            true,
            &Roots {
                vault: None,
                ..fx.roots()
            },
            WINDOWS
        )
        .status,
        404
    );

    let text = fx.vault.join("attachments/n1/abc123-note.txt");
    fs::write(&text, "x").unwrap();
    assert_eq!(
        serve_html(&html_url(&text), true, &fx.roots(), WINDOWS).status,
        404
    );

    let outside = fx.vault.join("notes.html");
    fs::write(&outside, "x").unwrap();
    assert_eq!(
        serve_html(&html_url(&outside), true, &fx.roots(), WINDOWS).status,
        404
    );
    let data = fx.data.join("a.html");
    fs::write(&data, "x").unwrap();
    assert_eq!(
        serve_html(&html_url(&data), true, &fx.roots(), WINDOWS).status,
        404
    );
    let climb = format!(
        "{}/../../x.html",
        html_url(&page).trim_end_matches("/abc123-page.html")
    );
    assert_eq!(serve_html(&climb, true, &fx.roots(), WINDOWS).status, 404);
    // memry-file is not memry-html.
    assert_eq!(
        serve_html(&Fixture::url(&page), true, &fx.roots(), WINDOWS).status,
        404
    );
}

#[test]
fn attachment_ref_does_not_replace_a_note_local_html_shadow() {
    use memry_core::api::vault::Vault;
    use memry_core::domain::note_files::NoteFileStat;
    use memry_core::storage::OpenOptions;

    let fx = fixture();
    let core = fx.vault.join(".memry/core");
    let local = fx.vault.join("notes/attachments/shared/handout.html");
    let shared = fx.vault.join("attachments/shared/handout.html");
    for dir in [&core, local.parent().unwrap(), shared.parent().unwrap()] {
        fs::create_dir_all(dir).unwrap();
    }
    let vault =
        Vault::open_with(core.to_string_lossy().into_owned(), OpenOptions::default()).unwrap();
    let note_files = vault.note_files();
    note_files
        .upsert_stat(NoteFileStat {
            note_id: "lesson".into(),
            path: "notes/lesson.md".into(),
            file_type: "markdown".into(),
            mime_type: None,
            file_size: None,
            content_hash: None,
            file_hash: None,
            indexed_at: 1,
        })
        .unwrap();
    let roots = Roots {
        note_files: Some(Arc::new(note_files)),
        ..fx.roots()
    };
    fs::write(&local, "<p>Local handout</p>").unwrap();
    fs::write(&shared, "<p>Shared handout</p>").unwrap();
    let url = format!(
        "{}?id=lesson&ref=.%2Fattachments%2Fshared%2Fhandout.html",
        html_url(&local)
    );
    assert_eq!(serve_html(&url, true, &roots, WINDOWS).status, 404);

    fs::remove_file(local).unwrap();
    let served = serve_html(&url, true, &roots, WINDOWS);
    assert_eq!(served.status, 200);
    assert!(bytes_of(served).starts_with(b"<p>Shared handout</p>"));
}

#[test]
fn memry_html_remaps_and_heals_like_memry_file() {
    let fx = fixture();
    fs::write(fx.vault.join("attachments/n1/abc123-page.html"), "x").unwrap();
    let foreign = format!("memry-html://local{OTHER_DEVICE}/Notes/attachments/n1/abc123-page.html");
    assert_eq!(serve_html(&foreign, true, &fx.roots(), WINDOWS).status, 200);
    // Renamed on disk after the note was written: the new prefix keeps the name.
    fs::rename(
        fx.vault.join("attachments/n1/abc123-page.html"),
        fx.vault.join("attachments/n1/qqqqqq-page.html"),
    )
    .unwrap();
    let stale = fx.vault.join("attachments/n1/abc123-page.html");
    assert_eq!(
        serve_html(&html_url(&stale), true, &fx.roots(), WINDOWS).status,
        200
    );
    fs::rename(
        fx.vault.join("attachments/n1/qqqqqq-page.html"),
        fx.vault.join("attachments/n1/zzzzzz-other.html"),
    )
    .unwrap();
    assert_eq!(
        serve_html(&html_url(&stale), true, &fx.roots(), WINDOWS).status,
        404
    );
}

#[cfg(unix)]
#[test]
fn memry_html_refuses_a_link_out_of_the_vault() {
    let fx = fixture();
    let outside = fx.vault.parent().unwrap().join("evil.html");
    fs::write(&outside, "x").unwrap();
    let link = fx.vault.join("attachments/n1/abc123-evil.html");
    std::os::unix::fs::symlink(&outside, &link).unwrap();
    assert_eq!(
        serve_html(&html_url(&link), true, &fx.roots(), WINDOWS).status,
        404
    );
}

#[test]
fn a_link_in_an_embed_is_sent_to_a_new_window_which_the_shell_opens_in_the_browser() {
    let fx = fixture();
    let file = fx.vault.join("attachments/n1/abc123-links.html");
    let page = "<!doctype html><meta charset=\"utf-8\"><p>Ça <a href=\"https://example.com\">x</a>";
    fs::write(&file, page).unwrap();
    let served = serve_html(&html_url(&file), true, &fx.roots(), WINDOWS);
    assert_eq!(served.status, 200);
    let body = String::from_utf8(bytes_of(served)).unwrap();
    let script = body
        .strip_prefix(page)
        .expect("the document comes first, unchanged");
    assert_eq!(script, EMBED_LINK_SCRIPT);
    assert!(script.starts_with("<script>") && script.ends_with("</script>"));
    assert!(script.contains("a.target=\"_blank\""));
    // The embed's own policy is what lets the inline script run and the new window open.
    assert!(HTML_EMBED_CSP.contains("allow-popups"));
    assert!(HTML_EMBED_CSP.contains("'unsafe-inline'"));
}

#[test]
fn an_embed_that_is_not_utf8_is_served_unchanged() {
    let fx = fixture();
    let utf16 = fx.vault.join("attachments/n1/abc123-wide.html");
    let wide: Vec<u8> = [0xFF, 0xFE]
        .into_iter()
        .chain(
            "<a href=\"https://example.com\">x</a>"
                .encode_utf16()
                .flat_map(u16::to_le_bytes),
        )
        .collect();
    fs::write(&utf16, &wide).unwrap();
    let legacy = fx.vault.join("attachments/n1/abc123-legacy.htm");
    let turkish = b"<meta charset=windows-1254><p>\xFDstanbul</p>".to_vec();
    fs::write(&legacy, &turkish).unwrap();
    for (file, bytes) in [(utf16, wide), (legacy, turkish)] {
        let served = serve_html(&html_url(&file), true, &fx.roots(), WINDOWS);
        assert_eq!(served.status, 200);
        assert_eq!(bytes_of(served), bytes);
    }
}

#[test]
fn an_oversize_html_file_is_refused() {
    let fx = fixture();
    let big = fx.vault.join("attachments/n1/abc123-big.html");
    let file = fs::File::create(&big).unwrap();
    file.set_len(MAX_HTML_BYTES + 1).unwrap();
    let served = serve_html(&html_url(&big), true, &fx.roots(), WINDOWS);
    assert_eq!(served.status, 404);
    assert_eq!(served.failure.as_deref(), Some("TooLarge"));
}
