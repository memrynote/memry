//! `cargo xtask measure-memory`: the idle memory of the Tauri app and its web view processes,
//! replacing `apps/desktop/scripts/measure-memory.ts` (Electron `getAppMetrics`).
//!
//! Each run launches the app on a fresh profile ([`launch`]), waits for the vault to open,
//! idles, then sums the processes the app owns ([`processes`]): app, web view, GPU and helper
//! subtotals and the total, in MiB. `--scenario note` idles on a restored note tab
//! ([`scenario`]); `--electron` measures an Electron release the same way ([`electron`]).

pub mod electron;
pub mod interrupt;
pub mod launch;
pub mod processes;
pub mod scenario;

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::{Value, json};

use processes::{Kind, Proc};
use scenario::{NoteTab, Scenario};

pub const USAGE: &str = "usage: cargo xtask measure-memory --app <path> [--vault <dir>] [--scenario home|note] [--runs 3] [--idle 60] [--out <file.json>] [--tauri-appimage | --electron]";

#[derive(Debug, PartialEq, Eq)]
pub struct Args {
    pub app: PathBuf,
    pub vault: Option<PathBuf>,
    pub runs: usize,
    pub idle_secs: u64,
    pub out: Option<PathBuf>,
    pub tauri_appimage: bool,
    pub scenario: Scenario,
    /// `--app` is an Electron release ([`electron`]).
    pub electron: bool,
}

/// `--flag value` or `--flag=value`, after the `--` that `pnpm bench:memory -- ...` passes on.
pub fn parse_args(args: &[String]) -> Result<Args, String> {
    let args = match args {
        [first, rest @ ..] if first == "--" => rest,
        _ => args,
    };
    let (mut app, mut vault, mut out) = (None, None, None);
    let (mut runs, mut idle_secs, mut tauri_appimage, mut electron) = (3, 60, false, false);
    let mut scenario = Scenario::Home;
    let positive = |flag: &str, value: String| {
        value
            .parse::<u64>()
            .ok()
            .filter(|n| *n >= 1)
            .ok_or(format!("{flag} must be an integer >= 1"))
    };
    let mut rest = args.iter();
    while let Some(arg) = rest.next() {
        let (flag, inline) = match arg.split_once('=') {
            Some((flag, value)) => (flag, Some(value.to_owned())),
            None => (arg.as_str(), None),
        };
        if inline.is_none() && matches!(flag, "--tauri-appimage" | "--electron") {
            electron |= flag == "--electron";
            tauri_appimage |= flag == "--tauri-appimage";
            continue;
        }
        let value = inline
            .or_else(|| rest.next().cloned())
            .ok_or(format!("{flag} needs a value\n{USAGE}"))?;
        match flag {
            "--app" => app = Some(PathBuf::from(value)),
            "--vault" => vault = Some(PathBuf::from(value)),
            "--out" => out = Some(PathBuf::from(value)),
            "--runs" => runs = positive(flag, value)? as usize,
            "--idle" => idle_secs = positive(flag, value)?,
            "--scenario" => scenario = Scenario::parse(&value)?,
            other => return Err(format!("unknown argument: {other}\n{USAGE}")),
        }
    }
    if tauri_appimage && electron {
        return Err(format!(
            "--tauri-appimage and --electron exclude each other\n{USAGE}"
        ));
    }
    Ok(Args {
        app: app.ok_or(format!("--app is required\n{USAGE}"))?,
        vault,
        runs,
        idle_secs,
        out,
        tauri_appimage,
        scenario,
        electron,
    })
}

/// One process of a sample.
#[derive(Debug, Clone)]
pub struct Measured {
    pub pid: u32,
    pub name: String,
    pub kind: Kind,
    pub bytes: u64,
}

#[derive(Debug)]
pub struct Sample {
    pub processes: Vec<Measured>,
    pub method: &'static str,
    pub warnings: Vec<String>,
    pub ready_ms: u128,
}

impl Sample {
    pub fn subtotal(&self, kind: Kind) -> u64 {
        self.processes
            .iter()
            .filter(|p| p.kind == kind)
            .map(|p| p.bytes)
            .sum()
    }

    pub fn total(&self) -> u64 {
        self.processes.iter().map(|p| p.bytes).sum()
    }
}

/// The processes `root` owns in `procs`, each with its kind and charge. An undercount fails the
/// run rather than entering the median: a process that cannot be read, or no web view process
/// at all (with `NoResponsibleApi`, the macOS XPC services were not found).
pub fn measure(
    procs: &[Proc],
    root: u32,
    attribution: processes::Attribution,
    charged: impl Fn(&Proc) -> Option<u64>,
) -> Result<Sample, String> {
    let mut measured = Vec::new();
    for pid in attribution.pids {
        let Some(proc) = procs.iter().find(|p| p.pid == pid) else {
            continue;
        };
        let bytes =
            charged(proc).ok_or_else(|| format!("pid {pid} ({}) could not be read", proc.name))?;
        measured.push(Measured {
            pid,
            name: proc.name.clone(),
            kind: processes::classify(root, proc),
            bytes,
        });
    }
    if !measured.iter().any(|p| p.pid == root && p.bytes > 0) {
        return Err(format!("app pid {root} has no positive memory charge"));
    }
    if !measured.iter().any(|p| p.kind == Kind::WebView) {
        return Err(match attribution.error {
            Some(error) => error.to_string(),
            None => "no web view process was attributed to the app".to_owned(),
        });
    }
    Ok(Sample {
        processes: measured,
        method: attribution.method,
        warnings: Vec::new(),
        ready_ms: 0,
    })
}

