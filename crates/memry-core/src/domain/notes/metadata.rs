//! Split from `notes.rs` along its existing seams; see `mod.rs`.

#[allow(unused_imports)]
use super::*;
use crate::domain::owed_file_aliases;
use crate::storage::nested_tx;

/// [`create_dated`] with an optional `iconColor` written into the new note's payload.
pub fn create_dated_with_icon_color(
    conn: &Connection,
    note: &NewNote<'_>,
    icon_color: Option<&str>,
    device_id: &str,
    now_ms: i64,
    dates: (i64, i64),
) -> Result<Durable<String>, StorageError> {
    outbox::commit(
        conn,
        &outbox::Change::upsert(ITEM_TYPE, note.id),
        now_ms,
        |tx| {
            create_dated_in_with_icon_color(
                tx,
                note,
                icon_color,
                Some(&[]),
                device_id,
                now_ms,
                dates,
            )
        },
    )
}

pub(crate) fn create_dated_in_with_icon_color(
    tx: &Connection,
    note: &NewNote<'_>,
    icon_color: Option<&str>,
    aliases: Option<&[String]>,
    device_id: &str,
    now_ms: i64,
    (created_ms, modified_ms): (i64, i64),
) -> Result<String, StorageError> {
    valid_document_id(note.id)?;
    let mut payload = object(json!({
        "title": note.title,
        "content": note.content,
        "fileType": "markdown",
        "folderPath": note.folder_path,
        "clock": next_clock(&Object::new(), device_id)?,
        "createdAt": iso(created_ms)?,
        "modifiedAt": iso(modified_ms)?,
    }));
    if !note.tags.is_empty() {
        payload.insert("tags".to_owned(), json!(note.tags));
    }
    if let Some(aliases) = aliases {
        let aliases = names::normalize_aliases(note.title, aliases);
        payload.insert("aliases".to_owned(), json!(aliases));
    }
    if let Some(properties) = note.properties.filter(|values| !values.is_empty()) {
        payload.insert("properties".to_owned(), Value::Object(properties.clone()));
    }
    if let Some(emoji) = note.emoji {
        payload.insert("emoji".to_owned(), json!(emoji));
    }
    if let Some(icon_color) = icon_color.filter(|c| !c.is_empty() && *c != "default") {
        payload.insert("iconColor".to_owned(), json!(icon_color));
    }
    let stored = insert_local(tx, ITEM_TYPE, note.id, payload, now_ms)?;
    seed_body(tx, note.id, note.content, now_ms)?;
    crate::sync::fresh_body::mark(tx, note.id)?;
    Ok(stored)
}

/// Sets or clears a note's icon, which the payload spells `emoji` (N701).
///
/// `None` writes an explicit **`null`**, never an absent key: §13.4 is
/// explicit that an absent key means "this sender does not know", so removing
/// the key would tell every other device that nothing changed rather than
/// that the user cleared the icon. Clearing the icon also clears `iconColor`
/// to an explicit `null`.
pub fn set_icon(
    conn: &Connection,
    note_id: &str,
    icon: Option<&str>,
    device_id: &str,
    now_ms: i64,
) -> Result<Durable<String>, StorageError> {
    set_icon_and_color(conn, note_id, Some(icon), None, device_id, now_ms)
}

/// Sets or clears a note's `iconColor` badge background color without touching `emoji`.
/// `None` writes an explicit `null` (§13.4).
pub fn set_icon_color(
    conn: &Connection,
    note_id: &str,
    icon_color: Option<&str>,
    device_id: &str,
    now_ms: i64,
) -> Result<Durable<String>, StorageError> {
    set_icon_and_color(conn, note_id, None, Some(icon_color), device_id, now_ms)
}

/// Sets or clears a note's `emoji` and/or `iconColor` in one transaction and clock tick.
/// Clearing `emoji` (`Some(None)`) without an explicit `icon_color` also writes
/// `iconColor: null` so removing an icon resets its badge color.
pub fn set_icon_and_color(
    conn: &Connection,
    note_id: &str,
    icon: Option<Option<&str>>,
    icon_color: Option<Option<&str>>,
    device_id: &str,
    now_ms: i64,
) -> Result<Durable<String>, StorageError> {
    let icon_color = if icon == Some(None) {
        Some(None)
    } else {
        icon_color
    };
    let mut changes = Vec::new();
    if let Some(icon) = icon {
        match icon {
            Some(icon) => changes.push(("emoji", Change::set(icon))),
            None => {
                changes.push(("emoji", Change::Set(Value::Null)));
            }
        }
    }
    if let Some(icon_color) = icon_color {
        match icon_color.filter(|c| !c.is_empty() && *c != "default") {
            Some(color) => changes.push(("iconColor", Change::set(color))),
            None => changes.push(("iconColor", Change::Set(Value::Null))),
        }
    }
    edit(conn, ITEM_TYPE, note_id, changes, device_id, now_ms)
}

