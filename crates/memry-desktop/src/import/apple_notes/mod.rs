//! The Apple Notes importer (`apps/desktop/src/main/import/apple-notes/`, macOS only).
//!
//! It reads a copy of `NoteStore.sqlite` ([`store`]), gunzips and decodes each note's protobuf
//! body ([`proto`]), converts it to markdown ([`convert`]), resolves inline images, files,
//! tables ([`table`]) and URL cards, and creates the note under
//! `Apple Notes/<account>/<folder chain>` ([`map`]). Locked notes open with the Notes password
//! the dialog passes as `options.notesPassword` ([`locked`], [`decrypt`], [`bplist`]).
//!
//! The registry lists it on macOS only (`register-builtins.ts`), and a run elsewhere fails at
//! once, as Electron's guard did.

pub mod bplist;
mod convert;
mod decrypt;
pub mod locked;
mod map;
pub mod proto;
pub mod store;
pub mod table;

#[cfg(test)]
mod tests;

use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{self, Read};
use std::path::{Component, Path, PathBuf};

use flate2::read::{MultiGzDecoder, ZlibDecoder};
use memry_core::markdown::frontmatter::{YamlMap, js_trim};
use serde_json::{Map, Value};

use self::convert::{ATTACHMENT_TOKEN_PREFIX, collapse_blank_lines, doc_to_markdown};
use self::decrypt::NoteDecryptor;
use self::locked::{CryptoRow, crypto_select, decryptor_for, locked_unreadable, unlock_note_body};
use self::map::{NoteRow, map_note};
use self::store::{
    ACCESS_DENIED_HINT, Account, FOLDER_TYPE_SMART, FOLDER_TYPE_TRASH, Folder, NoteStore,
    StoreError, default_container_dir, folder_path, has_column, hex_bytes, int, load_accounts,
    load_folders, load_primary_keys, number, open_note_store, text, truthy,
};
use super::assets::attachment_markdown;
use super::messages::{codes, importing_item, status};
use super::{
    FileSpec, ImportContext, ImportError, ImportInput, ImportMessage, ImportPhase, ImportSink,
    ImportText, ImportedNote, Importer, ImporterMeta, MAX_SOURCE_BYTES, open_regular,
};

const ROOT: &str = "Apple Notes";
const TABLE_UTI: &str = "com.apple.notes.table";
const URL_UTI: &str = "public.url";

/// The bytes a gzipped note body or table may inflate to. Electron inflated without a bound;
/// a note's text is kilobytes, so a body past this fails its note.
pub(super) const MAX_INFLATED_BYTES: u64 = 64 * 1024 * 1024;

/// `appleNotesImporter`.
#[derive(Debug, Default)]
pub struct AppleNotesImporter;

impl Importer for AppleNotesImporter {
    fn meta(&self) -> ImporterMeta {
        ImporterMeta {
            id: "apple-notes".to_owned(),
            name: "Apple Notes".to_owned(),
            description_key: "import.sources.apple-notes".to_owned(),
            // The protected Notes container: picking it grants recursive read access to the
            // database and attachments without Full Disk Access.
            file_spec: FileSpec {
                label: "Apple Notes data folder".to_owned(),
                extensions: vec!["sqlite".to_owned()],
                allow_multiple: false,
                directory: Some(true),
                allow_directory: None,
                choose_label_key: Some("import.dialog.chooseFolder".to_owned()),
                folder_hint_key: Some("import.dialog.folderHint".to_owned()),
                default_path: Some(default_container_dir().to_string_lossy().into_owned()),
                message: Some(
                    "Select the \u{201c}group.com.apple.notes\u{201d} folder to let Memry read your Apple Notes \u{2014} notes and attachments. No Full Disk Access needed.".to_owned(),
                ),
            },
            supports_preview: false,
            account_based: false,
        }
    }

    fn run(
        &self,
        input: &ImportInput,
        ctx: &mut ImportContext,
        sink: &dyn ImportSink,
    ) -> Result<(), ImportError> {
        if !cfg!(target_os = "macos") {
            ctx.report_failed(ROOT, "Apple Notes import is only available on macOS");
            return Ok(());
        }
        ctx.set_phase(ImportPhase::Scanning);
        ctx.status(status("appleNotesCopyingDatabase"));
        let source = input.source_paths.first().map_or("", String::as_str);
        let store = open_note_store(source).map_err(failed_run)?;
        Library::read(&store, input.options.as_ref())
            .map_err(|error| failed_run(error.into()))?
            .import(ctx, sink)
    }
}