fn mib(bytes: u64) -> f64 {
    (bytes as f64 / 1024.0 / 1024.0 * 10.0).round() / 10.0
}

fn median(mut values: Vec<u64>) -> u64 {
    values.sort_unstable();
    let mid = values.len() / 2;
    if values.len() % 2 == 1 {
        values[mid]
    } else {
        (values[mid - 1] + values[mid]) / 2
    }
}

fn subtotals_json(subtotal: impl Fn(Kind) -> u64, total: u64) -> Value {
    let mut map = serde_json::Map::new();
    for kind in Kind::ALL {
        map.insert(format!("{}MiB", kind.label()), json!(mib(subtotal(kind))));
    }
    map.insert("totalMiB".to_owned(), json!(mib(total)));
    Value::Object(map)
}

/// The JSON report: per run the processes and subtotals, and the median of each subtotal.
pub fn report(args: &Args, vault: &std::path::Path, samples: &[Sample]) -> Value {
    let runs: Vec<Value> = samples
        .iter()
        .map(|sample| {
            json!({
                "readyMs": sample.ready_ms,
                "attribution": sample.method,
                "warnings": sample.warnings,
                "subtotals": subtotals_json(|kind| sample.subtotal(kind), sample.total()),
                "processes": sample.processes.iter().map(|p| json!({
                    "pid": p.pid,
                    "name": p.name,
                    "kind": p.kind.label(),
                    "MiB": mib(p.bytes),
                })).collect::<Vec<_>>(),
            })
        })
        .collect();
    let median_of = |of: &dyn Fn(&Sample) -> u64| median(samples.iter().map(of).collect());
    json!({
        "meta": {
            "measuredAt": chrono::Utc::now().to_rfc3339(),
            "platform": std::env::consts::OS,
            "arch": std::env::consts::ARCH,
            "metric": METRIC,
            "build": if args.electron { "electron" } else { "tauri" },
            "scenario": args.scenario.label(),
            // The Electron `note` run restores its tab over CDP, so its debug port stays open.
            "debugPortOpen": args.electron && args.scenario == Scenario::Note,
            "app": args.app,
            "vault": vault,
            "runs": args.runs,
            "idleSeconds": args.idle_secs,
        },
        "median": subtotals_json(|kind| median_of(&|s| s.subtotal(kind)), median_of(&|s| s.total())),
        "runs": runs,
    })
}

const METRIC: &str = if cfg!(target_os = "macos") {
    "ri_phys_footprint"
} else if cfg!(windows) {
    "PrivateUsage"
} else {
    "Pss"
};

/// The binary a run starts: its path, the arguments it needs first, and which app it is.
struct Target {
    executable: PathBuf,
    lead: Vec<OsString>,
    electron: bool,
}

fn start(
    target: &Target,
    profile: &Path,
    device: &str,
    debug_port: Option<u16>,
) -> Result<launch::Running, String> {
    let (args, ready_line) = if target.electron {
        let args = electron::prepare(profile, device, &target.lead, debug_port)
            .map_err(|e| format!("electron profile: {e}"))?;
        (args, electron::READY_LINE)
    } else {
        (target.lead.clone(), launch::READY_LINE)
    };
    launch::launch(&target.executable, &args, profile, device, ready_line)
}

/// The id of the note titled `title`. A vault the app never indexed has none yet: one discarded
/// launch opens it and waits until the note is in `data.db`.
fn indexed_note(
    target: &Target,
    vault: &Path,
    device: &str,
    title: &str,
) -> Result<String, String> {
    if let Some(id) = scenario::note_id(vault, title, target.electron) {
        return Ok(id);
    }
    println!("  warm-up launch: indexing the vault for the note {title:?}");
    let profile = launch::fresh_profile(vault).map_err(|e| format!("profile: {e}"))?;
    let mut app = start(target, profile.path(), device, None)?;
    let id = (|| -> Result<String, String> {
        app.wait_ready()?;
        let started = std::time::Instant::now();
        loop {
            if let Some(id) = scenario::note_id(vault, title, target.electron) {
                return Ok(id);
            }
            if started.elapsed() > INDEX_DEADLINE {
                return Err(format!("the app never indexed the note {title:?}"));
            }
            app.idle(Duration::from_millis(500))?;
        }
    })();
    if let Some(warning) = app.quit() {
        println!("    warning: {warning}");
    }
    id
}

