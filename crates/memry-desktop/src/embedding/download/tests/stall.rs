//! A host that stops sending but keeps the connection open.

use super::*;

/// The stall bound ends the download long before the deadline (4 h for the voice model), keeps
/// the bytes that arrived, and frees `ensuring` for an `ensure` that resumes with a `Range`.
#[tokio::test]
async fn a_stalled_body_ends_the_download_and_the_next_ensure_resumes() {
    let weights = bytes(8192, 18);
    let fake = Fake::start(&[("w.bin", weights.clone())], Mode::StallAfter(512)).await;
    let mut case = Case::new(&fake, vec![pin("w.bin", &weights)]);
    case.source.stall = Duration::from_millis(200);

    // A hang guard, well under the deadline `ensure` runs with.
    let error = tokio::time::timeout(Duration::from_secs(5), case.ensure())
        .await
        .expect("the stall bound did not end the download")
        .expect_err("stalled");
    assert!(
        matches!(&error, DownloadError::Stalled { file } if file == "w.bin"),
        "{error:?}"
    );
    let part = part_path(&case.path("w.bin"));
    assert_eq!(fs::metadata(&part).unwrap().len(), 512);

    *fake.mode.lock().unwrap() = Mode::Serve;
    case.ensure().await.expect("resumed");
    assert_eq!(fs::read(case.path("w.bin")).unwrap(), weights);
    assert!(!part.exists());
    assert_eq!(
        fake.seen(),
        [
            ("w.bin".to_owned(), None),
            ("w.bin".to_owned(), Some("bytes=512-".to_owned())),
        ]
    );
}
