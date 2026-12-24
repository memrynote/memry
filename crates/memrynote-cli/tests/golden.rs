//! The golden scenarios: this CLI against the output the TypeScript CLI recorded
//! (`tests/golden/generate.mjs`), plus the coverage check over its case labels: every manifest
//! entry needs a scenario step. The scenarios of `rust-only/` cover additions the TypeScript CLI
//! never had (#4862), so no generator runs them and their output is written by hand.

use std::collections::{BTreeSet, HashMap};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use memry_desktop::electron_import::profile::{HostOs, ProfileEnv};
use memrynote_cli::output::stringify;
use memrynote_cli::parse::parse_cli;
use memrynote_cli::{CliDeps, CliIo, run_cli};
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
    let mut files: Vec<_> = std::fs::read_dir(golden(dir))
        .expect("golden dir")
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

/// A step's output, and the `stdin` text it gives `--stdin-json`.
#[derive(Default)]
struct Captured {
    stdin: String,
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
    fn stdin(&mut self) -> Box<dyn Read + '_> {
        Box::new(self.stdin.as_bytes())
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
        version: env!("CARGO_PKG_VERSION").to_owned(),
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
    let failures = run_scenarios("");
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

/// Rerun with `MEMRY_GOLDEN_RECORD=1` to write `rust-only/expected/` from the Rust output, then
/// format it with `oxfmt` and check every recorded line before committing it: these scenarios
/// have no other oracle.
#[test]
fn rust_only_scenarios_match_their_recorded_output() {
    let failures = run_scenarios("rust-only/");
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

/// Runs each scenario of `<root>scenarios/` against `<root>expected/` and returns the failures.
/// `MEMRY_GOLDEN_RECORD` rewrites `rust-only/expected/` instead; the TypeScript CLI's expected
/// output comes from `generate.mjs` only.
fn run_scenarios(root: &str) -> Vec<String> {
    let record = root == "rust-only/" && std::env::var_os("MEMRY_GOLDEN_RECORD").is_some();
    let mut failures = Vec::new();
    let scenarios = json_files(&format!("{root}scenarios"));
    assert!(!scenarios.is_empty(), "no scenarios in {root}scenarios");
    for (file, scenario) in scenarios {
        let expected_path = golden(&format!("{root}expected")).join(&file);
        let steps = scenario["steps"].as_array().expect("steps");
        let expected = if record {
            Value::Null
        } else {
            read_json(&expected_path)
        };
        let expected_steps = match expected["steps"].as_array() {
            Some(expected_steps) => expected_steps.clone(),
            None if record => vec![Value::Null; steps.len()],
            None => panic!("{file}: expected/ has no steps"),
        };
        assert_eq!(
            steps.len(),
            expected_steps.len(),
            "{file}: expected/ is stale, run generate.mjs"
        );
        let mut recorded = Vec::new();
        let rig = rig(&scenario["registry"], &scenario["files"]);
        let mut aliases: Vec<(String, String)> = Vec::new();
        let mut ids = HashMap::new();
        for (index, (step, want)) in steps.iter().zip(&expected_steps).enumerate() {
            if !record {
                assert_eq!(step["argv"], want["argv"], "{file}: expected/ is stale");
            }
            let argv = strings(&expand(&step["argv"], &rig.dirs, &aliases));
            let mut io = Captured {
                stdin: step["stdin"].as_str().unwrap_or_default().to_owned(),
                ..Captured::default()
            };
            let exit = run_cli(&argv, &mut io, &rig.deps);
            let want_outputs = &want["outputs"];
            let got = (
                i64::from(exit),
                normalize(&io.stdout, &rig.dirs, &mut ids),
                normalize(&io.stderr, &rig.dirs, &mut ids),
            );
            let mut outputs = serde_json::Map::new();
            for path in step["outputs"].as_array().into_iter().flatten() {
                let path = path.as_str().expect("output path");
                let target = expand(&Value::String(path.to_owned()), &rig.dirs, &aliases);
                let digest = output_digest(target.as_str().expect("path"), &rig.dirs);
                outputs.insert(path.to_owned(), digest.map_or(Value::Null, Value::String));
            }
            if record {
                let mut entry = serde_json::json!({
                    "argv": step["argv"],
                    "exit": got.0,
                    "stdout": got.1,
                    "stderr": got.2,
                });
                if !outputs.is_empty() {
                    entry["outputs"] = Value::Object(outputs.clone());
                }
                recorded.push(entry);
            }
            let want = (
                want["exit"].as_i64().unwrap_or_default(),
                want["stdout"].as_str().unwrap_or_default().to_owned(),
                want["stderr"].as_str().unwrap_or_default().to_owned(),
            );
            if !record && got != want {
                failures.push(format!(
                    "{file} step {index} {argv:?}\n  want {want:?}\n  got  {got:?}"
                ));
            }
            for (path, got) in &outputs {
                let want = &want_outputs[path];
                if !record && got != want {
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
        if record {
            let name = scenario["name"].clone();
            let text = stringify(
                &serde_json::json!({ "name": name, "steps": recorded }),
                Some(2),
            );
            std::fs::write(&expected_path, format!("{text}\n")).expect("write expected");
        }
    }
    failures
}

fn manifest_keys() -> BTreeSet<String> {
    read_json(&golden("manifest.json"))
        .as_array()
        .expect("manifest")
        .iter()
        .map(|entry| entry["key"].as_str().expect("key").to_owned())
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
        .filter(|key| !steps.iter().any(|step| covers(key, step, &keys)))
        .collect();
    assert!(
        uncovered.is_empty(),
        "entries with no scenario step: {uncovered:?}"
    );
}

/// Every command is ported: no source file answers a command as missing from the build, and the
/// pending list of unported commands is gone.
#[test]
fn no_command_is_left_unported() {
    assert!(!golden("pending").exists(), "tests/golden/pending/ is back");
    let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let unported: Vec<_> = std::fs::read_dir(&src)
        .expect("src")
        .map(|entry| entry.expect("entry").path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "rs"))
        .filter(|path| {
            let text = std::fs::read_to_string(path).expect("source");
            text.contains("not_ported") || text.contains("not available in this build")
        })
        .collect();
    assert!(unported.is_empty(), "not-ported paths in {unported:?}");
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
