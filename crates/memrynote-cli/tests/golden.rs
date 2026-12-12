//! The golden scenarios: this CLI against the output the TypeScript CLI recorded
//! (`tests/golden/generate.mjs`), plus the coverage ratchet over its case labels.
//!
//! `pending/<group>.json` lists the manifest entries without a Rust port. It may only shrink: CI
//! holds it to the base branch's (`generate.mjs --pending-base`). Every other entry needs a
//! scenario step.

use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use memry_desktop::electron_import::profile::{HostOs, ProfileEnv};
use memrynote_cli::output::stringify;
use memrynote_cli::parse::parse_cli;
use memrynote_cli::{CliDeps, CliIo, not_ported, run_cli};
use regex::Regex;
use serde_json::Value;
use sha2::{Digest, Sha256};

fn golden(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("golden")
        .join(name)
}

fn read_json(path: &Path) -> Value {
    let text = std::fs::read_to_string(path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    serde_json::from_str(&text).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

/// The files of a golden folder with extension `ext`, sorted by name.
fn files(dir: &str, ext: &str) -> Vec<PathBuf> {
    // `pending/` is gone once every group is ported: git drops the empty folder.
    let entries = match std::fs::read_dir(golden(dir)) {
        Err(e) if dir == "pending" && e.kind() == std::io::ErrorKind::NotFound => {
            return Vec::new();
        }
        entries => entries.expect("golden dir"),
    };
    let mut files: Vec<_> = entries
        .map(|entry| entry.expect("entry").path())
        .filter(|path| path.extension().is_some_and(|e| e == ext))
        .collect();
    files.sort();
    files
}

fn json_files(dir: &str) -> Vec<(String, Value)> {
    files(dir, "json")
        .iter()
        .map(|path| {
            let name = path
                .file_name()
                .expect("name")
                .to_string_lossy()
                .into_owned();
            (name, read_json(path))
        })
        .collect()
}

fn strings(value: &Value) -> Vec<String> {
    value
        .as_array()
        .expect("array")
        .iter()
        .map(|item| item.as_str().expect("string").to_owned())
        .collect()
}

struct Dirs {
    tmp: String,
    vault: String,
    home: String,
}

/// `expandTokens` of `normalize.mjs`.
fn expand(value: &Value, dirs: &Dirs, aliases: &[(String, String)]) -> Value {
    match value {
        Value::String(text) => {
            let mut out = text.clone();
            let named = [
                ("tmp", &dirs.tmp),
                ("vault", &dirs.vault),
                ("home", &dirs.home),
            ];
            for (name, replacement) in named
                .into_iter()
                .map(|(n, r)| (n.to_owned(), r.clone()))
                .chain(aliases.iter().cloned())
            {
                out = out.replace(&format!("{{{name}}}"), &replacement);
            }
            Value::String(out)
        }
        Value::Array(items) => {
            Value::Array(items.iter().map(|i| expand(i, dirs, aliases)).collect())
        }
        Value::Object(map) => Value::Object(
            map.iter()
                .map(|(k, v)| (k.clone(), expand(v, dirs, aliases)))
                .collect(),
        ),
        other => other.clone(),
    }
}

/// A uuid, a Rust note id, or a whole run of nanoid characters (group 1) that [`ID_RUN`] names an
/// id (`normalize.mjs`).
static UUID: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|(?-u:\b)[0-9a-f]{32}(?-u:\b)|([A-Za-z0-9_-]+)",
    )
    .expect("regex")
});
/// The id rules of `id-rules/<group>.txt`, which `normalize.mjs` reads too: one regex per line, `#`
/// starts a comment. A rule names an id only as a whole run (`^(?:...)$`), so both of its ends are
/// bounded.
static ID_RUN: LazyLock<Regex> = LazyLock::new(|| {
    let rules: Vec<String> = files("id-rules", "txt")
        .iter()
        .flat_map(|path| {
            let text =
                std::fs::read_to_string(path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
            text.lines()
                .map(str::trim)
                .filter(|line| !line.is_empty() && !line.starts_with('#'))
                .map(|rule| format!("(?:{rule})"))
                .collect::<Vec<_>>()
        })
        .collect();
    Regex::new(&format!("^(?:{})$", rules.join("|"))).expect("id rule regex")
});
static ISO: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]+)?(?:Z|[+-][0-9]{2}:[0-9]{2})")
        .expect("regex")
});
static MS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?-u:\b)[0-9]{13}(?-u:\b)").expect("regex"));
static DURATION: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#""durationMs":( ?)[0-9]+"#).expect("regex"));
static BELOW_TOKEN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"<(?:vault|home|tmp)>(?:(?:\\\\|\\|/)[^\\/"'\s]+)+"#).expect("regex")
});

