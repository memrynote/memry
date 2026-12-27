//! The `memrynote` command line (Step 35, #3552): the TypeScript CLI of `apps/cli` on the
//! desktop services, with the same commands, flags, output bytes and exit codes.
//!
//! `run.ts` and `cli-support.ts` are the source of truth until Step 43 freezes them. The golden
//! scenarios in `tests/golden/` hold this crate to their output byte for byte.

pub mod console;
mod context;
mod migrate_installer;
pub mod output;
pub mod parse;
pub mod shim;
mod values;

// The modules of each command group of `route`, one block per group in `group`'s order, so a port
// adds its modules to its own block and no other port's lines.

// agent
mod agent;

// bookmarks
mod bookmarks;

// calendar
mod calendar;
mod calendar_extras;
mod calendar_ics;

// canvas
mod canvas;

// folder-view
mod folder_view;

// folders
mod folders;

// graph

// home-pages
mod home_pages;

// icons
mod icons;

// import
mod import;

// inbox
mod inbox;
mod inbox_capture;
mod inbox_filing;
mod inbox_reads;

// journal
mod journal;

// locale
mod locale;

// notes
mod export;
mod export_pdf;
mod note_attachments;
mod note_import;
mod note_lines;
mod note_links;
mod note_record;
mod note_tools;
mod note_versions;
mod notes;
mod notes_write;

// projects
mod project_links;
mod projects;

// properties
mod properties;
mod property_options;

// readwise
mod readwise;

// reminders
mod reminders;

// saved-filters
mod saved_filters;

// search
mod search;
mod search_text;

// settings
mod settings;

// sync
mod sync;

// tags
mod tag_categories;
mod tag_fields;
mod tag_schema;
mod tags;

// tasks
mod task_reads;
mod task_writes;
mod tasks;

// templates
mod templates;

// vault
mod registry;
mod vault;
mod vault_admin;

use std::ffi::OsString;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::Arc;

use memry_core::api::auth::LocalDevice;
use memry_desktop::electron_import::profile::ProfileEnv;
use memry_desktop::launch_env::LaunchEnv;
use memry_desktop::paths::{AppPaths, default_data_dir, profile_identifier};
use memry_desktop::registry::{AppConfig, CONFIG_FILE, VaultRegistry};

use memry_desktop::session::{HeadlessDomain, HeadlessWriter};

use crate::context::VaultContext;
use crate::parse::ParsedCli;

/// The `identifier` of `apps/desktop/src-tauri/tauri.conf.json` (`build.rs`).
pub const BASE_IDENTIFIER: &str = env!("MEMRYNOTE_BASE_IDENTIFIER");

/// The usage line of `route` in `apps/cli/src/run.ts`.
const USAGE: &str = "Usage: memrynote [--vault <path>] <vault|notes|folders|properties|folder-view|tasks|projects|inbox|journal|tags|settings|locale|reminders|templates|bookmarks|saved-filters|calendar|sync|agent|graph|search|canvas|home-pages|icons|import|readwise>";

/// How a domain command opens the vault: full [`HeadlessDomain`] (including `index.db`), or
/// `DataOnly` (`data.db` + `device-id.pub`, skipping `index.db` completely).
enum DomainRun {
    Full(fn(&ParsedCli, &mut dyn CliIo, &VaultContext, &HeadlessDomain) -> CliResult),
    DataOnly(fn(&ParsedCli, &mut dyn CliIo, &VaultContext, &LocalDevice) -> CliResult),
}

/// How one command opens the vault, with the runner that takes what that open gives, so a
/// runner never meets an open it did not ask for.
enum Opener {
    /// [`context::open`]: no device, nothing but core reads and the open's own records.
    Read(fn(&ParsedCli, &mut dyn CliIo, &VaultContext) -> CliResult),
    /// [`context::open_writer`]: the app's note, folder and tag operations.
    Writer(fn(&ParsedCli, &mut dyn CliIo, &VaultContext, &HeadlessWriter) -> CliResult),
    /// [`context::open_domain`] or [`context::open_device`]: the app's domain owners (tasks,
    /// inbox, calendar, ...).
    Domain(DomainRun),
}

