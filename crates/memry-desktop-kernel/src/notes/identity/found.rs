//! What a file first named gives the record the identity adopted for it, and the consumer's
//! answer.

use memry_core::api::notes_write::NotesWriter;
use memry_core::domain::notes::identity::{Adopted, FileNote};
use memry_core::domain::notes::journal_day::FileDay;
use memry_core::markdown::convert::EmbedResolver;

use super::{NotesIdentity, aliases, cover, properties, tags};
use crate::notes::properties::{definition_types, file_values};
use crate::vault::consumer::identity::{Adoption, Candidate, IdentityCtx, IdentityError};
use crate::vault::note_file::NoteFile;

impl NotesIdentity {
    /// `note` is the file at no day's path, whose text is `text`: a new record is made with the
    /// file's property values and aliases in the write that carries its dates, as Electron's
    /// indexer writes them (`syncNoteToCache`), so its `modifiedAt` stays the file's (#3547). A
    /// record the file matched takes them ([`Self::found`]).
    pub(super) fn adopt_note(
        &self,
        ctx: &IdentityCtx<'_>,
        writer: &NotesWriter,
        note: FileNote<'_>,
        may_be_a_note: bool,
        file: &Candidate<'_>,
        text: &NoteFile,
    ) -> Result<Adoption, IdentityError> {
        let types = definition_types(ctx.root, ctx.vault, &self.device);
        let values = file_values(text, &types);
        let names = aliases::of_new_file(text);
        let note = FileNote {
            properties: values.as_ref(),
            aliases: names.as_deref(),
            ..note
        };
        let reader = if may_be_a_note {
            Some(self.reader(ctx, file.path, note.body)?)
        } else {
            None
        };
        let (converter, embeds) = reader
            .as_ref()
            .map(|(converter, embeds)| (converter, embeds as &dyn EmbedResolver))
            .unzip();
        match writer
            .adopt_file(note, converter, embeds)
            .map_err(|error| IdentityError::Other(error.to_string()))?
        {
            Adopted::Created(id) => {
                cover::found(writer, &id, text);
                Ok(self.adoption(Adopted::Created(id), ctx.root, file.path))
            }
            adopted => self.found(ctx, writer, adopted, file, text),
        }
    }

    /// `day` is the file at a day's path, whose text is `text` and whose frontmatter declares
    /// the tags `declared`: a new or revived day is made with the file's property values and
    /// aliases in the write that carries its dates, as Electron's indexer writes a found day
    /// (`syncNoteToCache`), so its `modifiedAt` stays the file's (#3547). A record the file
    /// matched takes them ([`Self::found`]).
    pub(super) fn adopt_day(
        &self,
        ctx: &IdentityCtx<'_>,
        writer: &NotesWriter,
        day: FileDay<'_>,
        declared: Option<&[String]>,
        file: &Candidate<'_>,
        text: &NoteFile,
    ) -> Result<Adoption, IdentityError> {
        let types = definition_types(ctx.root, ctx.vault, &self.device);
        let values = file_values(text, &types);
        let names = aliases::of_new_file(text);
        let day = FileDay {
            properties: values.as_ref(),
            aliases: names.as_deref(),
            ..day
        };
        // Whether a reader is built only: the core decides in its transaction whether a note
        // claims the day's path, or an entry is the file's.
        let reader = if writer.may_be_a_note(day.title, day.folder_path)?
            || writer.may_be_a_day(day.date)?
        {
            Some(self.reader(ctx, file.path, day.body)?)
        } else {
            None
        };
        let (converter, embeds) = reader
            .as_ref()
            .map(|(converter, embeds)| (converter, embeds as &dyn EmbedResolver))
            .unzip();
        let adopted = writer
            .adopt_day(day, converter, embeds)
            .map_err(|error| IdentityError::Other(error.to_string()))?;
        if let (Adopted::Created(id) | Adopted::Existing(id), Some(declared)) = (&adopted, declared)
        {
            tags::found(writer, id, declared);
        }
        match adopted {
            created @ Adopted::Created(_) => Ok(self.adoption(created, ctx.root, file.path)),
            adopted => self.found(ctx, writer, adopted, file, text),
        }
    }

    /// The record of `file`, whose text is `text`, takes its aliases and property values, and
    /// the consumer is told what the file is.
    pub(super) fn found(
        &self,
        ctx: &IdentityCtx<'_>,
        writer: &NotesWriter,
        adopted: Adopted,
        file: &Candidate<'_>,
        text: &NoteFile,
    ) -> Result<Adoption, IdentityError> {
        let matched = matches!(adopted, Adopted::Existing(_)).then_some(file.modified_ms);
        let mut owes_file = false;
        if let Adopted::Created(id) | Adopted::Existing(id) = &adopted {
            // Invariant: after adoption the file and the record agree on aliases. The file owes
            // a write when the record is strictly newer than it, or when the file has no
            // `aliases` key and the record has names, whatever the times: a keyless file states
            // nothing, so the key added overrides nothing, and a later body-only outside edit
            // reads the record's names back (`aliases::edited`). The write is the `aliases` key
            // alone, made as the in-app alias edit makes it (`notes::aliases::with_aliases`):
            // every other key, comment and the body stay as the file has them. A file's list,
            // `aliases: []` included, is its answer when the record is not newer.
            // The core records the debt with the decision, in `data.db`
            // (`owed_file_aliases`): a restart before the pass, or an outside edit of the body
            // alone before it, keeps the record's names, and the open reconcile writes them.
            owes_file = aliases::found(writer, id, text, matched);
            properties::found(writer, ctx, &self.device, id, text)?;
            cover::found(writer, id, text);
        }
        Ok(match self.adoption(adopted, ctx.root, file.path) {
            Adoption::Existing(id) if owes_file => Adoption::ExistingNewer(id),
            adoption => adoption,
        })
    }
}