/// `normalize` of `normalize.mjs`. `ids` lives for one scenario.
fn normalize(text: &str, dirs: &Dirs, ids: &mut HashMap<String, String>) -> String {
    let mut out = text.to_owned();
    for (token, dir) in [
        ("<vault>", &dirs.vault),
        ("<home>", &dirs.home),
        ("<tmp>", &dirs.tmp),
    ] {
        let escaped = stringify(&Value::String(dir.clone()), None);
        out = out.replace(&escaped[1..escaped.len() - 1], token);
        out = out.replace(dir.as_str(), token);
    }
    out = BELOW_TOKEN
        .replace_all(&out, |caps: &regex::Captures<'_>| {
            caps[0].replace(r"\\", "/").replace('\\', "/")
        })
        .into_owned();
    let text = out.clone();
    out = UUID
        .replace_all(&text, |caps: &regex::Captures<'_>| {
            // A bare 21-character JSON key (`restoreSessionOnStart`) is a name, not an id; a
            // prefixed id (`note_...`) stays an id as a key too.
            if caps.get(1).is_some_and(|run| {
                let key = run.len() == 21 && text[run.end()..].starts_with("\":");
                !ID_RUN.is_match(run.as_str()) || key
            }) {
                return caps[0].to_owned();
            }
            let next = format!("<id{}>", ids.len() + 1);
            ids.entry(caps[0].to_owned()).or_insert(next).clone()
        })
        .into_owned();
    let out = ISO.replace_all(&out, "<iso>");
    let out = MS.replace_all(&out, "<ms>");
    DURATION
        .replace_all(&out, r#""durationMs":${1}<duration>"#)
        .into_owned()
}

#[derive(Default)]
struct Captured {
    stdout: String,
    stderr: String,
}

impl CliIo for Captured {
    fn out(&mut self, line: &str) {
        self.stdout.push_str(line);
        self.stdout.push('\n');
    }
    fn err(&mut self, line: &str) {
        self.stderr.push_str(line);
        self.stderr.push('\n');
    }
}

/// A scenario's temp folder, laid out as generate.mjs lays it out.
struct Rig {
    _dir: tempfile::TempDir,
    dirs: Dirs,
    deps: CliDeps,
}

/// A profile search that finds nothing: the migration guard never blocks a scenario, and never
/// reads the host's real Electron profile.
fn no_profile(tmp: &Path) -> ProfileEnv {
    ProfileEnv {
        app_data: tmp.join("home"),
        override_dir: Some(tmp.join("no-electron-profile")),
        host: HostOs::current(),
    }
}

fn rig(registry: &Value, files: &Value) -> Rig {
    let dir = tempfile::Builder::new()
        .prefix("memrynote-golden-")
        .tempdir()
        .expect("tempdir");
    // generate.mjs works under the real path (macOS `/var` is `/private/var`).
    #[cfg(unix)]
    let tmp = dir.path().canonicalize().expect("canonical tmp");
    #[cfg(not(unix))]
    let tmp = dir.path().to_path_buf();
    let path_text = |p: &Path| p.to_str().expect("utf-8 temp path").to_owned();
    let dirs = Dirs {
        tmp: path_text(&tmp),
        vault: path_text(&tmp.join("vault")),
        home: path_text(&tmp.join("home")),
    };
    let appdata = tmp.join("appdata");
    for path in [&tmp.join("vault"), &tmp.join("home"), &appdata] {
        std::fs::create_dir(path).expect("mkdir");
    }
    for (file, text) in files.as_object().into_iter().flatten() {
        let target = file
            .split('/')
            .fold(tmp.clone(), |path, part| path.join(part));
        std::fs::create_dir_all(target.parent().expect("parent")).expect("mkdir");
        std::fs::write(&target, text.as_str().expect("file text")).expect("write file");
    }
    if !registry.is_null() {
        let config = stringify(&expand(registry, &dirs, &[]), Some(2));
        std::fs::write(appdata.join("memry-config.json"), config).expect("write registry");
    }
    let deps = CliDeps {
        data_dir: Some(appdata),
        cwd: tmp.clone(),
        home: Some(tmp.join("home")),
        electron_profile: Some(no_profile(&tmp)),
    };
    Rig {
        _dir: dir,
        dirs,
        deps,
    }
}

