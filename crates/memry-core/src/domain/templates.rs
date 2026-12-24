//! Templates, and the note a template creates (T126, chapter 13 §13.7.6,
//! chapter 12 §12.1.2 and §12.2, data-model §A.3).
//!
//! **Applying a template follows desktop's `applyTemplate`**, in one
//! transaction:
//!
//! 1. the template's `content`, with `{{title}}` replaced by the note's title,
//!    into the new note's payload `content`, which is §12.2's carve-out A —
//!    the one path where a client's markdown reaches a vault file, because
//!    desktop writes a remote create's `content` as the file body;
//! 2. the same bytes into `note_bodies.seed_markdown` (§A.3), and into the
//!    note's document through the core's one markdown parse,
//!    `body_write::seed_empty_body_in` (§12.1.0), so the phone can read and
//!    edit the note before any desktop has seen it;
//! 3. the template's `tags`, its `properties` by name and value
//!    ([`properties_of`]), and its `icon` as the note's `emoji`.
//!
//! The built-ins (`template_admin::BUILT_INS`) live in code, as on desktop,
//! and seed a note the same way.

use rusqlite::Connection;
use serde_json::{Value, json};

use crate::api::errors::StorageError;
use crate::storage::repositories::schema::Object;
use crate::storage::repositories::{Change, sync_items};
use crate::sync::outbox::{self, Durable};

use super::body_write;
use super::notes::{
    self, NewNote, create_in, edit, insert_local, iso, next_clock, object, tombstone_local,
};
use super::template_admin::BUILT_INS;

/// The `(type, _)` half of every key this module writes.
pub const ITEM_TYPE: &str = "template";

/// What a new template carries.
#[derive(Debug, Clone, Copy)]
pub struct NewTemplate<'a> {
    pub id: &'a str,
    pub name: &'a str,
    pub description: Option<&'a str>,
    pub icon: Option<&'a str>,
    pub tags: &'a [String],
    /// `TemplatePropertySchema` objects, written as given: the caller checked their shape.
    pub properties: &'a [Value],
    /// Held verbatim. Never parsed here.
    pub content: &'a str,
}

/// What note a template should produce.
#[derive(Debug, Clone, Copy)]
pub struct NoteFromTemplate<'a> {
    pub template_id: &'a str,
    pub note_id: &'a str,
    pub title: &'a str,
    /// `None` is the vault root.
    pub folder_path: Option<&'a str>,
}

/// Creates a template.
pub fn create(
    conn: &Connection,
    template: &NewTemplate<'_>,
    device_id: &str,
    now_ms: i64,
) -> Result<Durable<String>, StorageError> {
    outbox::commit(
        conn,
        &outbox::Change::upsert(ITEM_TYPE, template.id),
        now_ms,
        |tx| {
            let at = iso(now_ms)?;
            let payload = object(json!({
                "name": template.name,
                "description": template.description,
                "icon": template.icon,
                // As given, as desktop's `createTemplate` stores them (#3845). An edit
                // collapses case variants (`template_admin::update`), a rule iOS shares.
                "tags": template.tags,
                "properties": template.properties,
                "content": template.content,
                "clock": next_clock(&Default::default(), device_id)?,
                "createdAt": at,
                "modifiedAt": at,
            }));
            insert_local(tx, ITEM_TYPE, template.id, payload, now_ms)
        },
    )
}

