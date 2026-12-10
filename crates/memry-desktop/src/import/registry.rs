//! `registry.ts` and `register-builtins.ts`: the importers of this build, by id.

use std::cmp::Ordering;
use std::sync::Arc;

use super::onenote::importer::{OneNoteImporter, SignIn};
use super::{FileSpec, ImportError, Importer, ImporterMeta};
use crate::config::RuntimeConfig;

#[derive(Default)]
pub struct Registry {
    importers: Vec<Arc<dyn Importer>>,
    /// Listed importers whose runs go through their own commands, never through the runner:
    /// Readwise (`import_readwise_*`).
    own_commands: Vec<ImporterMeta>,
}

impl Registry {
    pub fn new() -> Self {
        Self::default()
    }

    /// Every importer but OneNote, with Electron's gate: Apple Notes only on macOS.
    pub fn builtin() -> Self {
        let mut registry = Self::new();
        for importer in [
            Arc::new(super::markdown::MarkdownImporter) as Arc<dyn Importer>,
            Arc::new(super::bear::BearImporter),
            Arc::new(super::csv::CsvImporter),
            Arc::new(super::google_keep::GoogleKeepImporter),
            Arc::new(super::noteplan::NotePlanImporter),
            Arc::new(super::notion::NotionImporter::default()),
            Arc::new(super::raindrop::RaindropImporter::default()),
            Arc::new(super::roam::RoamImporter),
            Arc::new(super::ticktick::TickTickImporter::default()),
            Arc::new(super::todoist::TodoistImporter::default()),
            Arc::new(super::html::HtmlImporter::default()),
            Arc::new(super::evernote::EvernoteImporter),
            Arc::new(super::apple_journal::AppleJournalImporter),
        ] {
            registry
                .register(importer)
                .expect("built-in importer ids are distinct");
        }
        // `register-builtins.ts`: Apple Notes only on macOS.
        #[cfg(target_os = "macos")]
        registry
            .register(Arc::new(super::apple_notes::AppleNotesImporter))
            .expect("built-in importer ids are distinct");
        registry.own_commands.push(readwise_meta());
        registry
    }

    /// [`Self::builtin`] and, in a build with a OneNote client id (`isOneNoteConfigured`), the
    /// OneNote importer, whose runs look up `sign_in` when they start.
    pub fn builtin_for(config: &RuntimeConfig, sign_in: SignIn) -> Self {
        let mut registry = Self::builtin();
        if config.onenote_client_id.is_some() {
            registry
                .register(Arc::new(OneNoteImporter::new(sign_in)))
                .expect("built-in importer ids are distinct");
        }
        registry
    }

    pub fn register(&mut self, importer: Arc<dyn Importer>) -> Result<(), ImportError> {
        let id = importer.meta().id;
        if self.get(&id).is_some() {
            return Err(ImportError::AlreadyRegistered(id));
        }
        self.importers.push(importer);
        Ok(())
    }

    pub fn get(&self, id: &str) -> Option<Arc<dyn Importer>> {
        self.importers
            .iter()
            .find(|importer| importer.meta().id == id)
            .cloned()
    }

    /// `listImporterMeta`: sorted by name as `localeCompare` sorts these ASCII names, letter
    /// case second.
    pub fn list_meta(&self) -> Vec<ImporterMeta> {
        let mut metas: Vec<ImporterMeta> = self.importers.iter().map(|i| i.meta()).collect();
        metas.extend(self.own_commands.iter().cloned());
        metas.sort_by(|a, b| by_name(&a.name, &b.name));
        metas
    }
}

/// `readwiseImporter` (`readwise/readwise-importer.ts:76-85`): an account to connect, no files.
fn readwise_meta() -> ImporterMeta {
    ImporterMeta {
        id: "readwise".to_owned(),
        name: "Readwise".to_owned(),
        description_key: "import.sources.readwise".to_owned(),
        file_spec: FileSpec {
            label: "Readwise".to_owned(),
            ..FileSpec::default()
        },
        supports_preview: true,
        account_based: true,
    }
}