const INDEX_DEADLINE: Duration = Duration::from_secs(300);
/// The Tauri renderer logs its marks at most 8 s after `load`; Electron's editor shows the note
/// within seconds of the reload.
const NOTE_DEADLINE: Duration = Duration::from_secs(60);

fn run_once(
    target: &Target,
    vault: &Path,
    device: &str,
    idle: Duration,
    note: Option<&NoteTab>,
) -> Result<Sample, String> {
    // Removed when this returns, after the quit, on success and failure alike.
    let profile = launch::fresh_profile(vault).map_err(|e| format!("profile: {e}"))?;
    let entries =
        note.map(|note| scenario::entries(vault, note, chrono::Utc::now().timestamp_millis()));
    let mut debug_port = None;
    if let Some(entries) = &entries {
        if target.electron {
            debug_port = Some(electron::free_port().map_err(|e| format!("debug port: {e}"))?);
        } else {
            scenario::write_pending(profile.path(), entries)
                .map_err(|e| format!("tab state: {e}"))?;
        }
    }
    let mut app = start(target, profile.path(), device, debug_port)?;
    let sampled = (|| -> Result<Sample, String> {
        let ready = app.wait_ready()?;
        // The `note` sample idles only once the note is open and readable.
        if let (Some(note), Some(entries)) = (note, &entries) {
            match debug_port {
                Some(port) => electron::prime(port, entries, &note.title, &mut app, NOTE_DEADLINE)?,
                None => app
                    .wait_log(
                        "renderer launch marks",
                        NOTE_DEADLINE,
                        scenario::note_readable,
                    )
                    .map(drop)?,
            }
        }
        app.idle(idle)?;
        let root = app.pid();
        let procs = processes::snapshot();
        let attribution =
            processes::with_responsibility(|source| processes::attribute(&procs, root, source));
        let mut sample = measure(&procs, root, attribution, processes::charged_bytes)?;
        sample.ready_ms = ready.as_millis();
        Ok(sample)
    })();
    let quit_warning = app.quit();
    let mut sample = sampled?;
    sample.warnings.extend(quit_warning);
    Ok(sample)
}

pub fn run(args: &[String]) -> Result<(), String> {
    let args = parse_args(args)?;
    let device = launch::device(std::env::var("MEMRY_DEVICE").ok().as_deref())?;
    let target = if args.electron {
        let (executable, lead) = electron::resolve(&args.app)?;
        Target {
            executable,
            lead,
            electron: true,
        }
    } else {
        Target {
            executable: launch::resolve_executable(&args.app, args.tauri_appimage)?,
            lead: Vec::new(),
            electron: false,
        }
    };
    let vault = args
        .vault
        .clone()
        .or_else(crate::seed::default_bench_vault)
        .ok_or("no home folder: pass --vault")?;
    let vault = std::path::absolute(&vault).map_err(|e| format!("{}: {e}", vault.display()))?;
    // The app writes the vault's `.memry/` databases: never a real vault.
    if !crate::seed::is_bench_vault(&vault) {
        return Err(format!(
            "{} is not a benchmark vault; seed one first (cargo xtask seed bench --vault <dir>)",
            vault.display()
        ));
    }
    interrupt::install();
    let note = match args.scenario {
        Scenario::Home => None,
        Scenario::Note => {
            let title = scenario::first_note_title(&vault)?;
            let id = indexed_note(&target, &vault, &device, &title)?;
            Some(NoteTab { id, title })
        }
    };
    println!(
        "measure-memory: {} on {}, scenario {}, {} run(s), {} s idle, metric {METRIC}",
        target.executable.display(),
        vault.display(),
        args.scenario.label(),
        args.runs,
        args.idle_secs
    );
    let mut samples = Vec::new();
    for run in 1..=args.runs {
        let sample = run_once(
            &target,
            &vault,
            &device,
            Duration::from_secs(args.idle_secs),
            note.as_ref(),
        )?;
        println!(
            "  run {run}: total {:.1} MiB (app {:.1}, webview {:.1}, gpu {:.1}, helper {:.1}; {} processes, {}; vault ready after {} ms)",
            mib(sample.total()),
            mib(sample.subtotal(Kind::App)),
            mib(sample.subtotal(Kind::WebView)),
            mib(sample.subtotal(Kind::Gpu)),
            mib(sample.subtotal(Kind::Helper)),
            sample.processes.len(),
            sample.method,
            sample.ready_ms,
        );
        for warning in &sample.warnings {
            println!("    warning: {warning}");
        }
        samples.push(sample);
    }
    let report = report(&args, &vault, &samples);
    println!("median MiB: {}", report["median"]);
    if let Some(out) = &args.out {
        if let Some(parent) = out.parent().filter(|p| !p.as_os_str().is_empty()) {
            std::fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", parent.display()))?;
        }
        let text = serde_json::to_string_pretty(&report).map_err(|e| e.to_string())?;
        std::fs::write(out, text + "\n").map_err(|e| format!("{}: {e}", out.display()))?;
        println!("wrote {}", out.display());
    }
    Ok(())
}

#[cfg(test)]
mod tests;