/// A body edit moves the note's `modifiedAt` to `now_ms` with no clock tick and no outbox row
/// (chapter 06 §6.4, #2616; desktop `notes-crud.ts` `newModified`): the body travels as its CRDT
/// updates, and the time rides the record's next push. `false` when nothing moved: no live note
/// with a payload by that id, a row held corrupt, or a time already at or past `now_ms`.
pub fn stamp_body_edit(
    conn: &Connection,
    note_id: &str,
    now_ms: i64,
) -> Result<bool, StorageError> {
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let Some(row) = sync_items::load(&tx, ITEM_TYPE, note_id)? else {
        return Ok(false);
    };
    let live = row.deleted_at.is_none() && row.corrupt_reason.is_none();
    let Some(payload) = row.payload.filter(|_| live) else {
        return Ok(false);
    };
    let held = StoredPayload::parse(&payload)
        .map_err(refuse(ITEM_TYPE, note_id))?
        .object()
        .get("modifiedAt")
        .and_then(Value::as_str)
        .and_then(instants::to_epoch_ms);
    if held.is_some_and(|held| held >= now_ms) {
        return Ok(false);
    }
    let change = [("modifiedAt", Change::set(iso(now_ms)?))];
    sync_items::apply_local_edit_in(&tx, ITEM_TYPE, note_id, &change, now_ms)?;
    tx.commit().map_err(failed)?;
    Ok(true)
}

/// Sets or clears a note's cover (N703), in desktop's `cover` field
/// (chapter 13 §13.7.1.1).
///
/// Desktop keeps a cover in the note's frontmatter and carries it in the
/// payload as `cover: {ref, focus?, credit?, creditUrl?}`. `url` is that
/// `ref`: a vault path such as `attachments/<noteId>/<file>`, `wash:<id>`, or
/// an http(s) URL. `offset_y` is the shell's 0-1 framing, stored as desktop's
/// whole-percent `focus` for a picture and left out for a wash.
///
/// **Credit follows the picture, as `useNoteCover` has it on desktop.**
/// Reframing the same `ref` keeps its photographer; a new `ref` drops them,
/// so a cover is never credited to whoever took the previous one.
///
/// `None` writes an explicit **null**, never an absent key: §13.4 says an
/// absent key means "this sender does not know", and desktop keeps its cover
/// when the key is absent. It nulls the legacy `coverImage` too, which readers
/// fall back to when `cover` is null.
pub fn set_cover(
    conn: &Connection,
    note_id: &str,
    url: Option<&str>,
    offset_y: f64,
    device_id: &str,
    now_ms: i64,
) -> Result<Durable<String>, StorageError> {
    let changes = match url {
        Some(url) => {
            let payload = crate::domain::note_meta::note_payload(conn, note_id)?;
            let previous = payload
                .as_ref()
                .and_then(crate::domain::note_meta::cover_of);
            // Reframing an older build's `coverImage` keeps it there: moved
            // into `cover`, its HEIC ref would read as no cover, here and on
            // desktop.
            if let Some(previous) = &previous
                && previous.get("legacy") == Some(&Value::Bool(true))
                && previous.get("ref").and_then(Value::as_str) == Some(url)
                && let Some(mut legacy) = payload
                    .as_ref()
                    .and_then(|it| it.get("coverImage"))
                    .and_then(Value::as_object)
                    .cloned()
            {
                legacy.insert("offsetY".to_owned(), Value::from(offset_y.clamp(0.0, 1.0)));
                return edit(
                    conn,
                    ITEM_TYPE,
                    note_id,
                    vec![("coverImage", Change::Set(Value::Object(legacy)))],
                    device_id,
                    now_ms,
                );
            }
            let focus = (offset_y.clamp(0.0, 1.0) * 100.0).round() as i64;
            let mut cover = serde_json::Map::new();
            cover.insert("ref".to_owned(), Value::from(url));
            // A wash has nothing to frame; desktop writes it with no focus.
            if !url.starts_with("wash:") {
                cover.insert("focus".to_owned(), Value::from(focus));
            }
            if let Some(previous) = previous
                && previous.get("ref").and_then(Value::as_str) == Some(url)
            {
                for key in ["credit", "creditUrl"] {
                    if let Some(value) = previous.get(key) {
                        cover.insert(key.to_owned(), value.clone());
                    }
                }
            }
            vec![("cover", Change::Set(Value::Object(cover)))]
        }
        // Readers fall back to an older build's `coverImage` when `cover` is
        // null, so a removal clears both or the old picture comes back.
        None => vec![
            ("cover", Change::Set(Value::Null)),
            ("coverImage", Change::Set(Value::Null)),
        ],
    };
    edit(conn, ITEM_TYPE, note_id, changes, device_id, now_ms)
}

