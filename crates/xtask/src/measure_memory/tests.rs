use super::processes::{Attribution, AttributionError};
use super::*;

fn strings(list: &[&str]) -> Vec<String> {
    list.iter().map(|s| (*s).to_owned()).collect()
}

#[test]
fn a_vault_that_is_not_a_bench_vault_is_refused() {
    let dir = tempfile::tempdir().expect("dir");
    std::fs::create_dir_all(dir.path().join(".memry")).expect(".memry");
    std::fs::write(
        dir.path().join(".memry/config.json"),
        r#"{"title":"Kaan's notes"}"#,
    )
    .expect("config");
    let vault = dir.path().to_string_lossy().into_owned();
    let error = run(&strings(&[
        "--app",
        "/nonexistent/memry-tauri",
        "--vault",
        &vault,
    ]))
    .expect_err("refused");
    assert!(error.contains("not a benchmark vault"), "{error}");
}

#[test]
fn the_flags_take_both_spellings_and_the_app_is_required() {
    let args = parse_args(&strings(&[
        "--",
        "--app",
        "/a/M.app",
        "--runs=2",
        "--idle",
        "5",
        "--tauri-appimage",
    ]))
    .expect("parsed");
    assert_eq!(
        (args.app, args.runs, args.idle_secs, args.tauri_appimage),
        (PathBuf::from("/a/M.app"), 2, 5, true)
    );
    assert!(parse_args(&strings(&["--runs", "2"])).is_err());
    assert!(parse_args(&strings(&["--app", "x", "--idle", "0"])).is_err());
}

#[test]
fn the_scenario_and_the_electron_flag_parse_and_exclude_the_appimage_flag() {
    let args = parse_args(&strings(&[
        "--app",
        "/a/M.app",
        "--electron",
        "--scenario=note",
    ]))
    .expect("parsed");
    assert_eq!((args.electron, args.scenario), (true, Scenario::Note));
    let default = parse_args(&strings(&["--app", "/a/M.app"])).expect("parsed");
    assert_eq!(
        (default.electron, default.scenario),
        (false, Scenario::Home)
    );
    assert!(parse_args(&strings(&["--app", "x", "--scenario", "settings"])).is_err());
    assert!(
        parse_args(&strings(&["--app", "x", "--electron", "--tauri-appimage"]))
            .is_err_and(|e| e.contains("exclude each other"))
    );
}

/// An Electron release's main process with its Chromium helpers, children of it on every OS.
#[test]
fn electron_helpers_are_summed_by_their_chromium_type() {
    let helper = |pid, name: &str, kind: &str| Proc {
        pid,
        parent: Some(10),
        name: name.to_owned(),
        cmd: format!("/x/{name} --type={kind} --user-data-dir=/tmp/p"),
        private_bytes: 0,
    };
    let procs = vec![
        Proc {
            pid: 10,
            parent: Some(1),
            name: "MemryNote".to_owned(),
            cmd: "/x/MemryNote --user-data-dir=/tmp/p".to_owned(),
            private_bytes: 0,
        },
        helper(11, "MemryNote Helper (Renderer)", "renderer"),
        helper(12, "MemryNote Helper (GPU)", "gpu-process"),
        helper(13, "MemryNote Helper", "utility"),
        helper(14, "MemryNote Helper (Renderer)", "renderer"),
        Proc {
            parent: Some(1),
            ..helper(30, "Other Helper (Renderer)", "renderer")
        },
    ];
    let without_root = &procs[1..];
    let partial = processes::attribute(without_root, 10, processes::Responsibility::NotUsed);
    let error = measure(without_root, 10, partial, |_| Some(1024 * 1024))
        .expect_err("renderers cannot replace the missing app");
    assert!(error.contains("pid 10"), "{error}");

    let attribution = processes::attribute(&procs, 10, processes::Responsibility::NotUsed);
    assert_eq!(attribution.pids, vec![10, 11, 12, 13, 14]);
    let mib = 1024 * 1024;
    let sample =
        measure(&procs, 10, attribution, |p| Some(u64::from(p.pid) * mib)).expect("sample");
    assert_eq!(
        Kind::ALL.map(|kind| sample.subtotal(kind)),
        [10 * mib, 25 * mib, 12 * mib, 13 * mib]
    );
}