fn js_string(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        other => stringify(other, None),
    }
}

/// `outputDigest` of `generate.mjs`: the SHA-256 of the file's normalized text with each date
/// `<date>`, `None` when the step left no file.
fn output_digest(path: &str, dirs: &Dirs) -> Option<String> {
    static DATE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"[0-9]{4}-[0-9]{2}-[0-9]{2}").expect("regex"));
    let bytes = std::fs::read(path).ok()?;
    let text = normalize(&String::from_utf8_lossy(&bytes), dirs, &mut HashMap::new());
    Some(hex::encode(Sha256::digest(
        DATE.replace_all(&text, "<date>").as_bytes(),
    )))
}

#[test]
fn scenarios_match_the_typescript_cli() {
    let mut failures = Vec::new();
    let scenarios = json_files("scenarios");
    assert!(!scenarios.is_empty(), "no scenarios");
    for (file, scenario) in scenarios {
        let expected = read_json(&golden("expected").join(&file));
        let expected_steps = expected["steps"].as_array().expect("expected steps");
        let steps = scenario["steps"].as_array().expect("steps");
        assert_eq!(
            steps.len(),
            expected_steps.len(),
            "{file}: expected/ is stale, run generate.mjs"
        );
        let rig = rig(&scenario["registry"], &scenario["files"]);
        let mut aliases: Vec<(String, String)> = Vec::new();
        let mut ids = HashMap::new();
        for (index, (step, want)) in steps.iter().zip(expected_steps).enumerate() {
            assert_eq!(step["argv"], want["argv"], "{file}: expected/ is stale");
            let argv = strings(&expand(&step["argv"], &rig.dirs, &aliases));
            let mut io = Captured::default();
            let exit = run_cli(&argv, &mut io, &rig.deps);
            let want_outputs = &want["outputs"];
            let got = (
                i64::from(exit),
                normalize(&io.stdout, &rig.dirs, &mut ids),
                normalize(&io.stderr, &rig.dirs, &mut ids),
            );
            let want = (
                want["exit"].as_i64().expect("exit"),
                want["stdout"].as_str().expect("stdout").to_owned(),
                want["stderr"].as_str().expect("stderr").to_owned(),
            );
            if got != want {
                failures.push(format!(
                    "{file} step {index} {argv:?}\n  want {want:?}\n  got  {got:?}"
                ));
            }
            for path in step["outputs"].as_array().into_iter().flatten() {
                let path = path.as_str().expect("output path");
                let target = expand(&Value::String(path.to_owned()), &rig.dirs, &aliases);
                let got = output_digest(target.as_str().expect("path"), &rig.dirs);
                let want = want_outputs[path].as_str();
                if got.as_deref() != want {
                    failures.push(format!(
                        "{file} step {index} {argv:?} output {path}\n  want {want:?}\n  got  {got:?}"
                    ));
                }
            }
            if let Some(capture) = step["capture"].as_object() {
                let output: Value = serde_json::from_str(&io.stdout).expect("captured JSON");
                for (alias, path) in capture {
                    let value = path.as_str().expect("capture path").split('.').fold(
                        &output,
                        |value, key| match value {
                            Value::Array(items) => &items[key.parse::<usize>().expect("index")],
                            other => &other[key],
                        },
                    );
                    aliases.push((alias.clone(), js_string(value)));
                }
            }
            if let Some(ms) = step["sleepMs"].as_u64() {
                std::thread::sleep(std::time::Duration::from_millis(ms));
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

fn manifest_keys() -> BTreeSet<String> {
    read_json(&golden("manifest.json"))
        .as_array()
        .expect("manifest")
        .iter()
        .map(|entry| entry["key"].as_str().expect("key").to_owned())
        .collect()
}

/// Every `pending/<group>.json`, by file name.
fn pending_files() -> Vec<(String, Vec<String>)> {
    json_files("pending")
        .into_iter()
        .map(|(file, value)| (file, strings(&value)))
        .collect()
}

fn pending() -> Vec<String> {
    pending_files()
        .into_iter()
        .flat_map(|(_, keys)| keys)
        .collect()
}

/// The command words of a step: command, subcommand and positionals, without the global
/// `--vault <path>` and `--json`.
fn words(argv: &[String]) -> Vec<String> {
    let parsed = parse_cli(argv);
    [parsed.command, parsed.subcommand]
        .into_iter()
        .flatten()
        .chain(parsed.positionals)
        .collect()
}

/// Whether a step's words start with `key`'s. A `<word>` in the key (`search <text>`) stands for
/// any word that does not make another key (`search stats`).
fn covers(key: &str, step: &[String], keys: &BTreeSet<String>) -> bool {
    let key: Vec<&str> = key.split(' ').collect();
    step.len() >= key.len()
        && key.iter().zip(step).enumerate().all(|(at, (want, word))| {
            if want.starts_with('<') && want.ends_with('>') {
                !keys.contains(&[&step[..at], std::slice::from_ref(word)].concat().join(" "))
            } else {
                want == word
            }
        })
}

#[test]
fn every_manifest_entry_has_a_scenario_step() {
    let pending: BTreeSet<String> = pending().into_iter().collect();
    let steps: Vec<Vec<String>> = json_files("scenarios")
        .iter()
        .flat_map(|(_, scenario)| {
            scenario["steps"]
                .as_array()
                .expect("steps")
                .iter()
                .map(|step| words(&strings(&step["argv"])))
                .collect::<Vec<_>>()
        })
        .collect();
    let keys = manifest_keys();
    let uncovered: Vec<_> = keys
        .iter()
        .filter(|key| !pending.contains(*key))
        .filter(|key| !steps.iter().any(|step| covers(key, step, &keys)))
        .collect();
    assert!(
        uncovered.is_empty(),
        "entries with no scenario step: {uncovered:?}"
    );
}

#[test]
fn pending_is_sorted_by_group_and_in_the_manifest() {
    for (file, keys) in pending_files() {
        let mut sorted = keys.clone();
        sorted.sort();
        sorted.dedup();
        assert_eq!(keys, sorted, "{file} is sorted and has no duplicates");
        let group = file.trim_end_matches(".json");
        let strays: Vec<_> = keys
            .iter()
            .filter(|key| key.split(' ').next() != Some(group))
            .collect();
        assert!(
            strays.is_empty(),
            "{file} holds other groups' entries: {strays:?}"
        );
    }
    let pending = pending();
    let keys = manifest_keys();
    let unknown: Vec<_> = pending.iter().filter(|key| !keys.contains(*key)).collect();
    assert!(
        unknown.is_empty(),
        "pending entries not in the manifest: {unknown:?}"
    );
}

#[test]
fn every_pending_entry_is_not_ported() {
    let rig = rig(&Value::Null, &Value::Null);
    let wrong: Vec<_> = pending()
        .into_iter()
        .filter_map(|key| {
            let argv: Vec<String> = ["--vault", rig.dirs.vault.as_str()]
                .into_iter()
                .chain(key.split(' '))
                .map(str::to_owned)
                .collect();
            let mut io = Captured::default();
            let exit = run_cli(&argv, &mut io, &rig.deps);
            let want = format!("{}\n", not_ported(&parse_cli(&argv)).0);
            (exit != 1 || io.stderr != want || !io.stdout.is_empty()).then_some(key)
        })
        .collect();
    assert!(wrong.is_empty(), "pending entries that run: {wrong:?}");
}

/// Where the Rust CLI does not print what the TypeScript CLI printed, and why. Each entry names
/// its approval and has a test of its own that pins the Rust behaviour.
#[test]
fn every_deliberate_difference_is_described_and_approved() {
    for entry in json_files("deliberate-differences")
        .iter()
        .flat_map(|(_, entries)| entries.as_array().expect("a list"))
    {
        for field in ["case", "typescript", "rust", "approval", "test"] {
            let text = entry[field].as_str().unwrap_or_default();
            assert!(!text.trim().is_empty(), "{entry}: no {field}");
        }
    }
}

#[test]
fn normalization_matches_the_generator() {
    let cases = json_files("normalize-cases");
    assert!(!cases.is_empty(), "no normalize cases");
    for case in cases
        .iter()
        .flat_map(|(_, cases)| cases.as_array().expect("cases"))
    {
        let dirs = &case["dirs"];
        let dirs = Dirs {
            tmp: dirs["tmp"].as_str().expect("tmp").to_owned(),
            vault: dirs["vault"].as_str().expect("vault").to_owned(),
            home: dirs["home"].as_str().expect("home").to_owned(),
        };
        let input = case["input"].as_str().expect("input");
        assert_eq!(
            normalize(input, &dirs, &mut HashMap::new()),
            case["output"].as_str().expect("output"),
            "{input}"
        );
    }
}
