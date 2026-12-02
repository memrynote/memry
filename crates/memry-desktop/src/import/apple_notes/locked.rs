//! `locked-notes.ts`: a locked note's crypto material, whether a Notes password opens it, and
//! the dialog's password check. The crypto lives in [`super::decrypt`].

use rusqlite::{Connection, Row};
use serde::Serialize;
use serde_json::{Map, Value};

use super::decrypt::{LegacyCrypto, Locked, NoteDecryptor};
use super::store::{
    LOCKED_NOTES_FROM_WHERE, StoreError, has_column, hex_bytes, load_primary_keys, number,
    open_note_store, truthy,
};
use crate::import::ImportMessage;
use crate::import::messages::codes;

/// `CRYPTO_COLUMNS`: (table, alias, column, as hex). Salt, rounds and wrapped key sit on the
/// note's row, IV and tag on its note data; an older schema may lack any of them.
const CRYPTO_COLUMNS: [(&str, &str, &str, bool); 5] = [
    ("ziccloudsyncingobject", "zcso", "zcryptosalt", true),
    (
        "ziccloudsyncingobject",
        "zcso",
        "zcryptoiterationcount",
        false,
    ),
    ("ziccloudsyncingobject", "zcso", "zcryptowrappedkey", true),
    ("zicnotedata", "nd", "zcryptoinitializationvector", true),
    ("zicnotedata", "nd", "zcryptotag", true),
];

/// `lockedCryptoSelect`: `, expr` fragments for the five columns, in [`CRYPTO_COLUMNS`] order.
pub(super) fn crypto_select(db: &Connection) -> rusqlite::Result<String> {
    let mut select = String::new();
    for (table, alias, column, hex) in CRYPTO_COLUMNS {
        let reference = format!("{alias}.{column}");
        let expr = match (has_column(db, table, column)?, hex) {
            (false, _) => "NULL".to_owned(),
            (true, true) => format!("hex({reference})"),
            (true, false) => reference,
        };
        select.push_str(&format!(", {expr}"));
    }
    Ok(select)
}

/// `LockedCryptoRow`, read from the five columns [`crypto_select`] adds from `at` on.
#[derive(Debug, Clone, Default)]
pub(super) struct CryptoRow {
    salt: Option<Vec<u8>>,
    iterations: Option<f64>,
    iterations_truthy: bool,
    wrapped_key: Option<Vec<u8>>,
    iv: Option<Vec<u8>>,
    tag: Option<Vec<u8>>,
}

impl CryptoRow {
    pub(super) fn read(row: &Row<'_>, at: usize) -> rusqlite::Result<Self> {
        Ok(Self {
            salt: hex_bytes(row, at)?,
            iterations: number(row, at + 1)?,
            iterations_truthy: truthy(row, at + 1)?,
            wrapped_key: hex_bytes(row, at + 2)?,
            iv: hex_bytes(row, at + 3)?,
            tag: hex_bytes(row, at + 4)?,
        })
    }

    /// `parseLockedCrypto`: `None` when any piece is missing.
    fn legacy(&self) -> Option<LegacyCrypto> {
        if !self.iterations_truthy {
            return None;
        }
        Some(LegacyCrypto {
            salt: self.salt.clone()?,
            iterations: self.iterations.unwrap_or(f64::NAN),
            wrapped_key: self.wrapped_key.clone()?,
            iv: self.iv.clone()?,
            tag: self.tag.clone()?,
        })
    }
}

/// `unlockNoteBody`: the gzipped body of a locked note, or the coded reason it stays out.
/// Without a password the reason is the plain "locked" line.
pub(super) fn unlock_note_body(
    decryptor: Option<&mut NoteDecryptor>,
    row: &CryptoRow,
    encrypted: &[u8],
) -> Result<Vec<u8>, ImportMessage> {
    let Some(decryptor) = decryptor else {
        return Err(ImportMessage::coded(
            codes::APPLE_NOTES_LOCKED_NOTE,
            "Locked notes were not imported; Memry cannot read them without your Notes password",
        ));
    };
    decryptor
        .decrypt(encrypted, row.legacy().as_ref())
        .map_err(|locked| match locked {
            Locked::WrongPassword => ImportMessage::coded(
                codes::APPLE_NOTES_LOCKED_WRONG_PASSWORD,
                "Locked notes use a different password than the one you entered",
            ),
            Locked::Unreadable => locked_unreadable(),
        })
}

/// The reason a locked note that could not be decrypted stays out.
pub(super) fn locked_unreadable() -> ImportMessage {
    ImportMessage::coded(
        codes::APPLE_NOTES_LOCKED_UNREADABLE,
        "Locked notes could not be decrypted and were not imported",
    )
}

/// `decryptorFor`: a decryptor for `options.notesPassword`, when it is a non-empty string.
pub(super) fn decryptor_for(options: Option<&Map<String, Value>>) -> Option<NoteDecryptor> {
    match options?.get("notesPassword")? {
        Value::String(password) if !password.is_empty() => Some(NoteDecryptor::new(password)),
        _ => None,
    }
}

/// `AppleNotesCheckUnlockResult`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
pub struct AppleNotesUnlockCheck {
    /// Locked notes the password unlocks.
    pub unlocked: u32,
    /// Locked notes in the library.
    pub total: u32,
}

/// Why a password check stopped before its last note.
pub const CHECK_CANCELLED: &str = "The Notes password check was cancelled";

/// `checkNotesUnlock`: how many locked notes `password` unlocks. Only the key unwrap runs, so
/// no body is decrypted; a note locked with an older password counts as locked. The rounds it
/// derives keys with are capped over the whole library (`MAX_TOTAL_ROUNDS`), and `cancelled`
/// is asked before each note: Electron ran every note's key derivation to the end.
pub fn check_notes_unlock(
    source_path: &str,
    password: &str,
    cancelled: &dyn Fn() -> bool,
) -> Result<AppleNotesUnlockCheck, StoreError> {
    let store = open_note_store(source_path)?;
    let db = &store.db;
    let keys = load_primary_keys(db)?;
    let mut statement = db.prepare(&format!(
        "SELECT hex(nd.zdata) AS hexdata {} {LOCKED_NOTES_FROM_WHERE}",
        crypto_select(db)?
    ))?;
    let rows = statement.query_map([keys.note], |row| {
        Ok((hex_bytes(row, 0)?, CryptoRow::read(row, 1)?))
    })?;
    let mut decryptor = NoteDecryptor::new(password);
    let (mut unlocked, mut total) = (0u32, 0u32);
    for row in rows {
        if cancelled() {
            return Err(StoreError(CHECK_CANCELLED.to_owned()));
        }
        let (zdata, crypto) = row?;
        total = total.saturating_add(1);
        if zdata.is_some_and(|zdata| decryptor.can_unlock(&zdata, crypto.legacy().as_ref())) {
            unlocked = unlocked.saturating_add(1);
        }
    }
    Ok(AppleNotesUnlockCheck { unlocked, total })
}