fn by_name(a: &str, b: &str) -> Ordering {
    a.to_lowercase()
        .cmp(&b.to_lowercase())
        .then_with(|| b.cmp(a))
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use serde_json::{Value, json};

    use super::{Registry, RuntimeConfig, SignIn};
    use crate::config::MemryEnv;

    fn row(id: &str, name: &str, file_spec: Value, preview: bool, account: bool) -> Value {
        json!({
            "id": id,
            "name": name,
            "descriptionKey": format!("import.sources.{id}"),
            "fileSpec": file_spec,
            "supportsPreview": preview,
            "accountBased": account,
        })
    }

    fn files(label: &str, extensions: &[&str]) -> Value {
        json!({ "label": label, "extensions": extensions, "allowMultiple": true })
    }

    /// Electron's `listImporterMeta()` on this OS (`register-builtins.ts` and each importer's
    /// fields) in a build without a OneNote client id.
    #[test]
    fn the_catalog_is_electrons_list_of_the_ported_importers() {
        let mut noteplan = json!({
            "label": "NotePlan folder",
            "extensions": [],
            "allowMultiple": false,
            "directory": true,
            "folderHintKey": "import.dialog.noteplanFolderHint",
            "message": "Select your NotePlan folder \u{2014} either the app\u{2019}s data folder \
                        or one of its Backups copies.",
        });
        if cfg!(target_os = "macos") {
            let home = std::env::home_dir().unwrap();
            noteplan["defaultPath"] = json!(
                home.join(
                    "Library/Containers/co.noteplan.NotePlan3/Data/Library/Application Support/\
                     co.noteplan.NotePlan3"
                )
                .to_string_lossy()
            );
        }
        let mut markdown = files("Markdown files", &["md", "markdown"]);
        markdown["allowDirectory"] = json!(true);
        let account =
            |label: &str| json!({ "label": label, "extensions": [], "allowMultiple": false });
        let mut expected = json!([
            row(
                "apple-journal",
                "Apple Journal",
                files("Apple Journal export", &["html", "htm"]),
                false,
                false
            ),
            row(
                "bear",
                "Bear",
                files("Bear export", &["bear2bk", "zip"]),
                false,
                false
            ),
            row("csv", "CSV", files("CSV files", &["csv"]), true, false),
            row(
                "evernote",
                "Evernote",
                files("Evernote export", &["enex"]),
                false,
                false
            ),
            row(
                "google-keep",
                "Google Keep",
                files("Google Keep export", &["json", "zip"]),
                false,
                false
            ),
            row(
                "html",
                "HTML",
                files("HTML files", &["html", "htm"]),
                false,
                false
            ),
            row("markdown", "Markdown", markdown, false, false),
            row("noteplan", "NotePlan", noteplan, false, false),
            row(
                "notion",
                "Notion",
                files("Notion HTML export", &["zip"]),
                false,
                false
            ),
            row(
                "raindrop",
                "Raindrop",
                files("Raindrop CSV export", &["csv"]),
                true,
                false
            ),
            row("readwise", "Readwise", account("Readwise"), true, true),
            row(
                "roam",
                "Roam",
                files("Roam JSON export", &["json"]),
                false,
                false
            ),
            row(
                "ticktick",
                "TickTick",
                files("TickTick CSV backup", &["csv"]),
                true,
                false
            ),
            row(
                "todoist",
                "Todoist",
                files("Todoist CSV export", &["csv"]),
                true,
                false
            ),
        ]);
        // `register-builtins.ts`: Apple Notes only on macOS (`apple-notes-importer.ts:152-169`).
        if cfg!(target_os = "macos") {
            let home = std::env::home_dir().unwrap();
            let apple_notes = row(
                "apple-notes",
                "Apple Notes",
                json!({
                    "label": "Apple Notes data folder",
                    "extensions": ["sqlite"],
                    "allowMultiple": false,
                    "directory": true,
                    "chooseLabelKey": "import.dialog.chooseFolder",
                    "folderHintKey": "import.dialog.folderHint",
                    "defaultPath": home
                        .join("Library/Group Containers/group.com.apple.notes")
                        .to_string_lossy(),
                    "message": "Select the \u{201c}group.com.apple.notes\u{201d} folder to let \
                                Memry read your Apple Notes \u{2014} notes and attachments. No \
                                Full Disk Access needed.",
                }),
                false,
                false,
            );
            expected.as_array_mut().unwrap().insert(1, apple_notes);
        }

        let listed = serde_json::to_value(Registry::builtin().list_meta()).unwrap();

        assert_eq!(listed, expected);
    }

    /// `register-builtins.ts`: OneNote is listed only when the build has a client id, as an
    /// account to connect (`onenote-importer.ts:470-480`).
    #[test]
    fn onenote_is_listed_only_with_a_client_id() {
        let config = |client: Option<&str>| RuntimeConfig {
            env: MemryEnv::Development,
            sync_server_url: String::new(),
            telemetry_endpoint_override: None,
            google_calendar_client_id: None,
            google_calendar_client_secret: None,
            onenote_client_id: client.map(str::to_owned),
            unsplash_access_key: None,
        };
        let sign_in: SignIn = Arc::new(|| None);
        let without = Registry::builtin_for(&config(None), sign_in.clone());
        assert!(without.get("onenote").is_none());
        assert_eq!(without.list_meta(), Registry::builtin().list_meta());

        let with = Registry::builtin_for(&config(Some("client")), sign_in);
        let listed = with.list_meta();
        let onenote = listed.iter().find(|meta| meta.id == "onenote").unwrap();
        assert_eq!(
            serde_json::to_value(onenote).unwrap(),
            row(
                "onenote",
                "OneNote",
                json!({ "label": "Microsoft OneNote", "extensions": [], "allowMultiple": false }),
                false,
                true
            )
        );
        let at = listed.iter().position(|meta| meta.id == "onenote").unwrap();
        assert_eq!(listed[at - 1].id, "notion");
        assert!(with.get("onenote").is_some());
    }

    /// Readwise runs through its own commands (`import_readwise_*`): it is listed, never run.
    #[test]
    fn readwise_is_listed_but_not_a_runner_importer() {
        assert!(Registry::builtin().get("readwise").is_none());
    }
}