impl Opener {
    fn domain(
        run: fn(&ParsedCli, &mut dyn CliIo, &VaultContext, &HeadlessDomain) -> CliResult,
    ) -> Self {
        Self::Domain(DomainRun::Full(run))
    }

    fn domain_data(
        run: fn(&ParsedCli, &mut dyn CliIo, &VaultContext, &LocalDevice) -> CliResult,
    ) -> Self {
        Self::Domain(DomainRun::DataOnly(run))
    }
}

/// A group's [`Opener`] for one command line: its subcommand, and the action a subcommand such
/// as `tags categories` takes.
type Opens = fn(&ParsedCli) -> Opener;

/// Each command group of `route` and how a command line of it opens the vault; `None` for a
/// command `route` does not know. One arm per group, a blank line between arms, so a change to
/// one group touches only its own arm (`AGENTS.md`).
fn group(command: &str) -> Option<Opens> {
    let opens: Opens = match command {
        "agent" => |_| Opener::Read(agent::run),

        "bookmarks" => bookmarks::opener,

        "calendar" => calendar::opener,

        "canvas" => canvas::opener,

        "folder-view" => |_| Opener::Read(folder_view::run),

        "folders" => folders::opener,

        "graph" => |_| Opener::Read(search::graph),

        "home-pages" => home_pages::opener,

        "icons" => icons::opener,

        "import" => import::opener,

        "inbox" => inbox::opener,

        "journal" => journal::opener,

        "locale" => |_| Opener::Read(locale::run),

        "notes" => notes::opener,

        "projects" => projects::opener,

        "properties" => properties::opener,

        "readwise" => readwise::opener,

        "reminders" => reminders::opener,

        "saved-filters" => saved_filters::opener,

        "search" => search::opener,

        "settings" => |_| Opener::Read(settings::run),

        "sync" => sync::opener,

        "tags" => tags::opener,

        "tasks" => tasks::opener,

        "templates" => templates::opener,

        "vault" => |_| Opener::Read(vault::run),

        _ => return None,
    };
    Some(opens)
}

/// Where the output lines go. Each call is one line without its newline.
pub trait CliIo {
    fn out(&mut self, line: &str);
    fn err(&mut self, line: &str);

    /// The input of `--stdin-json`, asked for only when the command line has that flag. A run
    /// of the process reads its stdin; a run that gives no input (a test) reads no bytes.
    fn stdin(&mut self) -> Box<dyn Read + '_> {
        Box::new(std::io::empty())
    }
}

/// A failed command. The message is the whole stderr output, as `run.ts` prints only
/// `error.message`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CliError(pub String);

impl From<&str> for CliError {
    fn from(message: &str) -> Self {
        Self(message.to_owned())
    }
}

impl From<String> for CliError {
    fn from(message: String) -> Self {
        Self(message)
    }
}

pub type CliResult = Result<(), CliError>;

/// What a run reads from its surroundings.
#[derive(Debug, Clone)]
pub struct CliDeps {
    /// The app data folder that holds `memry-config.json`, `None` when the platform has none.
    pub data_dir: Option<PathBuf>,
    /// The directory a relative vault reference resolves against (`path.resolve`).
    pub cwd: PathBuf,
    /// What `~` expands to (`os.homedir()`).
    pub home: Option<PathBuf>,
    /// Where an Electron profile would be, for the migration guard ([`context::check_app`]).
    pub electron_profile: Option<ProfileEnv>,
    /// The version `version` prints: the app's (`package_info().version`, which `--version`
    /// prints too), or the crate's in the `memrynote-cli` test binary.
    pub version: String,
}

impl CliDeps {
    /// The process's surroundings under the launch switches `env` (the app's, after an e2e
    /// build overlaid its control file). `packaged` is the app's `!tauri::is_dev()`: it only
    /// changes the profile of the `dev` device (`memry_desktop::paths::profile_identifier`).
    pub fn from_env(env: &LaunchEnv, packaged: bool, version: &str) -> Self {
        Self {
            data_dir: app_data_dir(env, packaged),
            cwd: std::env::current_dir().unwrap_or_default(),
            home: std::env::home_dir(),
            electron_profile: ProfileEnv::from_host(env),
            version: version.to_owned(),
        }
    }