/// The cover an in-app edit wrote into the note's file, as its push carries it (desktop
/// `noteCoverFromFrontmatter`, §13.7.1.1), taken by the record's `cover` field. `None` is a
/// cover the edit removed: written as `null`, with the legacy `coverImage` as [`set_cover`]
/// writes it, only while the record holds one, so a note whose cover never reached the record
/// does not erase a peer's (desktop's `noteCoverForPush` sends `null` only for a cover it held).
/// A cover the record already holds writes nothing. `false` when no live note has that id.
pub fn take_file_cover(
    conn: &Connection,
    note_id: &str,
    cover: Option<serde_json::Map<String, Value>>,
    device_id: &str,
    now_ms: i64,
) -> Result<bool, StorageError> {
    let tx = nested_tx::begin(conn).map_err(failed)?;
    // A journal day owns its file and never writes a `note` record (#5731, #6766).
    if crate::domain::journal::date_of(&tx, note_id)?.is_some() {
        return Ok(false);
    }
    let live =
        sync_items::load(&tx, ITEM_TYPE, note_id)?.is_some_and(|row| row.deleted_at.is_none());
    if !live {
        return Ok(false);
    }
    let payload = crate::domain::note_meta::note_payload(&tx, note_id)?.unwrap_or_default();
    let held = |key: &str| payload.get(key).filter(|value| !value.is_null());
    let changes = match &cover {
        Some(cover) if held("cover") == Some(&Value::Object(cover.clone())) => None,
        Some(cover) => Some(vec![("cover", Change::Set(Value::Object(cover.clone())))]),
        None if held("cover").is_none() && held("coverImage").is_none() => None,
        None => Some(vec![
            ("cover", Change::Set(Value::Null)),
            ("coverImage", Change::Set(Value::Null)),
        ]),
    };
    if let Some(changes) = changes {
        edit_in(&tx, ITEM_TYPE, note_id, changes, device_id, now_ms)?;
        outbox::enqueue(&tx, &outbox::Change::upsert(ITEM_TYPE, note_id), now_ms)?;
    }
    #[cfg(feature = "markdown")]
    super::file_cover::written(&tx, note_id, cover.as_ref())?;
    tx.commit().map_err(failed)?;
    Ok(true)
}

/// Replaces a note's tags (N705).
///
/// **`tags` is a field of the note payload (§13.7.1), not a property.** The
/// tag rows one layer down are a projection of this array, so writing here is
/// what makes a tag exist; writing a property called `tags` would create a
/// second, unrelated thing that no other client reads.
///
/// Whole-array, like `set_aliases` and for the same reason: §13.2 resolves the
/// whole value, and an empty array is a real answer rather than `null`.
///
/// Chapter 12 §12.5.2 records an unresolved two-writer case for tags, where
/// the body's inline `#tag`s and this array can disagree. Nothing here tries
/// to settle it: this writes what the user asked for and leaves the body
/// alone.
pub fn set_tags(
    conn: &Connection,
    note_id: &str,
    tags: &[String],
    device_id: &str,
    now_ms: i64,
) -> Result<Durable<String>, StorageError> {
    let values: Vec<Value> = tags.iter().map(|tag| Value::String(tag.clone())).collect();
    edit(
        conn,
        ITEM_TYPE,
        note_id,
        vec![("tags", Change::Set(Value::Array(values)))],
        device_id,
        now_ms,
    )
}