/// Renames a template.
pub fn rename(
    conn: &Connection,
    template_id: &str,
    name: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<Durable<String>, StorageError> {
    edit(
        conn,
        ITEM_TYPE,
        template_id,
        vec![("name", Change::set(name))],
        device_id,
        now_ms,
    )
}

/// Tombstones a template. Notes already created from it are untouched.
pub fn delete(
    conn: &Connection,
    template_id: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<Durable<()>, StorageError> {
    outbox::commit(
        conn,
        &outbox::Change::delete(ITEM_TYPE, template_id),
        now_ms,
        |tx| tombstone_local(tx, ITEM_TYPE, template_id, device_id, now_ms),
    )
}

/// Creates a note from a template.
///
/// The template is read and the note is written inside **one** transaction, so
/// a template deleted concurrently cannot produce a note seeded from bytes
/// that no longer exist.
pub fn create_note(
    conn: &Connection,
    request: &NoteFromTemplate<'_>,
    device_id: &str,
    now_ms: i64,
) -> Result<Durable<String>, StorageError> {
    outbox::commit(
        conn,
        &outbox::Change::upsert(notes::ITEM_TYPE, request.note_id),
        now_ms,
        |tx| {
            let seed = seed_of(tx, request.template_id)?;
            // Desktop's `applyTemplate`: `{{title}}` becomes the note's title
            // and the template's icon becomes the note's.
            let content = seed.content.replace("{{title}}", request.title);
            let id = create_in(
                tx,
                &NewNote {
                    id: request.note_id,
                    title: request.title,
                    folder_path: request.folder_path,
                    content: &content,
                    tags: &seed.tags,
                    properties: Some(&seed.properties),
                    emoji: seed.icon.as_deref(),
                },
                device_id,
                now_ms,
            )?;
            // §12.1.0: the phone has no other way to build this body, and a
            // seed-only note reads "not on this phone" and cannot be edited.
            body_write::seed_empty_body_in(
                tx,
                notes::ITEM_TYPE,
                request.note_id,
                &content,
                device_id,
                now_ms,
            )?;
            Ok(id)
        },
    )
}

/// The three fields a template contributes to a note.
pub(crate) struct Seed {
    pub(crate) content: String,
    pub(crate) tags: Vec<String>,
    pub(crate) properties: Object,
    pub(crate) icon: Option<String>,
}

/// Reads them from the template's **stored payload**, never from its
/// projection row (§13.2 rule 4).
///
/// Every failure here is an error and none is a silent default: a template
/// whose `content` is not a string would otherwise produce an empty note and
/// look like the user's own doing.
///
/// A built-in lives in code, not in the vault
/// (`packages/app-core/src/built-in-templates.ts`), so it is read from there.
pub(crate) fn seed_of(tx: &Connection, template_id: &str) -> Result<Seed, StorageError> {
    if let Some(b) = BUILT_INS.iter().find(|b| b.id == template_id) {
        let properties =
            serde_json::from_str::<Value>(b.properties).map_err(|_| StorageError::Failed {
                what: format!("built-in template {template_id}: `properties` is not JSON"),
            })?;
        return Ok(Seed {
            content: b.content.to_owned(),
            tags: b.tags.iter().map(|t| (*t).to_owned()).collect(),
            properties: properties_of(
                template_id,
                &object(json!({ "properties": properties })),
                AbsentValue::Null,
            )?,
            icon: Some(b.icon.to_owned()),
        });
    }
    let Some(row) = sync_items::load(tx, ITEM_TYPE, template_id)? else {
        return Err(StorageError::Failed {
            what: format!("no template {template_id}"),
        });
    };
    if row.deleted_at.is_some() {
        return Err(StorageError::Failed {
            what: format!("template {template_id} is deleted"),
        });
    }
    let stored = notes::require_payload(tx, ITEM_TYPE, template_id)?;

    let content = match stored.object().get("content") {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(text)) => text.clone(),
        Some(_) => {
            return Err(StorageError::Failed {
                what: format!("template {template_id}: `content` is not a string"),
            });
        }
    };
    let tags = match stored.object().get("tags") {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(items)) => {
            let mut tags = Vec::with_capacity(items.len());
            for item in items {
                let Some(tag) = item.as_str() else {
                    return Err(StorageError::Failed {
                        what: format!("template {template_id}: a `tags` element is not a string"),
                    });
                };
                tags.push(tag.to_owned());
            }
            tags
        }
        Some(_) => {
            return Err(StorageError::Failed {
                what: format!("template {template_id}: `tags` is not an array"),
            });
        }
    };
    Ok(Seed {
        content,
        tags,
        properties: properties_of(template_id, stored.object(), AbsentValue::Null)?,
        icon: stored
            .object()
            .get("icon")
            .and_then(Value::as_str)
            .map(str::to_owned),
    })
}

/// What a template property with no `value` key gives the note.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AbsentValue {
    /// An explicit null (the core's create).
    Null,
    /// No key, as desktop's `writePropertiesToRoot` drops an `undefined` value.
    Skip,
}

/// Chapter 13 §13.7.6: a template's `properties` array becomes the note's
/// free-form `properties` **record**, by `name` and `value` only.
///
/// `type` and `options` are dropped on purpose. They are not lost — a
/// vault-wide `property_definition` carries the type (§13.7.9) — but nothing a
/// template says about a type reaches the note it creates, and §13.7.9 forbids
/// deriving a JSON type from a type name anyway.
///
/// A later entry with a name already seen wins, which is what assigning into a
/// record does. Every malformed shape is an error rather than a skip: a
/// template whose properties silently vanished would look like the user's own
/// doing, and this is the `GET /sync/vaults` lesson applied to a local read.
///
/// The one reader of a template's properties for the note it makes: the core's
/// create (iOS, journal seeding) and desktop's file writes (`createNote`,
/// `applyTemplate`) differ only in `absent`.
pub fn properties_of(
    template_id: &str,
    template: &Object,
    absent: AbsentValue,
) -> Result<Object, StorageError> {
    let refuse = |what: String| StorageError::Failed { what };
    let entries = match template.get("properties") {
        None | Some(Value::Null) => return Ok(Object::new()),
        Some(Value::Array(entries)) => entries,
        Some(_) => {
            return Err(refuse(format!(
                "template {template_id}: `properties` is not an array"
            )));
        }
    };

    let mut properties = Object::new();
    for entry in entries {
        let Some(entry) = entry.as_object() else {
            return Err(refuse(format!(
                "template {template_id}: a `properties` element is not an object"
            )));
        };
        let Some(Value::String(name)) = entry.get("name") else {
            return Err(refuse(format!(
                "template {template_id}: a `properties` element has no string `name`"
            )));
        };
        // `value` is `z.unknown()`, so any JSON is legal — including an
        // explicit null, and including absent, which §13.4 keeps distinct.
        match (entry.get("value"), absent) {
            (Some(value), _) => properties.insert(name.clone(), value.clone()),
            (None, AbsentValue::Null) => properties.insert(name.clone(), Value::Null),
            (None, AbsentValue::Skip) => None,
        };
    }
    Ok(properties)
}