fn failed_run(error: StoreError) -> ImportError {
    ImportError::Io(io::Error::other(error.0))
}

/// One row of the notes query (`NoteDataRow`).
struct NoteData {
    title: String,
    folder: Option<i64>,
    body: Option<Vec<u8>>,
    created: Option<f64>,
    modified: Option<f64>,
    locked: bool,
    crypto: CryptoRow,
}

/// `AttachmentRow`.
struct Attachment {
    type_uti: Option<String>,
    title: Option<String>,
    url: Option<String>,
    media_id: Option<String>,
    generation: Option<String>,
    filename: Option<String>,
    table: Option<Vec<u8>>,
}

/// `TABLE_DATA_COLUMNS`: a table's grid is in ZMERGEABLEDATA1, or ZMERGEABLEDATA on an older
/// schema; either column may be missing. Electron took `COALESCE(hex(a), hex(b))`, and
/// `hex(NULL)` is `''`, not NULL, so a table whose grid sat in ZMERGEABLEDATA of a library that
/// has both columns was dropped as undecodable (`apple-notes-importer.ts:113-119`); the
/// columns are coalesced before `hex` here.
fn table_data_expression(db: &rusqlite::Connection) -> rusqlite::Result<String> {
    let mut present = Vec::new();
    for column in ["zmergeabledata1", "zmergeabledata"] {
        if has_column(db, "ziccloudsyncingobject", column)? {
            present.push(format!("a.{column}"));
        }
    }
    Ok(match present.as_slice() {
        [] => "NULL AS tableData".to_owned(),
        [one] => format!("hex({one}) AS tableData"),
        all => format!("hex(COALESCE({})) AS tableData", all.join(", ")),
    })
}

/// The library as one run reads it.
struct Library<'s> {
    store: &'s NoteStore,
    accounts: Vec<Account>,
    folders: HashMap<i64, Folder>,
    notes: Vec<NoteData>,
    attachment_sql: String,
    decryptor: Option<NoteDecryptor>,
}