/// Replaces a note's `aliases` (N706).
///
/// Whole-array rather than add-one, because that is what the field is: §13.7.1
/// carries `aliases` as an array, and §13.2's field-level merge resolves the
/// whole value. A caller that wants to add one reads the current list, appends
/// and writes it back, which is what the shell already does for tags.
///
/// **An alias is what lets a wiki link resolve to a note by a name the note
/// itself declares**, so an empty array is written as an empty array rather
/// than as `null`: the user removing their last alias is a fact, and `null`
/// would read as "this sender does not know" (§13.4).
///
/// The list is stored as desktop stores it, through
/// [`super::names::normalize_aliases`].
pub fn set_aliases(
    conn: &Connection,
    note_id: &str,
    aliases: &[String],
    device_id: &str,
    now_ms: i64,
) -> Result<Durable<String>, StorageError> {
    let title: Option<String> = conn
        .query_row("SELECT title FROM notes WHERE id = ?1", [note_id], |row| {
            row.get(0)
        })
        .optional()
        .map_err(failed)?;
    let values: Vec<Value> = super::names::normalize_aliases(&title.unwrap_or_default(), aliases)
        .into_iter()
        .map(Value::String)
        .collect();
    edit(
        conn,
        ITEM_TYPE,
        note_id,
        vec![("aliases", Change::Set(Value::Array(values)))],
        device_id,
        now_ms,
    )
}

/// The aliases an in-app edit wrote into the file of the note or journal day `id` (desktop
/// `notes:edit-aliases`), taken by its record whole: the file owns a note's names, as it owns
/// its header tags (`file_tags`), and the edit changed this one key, so only it reaches the
/// record (the rule `properties::mirror_file` keeps). A list the record already holds writes
/// nothing. `false` when no live note or day has that id: a deleted one takes nothing, so its
/// queued delete does not become an upsert.
pub fn take_file_aliases(
    conn: &Connection,
    id: &str,
    aliases: &[String],
    device_id: &str,
    now_ms: i64,
) -> Result<bool, StorageError> {
    let day: Option<(String, bool)> = conn
        .query_row(
            "SELECT date, deleted_at IS NULL FROM journal_entries WHERE id = ?1",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(failed)?;
    if let Some((date, live)) = day {
        if !live {
            return Ok(false);
        }
        crate::domain::journal_ops::metadata::set_live_aliases(
            conn, &date, aliases, device_id, now_ms,
        )?;
        return Ok(true);
    }
    let live = sync_items::load(conn, ITEM_TYPE, id)?.is_some_and(|row| row.deleted_at.is_none());
    if !live {
        return Ok(false);
    }
    let (title, stored): (Option<String>, Option<String>) = conn
        .query_row(
            "SELECT title, aliases FROM notes WHERE id = ?1",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(failed)?
        .unwrap_or_default();
    // A stored list that does not read is replaced: the file is the names' owner.
    let current = super::names::parse_stored(stored).ok();
    let next = super::names::normalize_aliases(&title.unwrap_or_default(), aliases);
    if current.as_ref() != Some(&next) {
        set_aliases(conn, id, &next, device_id, now_ms)?;
    }
    Ok(true)
}

/// What a matched file's `aliases` did to its record ([`take_matched_file_aliases`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MatchedAliases {
    /// No live note or day has that id.
    NoNote,
    /// The record took the file's list ([`take_file_aliases`]), or neither declares a name.
    Taken,
    /// The record keeps its own list and the file owes it: the record was modified after the
    /// file, or the file has no `aliases` key while the record has names. The caller has the
    /// write-back give the list to the file.
    RecordNewer,
}

/// A file first named matched the note or journal day `id`, a record no row named
/// (`Adopted::Existing`), or a large file's note read its file as a note's for the first time:
/// it takes the file's aliases ([`take_file_aliases`]) unless its `modifiedAt` is later than the
/// file's `file_modified_ms`, when the record's list is the newer one and stays. `None` is a
/// file with no `aliases` key, which says nothing of them whatever the times: the record takes
/// nothing, and a record with names is owed to the file, so file and record agree.
///
/// `RecordNewer` records the debt ([`owed_file_aliases`]) with the file's list. A debt recorded
/// before (a large file's note that left the class) answers first: a file that still holds the
/// list it had then keeps the record's names, and any other list is the user's answer, which
/// clears the debt and is taken as above.
pub fn take_matched_file_aliases(
    conn: &Connection,
    id: &str,
    aliases: Option<&[String]>,
    file_modified_ms: i64,
    device_id: &str,
    now_ms: i64,
) -> Result<MatchedAliases, StorageError> {
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let matched = match owed_file_aliases::stale(&tx, id)? {
        Some(stale) if stale.as_deref() == aliases => MatchedAliases::RecordNewer,
        owed => {
            if owed.is_some() {
                owed_file_aliases::clear(&tx, id)?;
            }
            matched_in(&tx, id, aliases, file_modified_ms, device_id, now_ms)?
        }
    };
    if matched == MatchedAliases::RecordNewer {
        owed_file_aliases::record(&tx, id, aliases)?;
    }
    tx.commit().map_err(failed)?;
    Ok(matched)
}

/// What an outside edit's `aliases` did to its record ([`take_edited_file_aliases`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EditedAliases {
    /// No live note or day has that id.
    NoNote,
    /// The record took the file's list ([`take_file_aliases`]).
    Taken,
    /// The file still holds the list it had when it came to owe the record's
    /// ([`owed_file_aliases`]): the record keeps its names, and the write-back still owes them.
    Owed,
}