    /// The registry the app keeps in its data folder, read when a command first needs it, as
    /// the TypeScript CLI reads the store. The TypeScript CLI had none outside the desktop
    /// launcher (`requireVaultRegistry`). The app owns the file: a bad one fails the command
    /// and is left for the app to set aside.
    fn registry(&self) -> Result<VaultRegistry, CliError> {
        let dir = self.data_dir.as_ref().ok_or(
            "No CLI vault registry is available. Pass --vault <path> or run Memry from the desktop app command.",
        )?;
        let config = AppConfig::load_strict(dir.join(CONFIG_FILE))
            .map_err(|error| CliError(error.to_string()))?;
        Ok(VaultRegistry::new(Arc::new(config)))
    }
}

/// The app data folder the app of this build uses: `MEMRY_APP_DATA_DIR` when set, else
/// Tauri's `app_data_dir()` for the profile identifier `main.rs` gives the app.
pub fn app_data_dir(env: &LaunchEnv, packaged: bool) -> Option<PathBuf> {
    let identifier = profile_identifier(BASE_IDENTIFIER, env, packaged, env!("MEMRY_CHECKOUT_DIR"));
    let default = default_data_dir(&identifier).unwrap_or_default();
    let dir = AppPaths::resolve(env, default, PathBuf::new()).data_dir;
    (!dir.as_os_str().is_empty()).then_some(dir)
}

/// Everything after the first `--cli`, as `getHeadlessCliArgs` of
/// `apps/desktop/src/main/cli/headless.ts`. The tokens before it (the executable, an app
/// path, the legacy Linux switches `--ozone-platform=headless --disable-gpu`) are ignored.
pub fn headless_args(argv: &[OsString]) -> Option<Vec<String>> {
    let index = argv.iter().position(|arg| arg == "--cli")?;
    Some(
        argv[index + 1..]
            .iter()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect(),
    )
}

/// A `--cli` launch of the app binary (`runHeadlessCli`), which is what the `memrynote` terminal
/// command runs (`shim`): `migrate-installer`, then `--version` and `--help`, then the command
/// line. `version` is the app's own, which the `version` command prints too (#4862). The
/// TypeScript CLI had no `--version` or `--help`; both are additions (#7590) and read no vault.
pub fn run_headless(args: Vec<String>, env: &LaunchEnv, packaged: bool, version: &str) -> i32 {
    match args.first().map(String::as_str) {
        Some("migrate-installer") => return migrate_installer::run(&args[1..], &mut ProcessIo),
        Some("--version") => {
            ProcessIo.out(&format!("memrynote {version}"));
            return 0;
        }
        Some("--help") => {
            ProcessIo.out(USAGE);
            return 0;
        }
        _ => {}
    }
    run_process(args, &CliDeps::from_env(env, packaged, version))
}

/// Runs one command line against the process's stdout and stderr and returns the exit code.
pub fn run_process(args: Vec<String>, deps: &CliDeps) -> i32 {
    let code = run_cli(&args, &mut ProcessIo, deps);
    let _ = std::io::stdout().flush();
    code
}

/// `runCli` of `run.ts`: 0 on success, 1 with the message on stderr on any failure, a bad
/// `--stdin-json` input included.
pub fn run_cli(args: &[String], io: &mut dyn CliIo, deps: &CliDeps) -> i32 {
    let parsed = parse::parse_command_line(args, || io.stdin());
    match parsed.and_then(|parsed| run(&parsed, io, deps)) {
        Ok(()) => 0,
        Err(CliError(message)) => {
            io.err(&message);
            1
        }
    }
}