/// A Tauri `note` run whose launch restored no readable note errors before it is measured;
/// one with the mark goes on to the measurement (which the stub, having no web view, fails).
#[cfg(unix)]
#[test]
fn a_tauri_note_run_without_a_readable_note_fails() {
    let dir = tempfile::tempdir().expect("dir");
    let stub = launch::stub_app(
        dir.path(),
        r#"echo "launch mark vault_open_ready at 1" >> "$MEMRY_TEST_LOG_DIR/main.log"
echo "[info] [Startup] renderer launch marks {\"noteReadableMs\":$1}" >> "$MEMRY_TEST_LOG_DIR/main.log"
exec sleep 30"#,
    );
    let note = NoteTab {
        id: "n1".into(),
        title: "One".into(),
    };
    let run = |mark: &str| {
        let target = Target {
            executable: stub.clone(),
            lead: vec![mark.into()],
            electron: false,
        };
        run_once(
            &target,
            dir.path(),
            launch::DEVICE,
            Duration::ZERO,
            Some(&note),
        )
    };
    let failed = run("null").expect_err("no readable note");
    assert!(failed.contains("was not restored"), "{failed}");
    let measured = run("715.0").expect_err("the stub has no web view");
    assert!(!measured.contains("was not restored"), "{measured}");
}

#[test]
fn subtotals_sum_by_kind_and_an_undercount_fails_the_run() {
    let proc = |pid, name: &str| Proc {
        pid,
        parent: Some(1),
        name: name.to_owned(),
        cmd: String::new(),
        private_bytes: 0,
    };
    let procs = vec![
        proc(10, "memry-tauri"),
        proc(20, "com.apple.WebKit.WebContent"),
        proc(21, "com.apple.WebKit.Networking"),
        proc(22, "com.apple.WebKit.GPU"),
    ];
    let all = |error| Attribution {
        pids: vec![10, 20, 21, 22],
        method: "tree+responsibility",
        error,
    };
    let mib = 1024 * 1024;
    let charge = |p: &Proc| Some(u64::from(p.pid) * mib);
    let sample = measure(&procs, 10, all(None), charge).expect("sample");
    assert_eq!(
        (
            sample.subtotal(Kind::App),
            sample.subtotal(Kind::WebView),
            sample.subtotal(Kind::Helper),
            sample.subtotal(Kind::Gpu),
            sample.total(),
        ),
        (10 * mib, 20 * mib, 21 * mib, 22 * mib, 73 * mib)
    );

    let without_gpu = measure(&procs[..3], 10, all(None), charge).expect("GPU exited");
    assert_eq!(without_gpu.total(), 51 * mib);

    let zero_app = measure(&procs, 10, all(None), |p| {
        Some(if p.pid == 10 { 0 } else { mib })
    });
    assert!(zero_app.is_err_and(|e| e.contains("pid 10")));

    let unreadable = measure(&procs, 10, all(None), |p| (p.pid != 22).then_some(mib));
    assert!(unreadable.is_err_and(|e| e.contains("pid 22")));

    let tree_only = Attribution {
        pids: vec![10],
        method: "tree",
        error: Some(AttributionError::NoResponsibleApi),
    };
    let error = measure(&procs, 10, tree_only, charge).expect_err("no web view");
    assert!(error.starts_with("NoResponsibleApi"), "{error}");
    let no_webview = Attribution {
        pids: vec![10, 21],
        method: "tree",
        error: None,
    };
    assert!(measure(&procs, 10, no_webview, charge).is_err());
}