/// An edit outside the app replaced the file of the note or day `id`, which declares `aliases`
/// (`None` for no `aliases` key): its record takes them whole ([`take_file_aliases`], a missing
/// key an empty list), unless the file owes the record's names and still holds the list it had
/// then, an edit of its body alone. A list the edit changed is the user's answer and clears the
/// debt.
pub fn take_edited_file_aliases(
    conn: &Connection,
    id: &str,
    aliases: Option<&[String]>,
    device_id: &str,
    now_ms: i64,
) -> Result<EditedAliases, StorageError> {
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let edited = match owed_file_aliases::stale(&tx, id)? {
        Some(stale) if stale.as_deref() == aliases => EditedAliases::Owed,
        owed => {
            if owed.is_some() {
                owed_file_aliases::clear(&tx, id)?;
            }
            match take_file_aliases(&tx, id, aliases.unwrap_or_default(), device_id, now_ms)? {
                true => EditedAliases::Taken,
                false => EditedAliases::NoNote,
            }
        }
    };
    tx.commit().map_err(failed)?;
    Ok(edited)
}

fn matched_in(
    conn: &Connection,
    id: &str,
    aliases: Option<&[String]>,
    file_modified_ms: i64,
    device_id: &str,
    now_ms: i64,
) -> Result<MatchedAliases, StorageError> {
    let row = match sync_items::load(conn, ITEM_TYPE, id)? {
        Some(row) => Some(row),
        None => sync_items::load(conn, crate::domain::journal::ITEM_TYPE, id)?,
    };
    let Some(row) = row.filter(|row| row.deleted_at.is_none()) else {
        return Ok(MatchedAliases::NoNote);
    };
    let payload = row
        .payload
        .as_deref()
        .and_then(|payload| serde_json::from_str::<Value>(payload).ok());
    let Some(aliases) = aliases else {
        let named = payload
            .as_ref()
            .and_then(|payload| payload.get("aliases"))
            .and_then(Value::as_array)
            .is_some_and(|names| !names.is_empty());
        return Ok(match named {
            true => MatchedAliases::RecordNewer,
            false => MatchedAliases::Taken,
        });
    };
    let modified_ms = payload.as_ref().and_then(|payload| {
        payload
            .get("modifiedAt")
            .and_then(Value::as_str)
            .and_then(instants::to_epoch_ms)
    });
    if modified_ms.is_some_and(|modified_ms| modified_ms > file_modified_ms) {
        return Ok(MatchedAliases::RecordNewer);
    }
    Ok(
        match take_file_aliases(conn, id, aliases, device_id, now_ms)? {
            true => MatchedAliases::Taken,
            false => MatchedAliases::NoNote,
        },
    )
}

/// Desktop's per-note width override: the frontmatter key `fullWidth`, which
/// desktop writes as a boolean (`apps/desktop/src/renderer/src/pages/note.tsx`).
/// It is not a reserved key there, so it travels as a user property in the
/// payload's `properties` object (chapter 13 §13.7.1) and lands in the file's
/// frontmatter through desktop's existing property write-back.
pub const FULL_WIDTH_PROPERTY: &str = "fullWidth";

/// The note's width override, or `None` when the note has none.
///
/// Only a boolean counts, as on desktop (`typeof widthOverride === 'boolean'`):
/// a `null`, a missing key or any other value follows the global setting.
pub fn full_width(conn: &Connection, note_id: &str) -> Result<Option<bool>, StorageError> {
    Ok(crate::domain::properties::values(conn, ITEM_TYPE, note_id)?
        .get(FULL_WIDTH_PROPERTY)
        .and_then(Value::as_bool))
}

/// Sets the note's width override to a boolean, as desktop's toggle does.
///
/// Writes through the property path, so every other property, its key order
/// and every other payload key stay as they are; a value equal to the stored
/// one writes nothing.
pub fn set_full_width(
    conn: &Connection,
    note_id: &str,
    full_width: bool,
    device_id: &str,
    now_ms: i64,
) -> Result<(), crate::domain::properties::PropertyError> {
    crate::domain::properties::set(
        conn,
        ITEM_TYPE,
        note_id,
        FULL_WIDTH_PROPERTY,
        Value::Bool(full_width),
        device_id,
        now_ms,
    )
    .map(|_| ())
}