fn run(parsed: &ParsedCli, io: &mut dyn CliIo, deps: &CliDeps) -> CliResult {
    if registry::run_registry_command(parsed, io, deps)? {
        return Ok(());
    }
    context::check_app(deps)?;
    // Resolved, checked and opened before any group runs (`createMemryApp`), so a command fails
    // on a missing, unusable or unmigrated vault the same way whether or not `route` knows it.
    let vault = match &parsed.vault_path {
        Some(path) => path.clone(),
        None => registry::resolve_default_vault_path(&deps.registry()?)?,
    };
    vault::check_path(&vault, &deps.cwd)?;
    let Some(opener) = opener(parsed) else {
        context::open(&vault, deps)?;
        return Err(USAGE.into());
    };
    match opener {
        Opener::Read(run) => run(parsed, io, &context::open(&vault, deps)?),
        Opener::Writer(run) => {
            let (vault, writer) = context::open_writer(&vault, deps)?;
            run(parsed, io, &vault, &writer)?;
            context::index_written(&writer.open.search);
            Ok(())
        }
        Opener::Domain(DomainRun::Full(run)) => {
            let (vault, domain) = context::open_domain(&vault, deps)?;
            run(parsed, io, &vault, &domain)
        }
        Opener::Domain(DomainRun::DataOnly(run)) => {
            let (vault, device) = context::open_device(&vault, deps)?;
            run(parsed, io, &vault, &device)
        }
    }
}

/// The [`Opener`] of a command line, `None` for a command `route` does not know.
fn opener(parsed: &ParsedCli) -> Option<Opener> {
    group(parsed.command.as_deref().unwrap_or_default()).map(|opens| opens(parsed))
}

/// The [`Opener`] of a command line given as space-separated words. A group's module tests its
/// own command lines with it, so a port adds no lines to this file's tests.
#[cfg(test)]
fn opener_of(line: &str) -> Option<Opener> {
    let args: Vec<String> = line.split(' ').map(str::to_owned).collect();
    opener(&parse::parse_cli(&args))
}

/// Writes each line with a newline. A closed pipe is not an error of the command.
struct ProcessIo;

impl CliIo for ProcessIo {
    fn out(&mut self, line: &str) {
        let _ = writeln!(std::io::stdout().lock(), "{line}");
    }

    fn err(&mut self, line: &str) {
        let _ = writeln!(std::io::stderr().lock(), "{line}");
    }

    fn stdin(&mut self) -> Box<dyn Read + '_> {
        Box::new(std::io::stdin().lock())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `group` has an arm for every group of the usage line.
    #[test]
    fn every_usage_group_has_an_arm() {
        let (_, groups) = USAGE.rsplit_once('<').expect("usage groups");
        for name in groups.trim_end_matches('>').split('|') {
            assert!(group(name).is_some(), "{name} has no arm");
        }
        assert!(group("frob").is_none());
    }

    /// A group picks its open per command line: reads need no device, writes get the writer,
    /// and `tags categories` picks by its action.
    #[test]
    fn reads_open_to_read_and_writes_through_the_writer() {
        for line in [
            "notes list",
            "folders list",
            "tags list",
            "tags categories",
            "tags categories list",
        ] {
            assert!(matches!(opener_of(line), Some(Opener::Read(_))), "{line}");
        }
        for line in [
            "notes create",
            "folders rename",
            "tags merge",
            "tags schema",
            "tags categories create Work",
            "tags categories reorder a b",
        ] {
            assert!(matches!(opener_of(line), Some(Opener::Writer(_))), "{line}");
        }
        for line in ["inbox list", "inbox capture x", "inbox delete x --yes"] {
            assert!(matches!(opener_of(line), Some(Opener::Domain(_))), "{line}");
        }
        for line in [
            "reminders create",
            "reminders bulk-dismiss",
            "saved-filters reorder",
            "saved-filters delete",
            "canvas list",
            "canvas get",
            "canvas delete",
            "calendar events list",
        ] {
            assert!(matches!(opener_of(line), Some(Opener::Domain(_))), "{line}");
        }
        for line in ["reminders due", "saved-filters list"] {
            assert!(matches!(opener_of(line), Some(Opener::Read(_))), "{line}");
        }
        assert!(matches!(opener_of("tasks list"), Some(Opener::Domain(_))));
        assert!(matches!(
            opener_of("tasks complete x"),
            Some(Opener::Writer(_))
        ));
        assert!(matches!(
            opener_of("tasks archive x"),
            Some(Opener::Writer(_))
        ));
        assert!(opener_of("frob list").is_none());
    }
}