impl<'s> Library<'s> {
    fn read(store: &'s NoteStore, options: Option<&Map<String, Value>>) -> rusqlite::Result<Self> {
        let db = &store.db;
        let keys = load_primary_keys(db)?;
        let accounts = load_accounts(db, keys)?;
        let mut folders = HashMap::new();
        for folder in load_folders(db, keys)? {
            folders.insert(folder.pk, folder);
        }
        let mut statement = db.prepare(&format!(
            "SELECT nd.znote AS pk, zcso.ztitle1 AS title, zcso.zfolder AS folder, hex(nd.zdata) AS hexdata, zcso.zcreationdate1 AS created, zcso.zmodificationdate1 AS modified, zcso.zispasswordprotected AS passwordProtected{} FROM zicnotedata AS nd JOIN ziccloudsyncingobject AS zcso ON zcso.z_pk = nd.znote WHERE zcso.z_ent = ? AND zcso.ztitle1 IS NOT NULL",
            crypto_select(db)?
        ))?;
        let notes = statement
            .query_map([keys.note], |row| {
                Ok(NoteData {
                    title: text(row, 1)?.unwrap_or_else(|| "Untitled".to_owned()),
                    folder: int(row, 2)?,
                    body: hex_bytes(row, 3)?,
                    created: number(row, 4)?,
                    modified: number(row, 5)?,
                    locked: truthy(row, 6)?,
                    crypto: CryptoRow::read(row, 7)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let selection = Selection::of(options);
        let notes = notes
            .into_iter()
            .filter(|note| selection.admits(note.folder.and_then(|pk| folders.get(&pk))))
            .collect();
        let attachment_sql = format!(
            "SELECT a.ztypeuti AS typeUti, a.ztitle AS title, a.zurlstring AS url, m.zidentifier AS mediaId, m.zgeneration1 AS generation, m.zfilename AS filename, {} FROM ziccloudsyncingobject AS a LEFT JOIN ziccloudsyncingobject AS m ON m.z_pk = a.zmedia WHERE a.zidentifier = ?",
            table_data_expression(db)?
        );
        Ok(Self {
            store,
            accounts,
            folders,
            notes,
            attachment_sql,
            decryptor: decryptor_for(options),
        })
    }

    fn import(mut self, ctx: &mut ImportContext, sink: &dyn ImportSink) -> Result<(), ImportError> {
        let notes = std::mem::take(&mut self.notes);
        let mut decryptor = self.decryptor.take();
        let mut attachments = self
            .store
            .db
            .prepare(&self.attachment_sql)
            .map_err(|error| failed_run(error.into()))?;
        let mut paths = HashMap::new();
        let total = notes.len();
        ctx.set_phase(ImportPhase::Importing);
        for (done, mut note) in notes.into_iter().enumerate() {
            if ctx.is_cancelled() {
                return Ok(());
            }
            let mut body = note.body.take();
            if note.locked {
                let unlocked = match &body {
                    Some(sealed) => unlock_note_body(decryptor.as_mut(), &note.crypto, sealed),
                    None => Err(locked_unreadable()),
                };
                match unlocked {
                    Ok(opened) => body = Some(opened),
                    Err(reason) => {
                        ctx.report_skipped(&note.title, Some(reason.into()));
                        ctx.report_progress(done + 1, total);
                        continue;
                    }
                }
            }
            let mut run = NoteRun {
                ctx: &mut *ctx,
                sink,
                attachments: &mut attachments,
                note: &note,
            };
            if let Err(error) = run.import(&self, body, &mut paths) {
                ctx.report_failed(&note.title, &error);
            }
            ctx.report_progress(done + 1, total);
        }
        Ok(())
    }
}

/// `parseSelection`: the dialog's folder pick. Absent or empty, the whole library.
struct Selection<'o> {
    folder_ids: HashSet<&'o str>,
    include_unfiled: bool,
}

impl<'o> Selection<'o> {
    fn of(options: Option<&'o Map<String, Value>>) -> Self {
        let field = |key: &str| options.and_then(|options| options.get(key));
        Self {
            folder_ids: field("folderIds")
                .and_then(Value::as_array)
                .map(|ids| ids.iter().filter_map(Value::as_str).collect())
                .unwrap_or_default(),
            include_unfiled: field("includeUnfiledNotes") == Some(&Value::Bool(true)),
        }
    }

    /// Never a note in the trash; with a pick, only notes in a picked folder, and unfiled
    /// notes when asked.
    fn admits(&self, folder: Option<&Folder>) -> bool {
        if folder.is_some_and(|folder| folder.folder_type == Some(FOLDER_TYPE_TRASH)) {
            return false;
        }
        if self.folder_ids.is_empty() && !self.include_unfiled {
            return true;
        }
        match folder {
            None => self.include_unfiled,
            Some(folder) => folder
                .identifier
                .as_deref()
                .is_some_and(|id| self.folder_ids.contains(id)),
        }
    }
}

/// One note of a run.
struct NoteRun<'r, 'db> {
    ctx: &'r mut ImportContext,
    sink: &'r dyn ImportSink,
    attachments: &'r mut rusqlite::Statement<'db>,
    note: &'r NoteData,
}

impl NoteRun<'_, '_> {
    fn skip(&mut self, item: &str, reason: &str) {
        self.ctx
            .report_skipped(item, Some(ImportText::Text(reason.to_owned())));
    }

    /// The `try` of Electron's loop: `Err` fails the note.
    fn import(
        &mut self,
        library: &Library<'_>,
        body: Option<Vec<u8>>,
        paths: &mut HashMap<i64, Vec<String>>,
    ) -> Result<(), String> {
        let note = self.note;
        self.ctx.status(importing_item(&note.title));
        let folder = note.folder.and_then(|pk| library.folders.get(&pk));
        let account = folder.and_then(|folder| folder.owner).and_then(|owner| {
            library
                .accounts
                .iter()
                .find(|account| account.pk == Some(owner))
        });
        let chain = match folder {
            Some(folder) if folder.folder_type != Some(FOLDER_TYPE_SMART) => {
                folder_path(folder, &library.folders, paths)
            }
            _ => Vec::new(),
        };
        let mapped = map_note(
            ROOT,
            &NoteRow {
                account_name: account.and_then(|account| account.name.as_deref()),
                folder_path: &chain,
                created: note.created,
                modified: note.modified,
            },
            library.accounts.len() > 1,
        )?;
        let converted = match body {
            Some(gzipped) => {
                let bytes = inflate(&gzipped, false)?;
                let doc = proto::decode_note(&bytes).map_err(|error| error.to_string())?;
                Some(doc_to_markdown(&doc))
            }
            None => None,
        };
        let (markdown, ids) = converted.map_or_else(Default::default, |converted| {
            (converted.markdown, converted.attachment_ids)
        });

        // The id comes first, so attachments are saved under it and the note is written once.
        let note_id = self.sink.new_note_id();
        let mut body = markdown;
        let mut seen = HashSet::new();
        for id in ids {
            if !seen.insert(id.clone()) {
                continue;
            }
            let token = format!("![]({ATTACHMENT_TOKEN_PREFIX}{id})");
            // A locked note's attachment rows and media are encrypted apart from its text.
            if note.locked {
                body = body.replace(&token, "");
                self.ctx.report_skipped(
                    &id,
                    Some(
                        ImportMessage::coded(
                            codes::APPLE_NOTES_LOCKED_ATTACHMENT,
                            "Attachments in locked notes were not imported",
                        )
                        .into(),
                    ),
                );
                continue;
            }
            let account_id = account.and_then(|account| account.identifier.as_deref());
            if let Err(error) = self.attachment(
                &library.store.media_base,
                account_id,
                &note_id,
                &id,
                &token,
                &mut body,
            ) {
                self.skip(&id, &error);
            }
        }

        self.sink
            .create_note(ImportedNote {
                id: Some(note_id),
                title: note.title.clone(),
                content: js_trim(&collapse_blank_lines(&body)).to_owned(),
                folder: Some(mapped.folder),
                tags: Vec::new(),
                properties: YamlMap::new(),
                created: mapped.created,
                modified: mapped.modified,
            })
            .map_err(|error| error.0)?;
        self.ctx.report_imported();
        Ok(())
    }

    /// One inline attachment into `body`: a table, a URL card, an image or a file. `Err` skips
    /// it with that text.
    fn attachment(
        &mut self,
        media_base: &Path,
        account_id: Option<&str>,
        note_id: &str,
        id: &str,
        token: &str,
        body: &mut String,
    ) -> Result<(), String> {
        let row = self
            .attachments
            .query([id])
            .and_then(|mut rows| {
                rows.next()?
                    .map(|row| -> rusqlite::Result<Attachment> {
                        Ok(Attachment {
                            type_uti: text(row, 0)?,
                            title: text(row, 1)?,
                            url: text(row, 2)?,
                            media_id: text(row, 3)?,
                            generation: text(row, 4)?,
                            filename: text(row, 5)?,
                            table: hex_bytes(row, 6)?,
                        })
                    })
                    .transpose()
            })
            .map_err(|error| error.to_string())?;
        let Some(att) = row else {
            self.skip(id, "attachment not found");
            return Ok(());
        };
        let non_empty = |text: &Option<String>| text.clone().filter(|text| !text.is_empty());
        let label = non_empty(&att.title).unwrap_or_else(|| id.to_owned());
        if att.type_uti.as_deref() == Some(TABLE_UTI) {
            let table = match &att.table {
                Some(data) => table_markdown(data)?,
                None => String::new(),
            };
            if table.is_empty() {
                self.skip(&label, "table could not be decoded");
                *body = body.replace(token, "");
            } else {
                *body = body.replace(token, &format!("\n\n{table}\n\n"));
            }
            return Ok(());
        }
        if att.type_uti.as_deref() == Some(URL_UTI)
            && let Some(url) = non_empty(&att.url)
        {
            let title = att.title.as_deref().map(js_trim).unwrap_or_default();
            let label = if title.is_empty() {
                url.as_str()
            } else {
                title
            };
            *body = body.replace(token, &format!("[{label}]({url})"));
            return Ok(());
        }
        let (Some(filename), Some(media_id)) = (non_empty(&att.filename), non_empty(&att.media_id))
        else {
            self.skip(&label, "attachment file not found");
            return Ok(());
        };
        let media = Media {
            id: &media_id,
            generation: att.generation.as_deref().unwrap_or(""),
            filename: &filename,
        };
        let Some(bytes) = media.read(media_base, account_id)? else {
            self.skip(&filename, "attachment bytes unreadable");
            return Ok(());
        };
        match self.sink.save_attachment(note_id, &filename, &bytes) {
            Ok(saved) => {
                *body = body.replace(token, &attachment_markdown(&saved));
                self.ctx.report_attachment();
            }
            Err(error) => self.skip(&filename, &error.0),
        }
        Ok(())
    }
}

/// `gunzipSync` (`any_header: false`) or `unzipSync`, which also takes a zlib stream, capped at
/// [`MAX_INFLATED_BYTES`].
fn inflate(bytes: &[u8], any_header: bool) -> Result<Vec<u8>, String> {
    let reader: Box<dyn Read + '_> = if !any_header || bytes.starts_with(&[0x1f, 0x8b]) {
        Box::new(MultiGzDecoder::new(bytes))
    } else {
        Box::new(ZlibDecoder::new(bytes))
    };
    let mut out = Vec::new();
    reader
        .take(MAX_INFLATED_BYTES + 1)
        .read_to_end(&mut out)
        .map_err(|error| error.to_string())?;
    if out.len() as u64 > MAX_INFLATED_BYTES {
        return Err(format!(
            "Inflated data is larger than {} MB",
            MAX_INFLATED_BYTES / (1024 * 1024)
        ));
    }
    Ok(out)
}

/// `tableMarkdown`: a table attachment's payload as a pipe table, `""` when it has none.
fn table_markdown(data: &[u8]) -> Result<String, String> {
    let bytes = inflate(data, true)?;
    let rows = table::decode_table(&bytes).map_err(|error| error.to_string())?;
    Ok(rows
        .map(|rows| table::table_to_markdown(&rows))
        .unwrap_or_default())
}

/// `MediaRow`: a file attachment on disk.
struct Media<'a> {
    id: &'a str,
    generation: &'a str,
    filename: &'a str,
}

/// `base` joined with `parts`, each a plain name (an empty one is left out, as `path.join`
/// drops it); `None` when a part would step out of its folder.
fn plain_join(base: &Path, parts: &[&str]) -> Option<PathBuf> {
    let mut path = base.to_path_buf();
    for part in parts.iter().filter(|part| !part.is_empty()) {
        let mut components = Path::new(part).components();
        match (components.next(), components.next()) {
            (Some(Component::Normal(name)), None) if name == *part => path.push(name),
            _ => return None,
        }
    }
    Some(path)
}

impl Media<'_> {
    /// `readMediaBytes`: under the account's `Media` folder, then the flat one. `Err` is the
    /// access hint when the system refused a read.
    ///
    /// The names come from the library, which syncs from other devices; Electron joined them
    /// as given, so a `..` in one read outside the Notes folder. A name that is not a plain
    /// file or folder name is not read here.
    fn read(&self, base: &Path, account_id: Option<&str>) -> Result<Option<Vec<u8>>, String> {
        let mut candidates = Vec::new();
        if let Some(account) = account_id.filter(|account| !account.is_empty()) {
            candidates.push(plain_join(
                base,
                &[
                    "Accounts",
                    account,
                    "Media",
                    self.id,
                    self.generation,
                    self.filename,
                ],
            ));
        }
        candidates.push(plain_join(
            base,
            &["Media", self.id, self.generation, self.filename],
        ));
        let mut denied = false;
        for candidate in candidates.into_iter().flatten() {
            match read_capped(&candidate) {
                Ok(bytes) => return Ok(Some(bytes)),
                Err(error) => denied |= error.kind() == io::ErrorKind::PermissionDenied,
            }
        }
        if denied {
            return Err(ACCESS_DENIED_HINT.to_owned());
        }
        Ok(None)
    }
}

/// A regular file of at most [`MAX_SOURCE_BYTES`].
fn read_capped(path: &Path) -> io::Result<Vec<u8>> {
    let (file, size): (File, u64) = open_regular(path)?;
    if size > MAX_SOURCE_BYTES {
        return Err(io::Error::other("File is too large"));
    }
    let mut bytes = Vec::new();
    file.take(MAX_SOURCE_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_SOURCE_BYTES {
        return Err(io::Error::other("File is too large"));
    }
    Ok(bytes)
}
