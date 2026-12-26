//! The typed error surfaces that cross the FFI.
//!
//! Constitution II: an error crosses as a **variant**, never as a rendered
//! string. A shell that receives `CryptoError::OutOfMemory` can tell the user to
//! close some apps; a shell that receives `"error: -1"` can only apologise. Each
//! surface gets its own enum so that a caller's match is exhaustive over the
//! things that surface can actually fail with.
//!
//! `Display` text exists for logs and for `unwrap` messages. It is never the
//! payload: the variant is.

use thiserror::Error;

mod api_error;

pub use api_error::{ApiError, AuthError};

/// Failures of the primitives in `crypto::sodium` and the derivations above them.
#[derive(Debug, Clone, PartialEq, Eq, Error, uniffi::Error)]
pub enum CryptoError {
    /// A buffer was not the length its primitive requires.
    #[error("{what}: expected {expected} bytes, got {actual}")]
    InvalidLength {
        what: String,
        expected: u64,
        actual: u64,
    },

    /// A primitive rejected its arguments for a reason other than a length.
    #[error("invalid parameter: {what}")]
    InvalidParameter { what: String },

    /// AEAD authentication failed: wrong key, wrong nonce, or altered bytes.
    ///
    /// Deliberately carries no detail. Chapter 01 §1.7 is the reason this is
    /// never a routing signal either: every vault on an account shares one key,
    /// so a foreign ciphertext decrypts cleanly and the absence of this error
    /// proves nothing about which vault a record belongs to.
    #[error("decryption failed")]
    DecryptionFailed,

    /// AEAD encryption failed. Unreachable in practice; not silently ignored.
    #[error("encryption failed")]
    EncryptionFailed,

    /// `crypto_pwhash` could not allocate `memlimit` bytes.
    ///
    /// The whole reason this variant exists: at 64 MiB under memory pressure
    /// libsodium returns the same -1 it returns for bad parameters, and
    /// reporting that as "wrong recovery phrase" tells the user to re-type a
    /// phrase that was correct (research R3, chapter 01 §1.1).
    #[error("could not allocate {requested_bytes} bytes for key derivation")]
    OutOfMemory { requested_bytes: u64 },

    /// Base64 that is not in the standard alphabet, or not correctly padded
    /// (chapter 04 §4.5).
    #[error("invalid base64 input")]
    InvalidBase64,

    /// Hex that is not an even number of hex digits.
    #[error("invalid hex input")]
    InvalidHex,
}

/// Failures of the recovery-phrase path (chapter 01 §1.3).
///
/// "Not in the wordlist" and "checksum failed" are separate because they call
/// for different user instructions: the first names a word to fix, the second
/// says the words are all real but the phrase is not one Memry issued.
#[derive(Debug, Clone, PartialEq, Eq, Error, uniffi::Error)]
pub enum RecoveryError {
    /// A word is not in the English BIP-39 list.
    #[error("word not in the English BIP-39 wordlist: {word}")]
    UnknownWord { word: String },

    /// Every word is real but the phrase's checksum does not verify.
    #[error("recovery phrase checksum failed")]
    BadChecksum,

    /// The phrase did not have 24 words after normalisation.
    #[error("expected 24 words, got {actual}")]
    WrongWordCount { actual: u64 },

    /// A byte outside ASCII survived normalisation (chapter 01 §1.3).
    #[error("recovery phrase contains a non-ASCII character")]
    NonAscii,

    /// The phrase was valid but did not unlock this account: the derived
    /// account key verifier did not match the server's.
    #[error("recovery phrase did not match this account")]
    VerifierMismatch,

    /// Key derivation failed under a valid phrase. Carries the crypto variant so
    /// an out-of-memory does not surface as "wrong phrase".
    #[error("key derivation failed: {source}")]
    Crypto {
        #[from]
        source: CryptoError,
    },
}

/// Failures of the canonical CBOR encoder (chapter 04 §4.7).
#[derive(Debug, Clone, PartialEq, Eq, Error, uniffi::Error)]
pub enum CborError {
    /// A defined top-level key was not in the payload's allowlist.
    ///
    /// Chapter 04 §4.7: this is a hard throw, never a silent exclusion, because
    /// silently dropping a field produces a signature over a different field set
    /// than the sender believes it signed.
    #[error(
        "CBOR encoding rejected: fields not in ordering would be excluded: {fields}. Update CBOR_FIELD_ORDER."
    )]
    FieldNotInOrdering { fields: String },

    /// A value the canonical encoder has no defined encoding for.
    #[error("value cannot be canonically encoded: {what}")]
    Unencodable { what: String },

    /// Malformed CBOR on the way in.
    #[error("malformed CBOR: {what}")]
    Malformed { what: String },
}

/// Failures of the compression frame (chapter 04 §4.1).
#[derive(Debug, Clone, PartialEq, Eq, Error, uniffi::Error)]
pub enum CompressError {
    /// A `0x01` frame whose zlib stream never reached its end.
    ///
    /// Chapter 04 §4.1 requires this to be a hard error. Returning an empty
    /// buffer instead turns a truncated body into a successful decrypt of an
    /// empty item, which the applier writes as a content wipe.
    #[error("Failed to decompress payload: incomplete deflate stream")]
    IncompleteDeflateStream,

    /// zlib rejected the stream for a reason other than truncation.
    #[error("Failed to decompress payload: {what}")]
    Corrupt { what: String },
}

/// Failures of the `Transport` seam (research R5).
///
/// A non-2xx HTTP status is **not** one of these: it is a successful response
/// whose body carries an error code (chapter 00 §0.4). These are the failures
/// where no response exists at all, and the core's retry ladder branches on
/// which one it got.
#[derive(Debug, Clone, PartialEq, Eq, Error, uniffi::Error)]
pub enum TransportError {
    /// No usable network path. Retryable, and the reachability transition is
    /// what should drive the retry rather than a timer.
    #[error("offline")]
    Offline,

    /// The per-request ceiling elapsed. Chapter 00 §0.6 requires that ceiling
    /// to exist, because a socket frozen by an OS backgrounding the app
    /// otherwise never resolves and latches the in-flight guard permanently.
    #[error("request timed out after {elapsed_ms} ms")]
    Timeout { elapsed_ms: u64 },

    /// TLS refused the peer. **Not retryable**: retrying a certificate failure
    /// turns a possible interception into a loop.
    #[error("TLS failure: {what}")]
    Tls { what: String },

    /// The outer caller cancelled. Distinct from `Timeout` because a cancel is
    /// the user's decision and must not count against a retry budget
    /// (chapter 00 §0.6).
    #[error("cancelled")]
    Cancelled,

    /// Any other transport-level failure, retryable.
    #[error("transport failure: {what}")]
    Failed { what: String },

    /// The socket closed. Reconnect and backoff are the core's policy.
    #[error("socket closed with code {code}: {reason}")]
    SocketClosed { code: u16, reason: String },

    /// The server answered the socket handshake with this HTTP status instead
    /// of `101` (chapter 09 §9.2): 401, 403 or 426 each mean reconnecting
    /// cannot help (§9.10), so the shell reports the status rather than a
    /// generic failure.
    #[error("socket handshake rejected with HTTP {status}")]
    HandshakeRejected { status: u16 },
}

/// Failures of the `SecureStore` seam (chapter 01 §1.8).
#[derive(Debug, Clone, PartialEq, Eq, Error, uniffi::Error)]
pub enum SecureStoreError {
    /// The device is locked and the entry's protection class does not permit
    /// access yet. Retryable after unlock, and **never** a reason to re-register
    /// the device: treating it as "no key" would throw away the master key.
    #[error("secure store is locked")]
    Locked,

    /// The platform refused the operation.
    #[error("secure store denied the operation: {what}")]
    Denied { what: String },

    #[error("secure store failure: {what}")]
    Failed { what: String },
}

/// Failures of the storage layer and the `FileProtection` seam.
#[derive(Debug, Clone, PartialEq, Eq, Error, uniffi::Error)]
pub enum StorageError {
    #[error("database is not open")]
    NotOpen,

    /// A migration failed. The database is left at its previous `user_version`,
    /// because the counter is written outside the migration's transaction and
    /// only after it commits (data-model §A.0).
    #[error("migration {version} failed: {what}")]
    Migration { version: u32, what: String },

    /// The SQLite build has no FTS5. Asserted at startup rather than discovered
    /// on the first search, because a core without FTS5 cannot index anything
    /// and should say so immediately (research R4).
    #[error("this SQLite build has no fts5")]
    MissingFts5,

    /// `index.db` is missing, damaged, or written by a newer build. Not fatal:
    /// the file is set aside and rebuilt from `data.db`, which is the whole
    /// reason the index lives in its own file (data-model §A.0).
    #[error("index database must be rebuilt: {what}")]
    IndexRebuildRequired { what: String },

    #[error("not enough space: {needed_bytes} bytes needed, {available_bytes} available")]
    OutOfSpace {
        needed_bytes: u64,
        available_bytes: u64,
    },

    #[error("storage failure: {what}")]
    Failed { what: String },

    /// The item a write names is not in this vault (any more): deleted here
    /// or on another device, or never synced. Nothing was changed.
    #[error("not found: {what}")]
    NotFound { what: String },

    /// A rule refused the write — an Inbox cannot be archived, a reminder
    /// cannot be in the past, a project needs two statuses. Nothing was
    /// changed, and retrying the same write will be refused again. `what` is
    /// for the log, not for the user.
    #[error("refused: {what}")]
    Invalid { what: String },

    /// The file at `path` is not a readable SQLite database, or `quick_check`
    /// found damage. The file's contents were not changed. The shell offers
    /// recovery, which
    /// quarantines the file and salvages its rows (`storage::recovery`).
    #[error("database is corrupt: {path}")]
    Corrupt { path: String },

    /// The file at `path` was written by the Electron app's drizzle schema,
    /// which shares table names with the core's and not their columns. Opening
    /// it would run `IF NOT EXISTS` migrations over it and produce a broken
    /// hybrid, so the core refuses and leaves the file untouched.
    #[error("{path} is an Electron database, not a core database")]
    ForeignSchema { path: String },
}

impl StorageError {
    /// Whether this failure says the database file itself is damaged:
    /// `SQLITE_CORRUPT*` (`database disk image is malformed`, which also covers
    /// `CORRUPT_VTAB`) or `SQLITE_NOTADB` (`file is not a database`).
    ///
    /// Storage errors carry SQLite's message and not its code, so the signal is
    /// read from the text. The shell asks "is this corruption?" here rather
    /// than matching strings itself.
    pub fn is_corrupt(&self) -> bool {
        const SIGNALS: [&str; 2] = ["database disk image is malformed", "file is not a database"];
        match self {
            Self::Corrupt { .. } => true,
            Self::Failed { what } | Self::Migration { what, .. } => {
                SIGNALS.iter().any(|signal| what.contains(signal))
            }
            _ => false,
        }
    }

    /// Whether another connection held the database past the busy timeout: `SQLITE_BUSY`
    /// (`database is locked`) or `SQLITE_LOCKED` (`database table is locked`), read from the
    /// text as [`Self::is_corrupt`] reads its signal. Retrying later can succeed.
    pub fn is_busy(&self) -> bool {
        const SIGNALS: [&str; 2] = ["database is locked", "database table is locked"];
        match self {
            Self::Failed { what } => SIGNALS.iter().any(|signal| what.contains(signal)),
            _ => false,
        }
    }
}

/// Failures of the `Notifications` seam.
#[derive(Debug, Clone, PartialEq, Eq, Error, uniffi::Error)]
pub enum NotificationError {
    /// The user has not granted permission. A distinct variant so the core can
    /// keep the reminder row and reschedule if permission arrives later, rather
    /// than dropping it.
    #[error("notification permission not granted")]
    NotPermitted,

    /// iOS caps pending local notifications at 64. The core must choose which
    /// reminders to hold, so it has to be told rather than silently truncated.
    #[error("the platform's pending notification limit is full")]
    LimitReached,

    #[error("notification failure: {what}")]
    Failed { what: String },
}

/// Failures of the `BackgroundExec` seam.
#[derive(Debug, Clone, PartialEq, Eq, Error, uniffi::Error)]
pub enum BackgroundError {
    /// Background App Refresh is off for this app or device-wide. Reported so
    /// the shell can say so, per Constitution IV: an absent capability says it
    /// is absent rather than failing quietly.
    #[error("background refresh is unavailable")]
    Unavailable,

    #[error("background scheduling failed: {what}")]
    Failed { what: String },
}

/// Failures of the `CodeCapture` seam (chapter 03).
#[derive(Debug, Clone, PartialEq, Eq, Error, uniffi::Error)]
pub enum CaptureError {
    #[error("camera permission not granted")]
    NotPermitted,

    /// Parental controls or an MDM profile. Distinct from `NotPermitted`
    /// because the user cannot grant it from Settings, so sending them there
    /// is the wrong instruction.
    #[error("camera access is restricted by device policy")]
    Restricted,

    #[error("capture cancelled")]
    Cancelled,

    #[error("capture failure: {what}")]
    Failed { what: String },
}

/// Failures of the read-only sync a shell can drive (T236, spec-defect 136).
///
/// **Every arm is a variant, never a rendered string** (Constitution II), and
/// the two that are not simply forwarded exist because collapsing them lies:
///
/// - [`SyncError::Locked`] is "this device holds no master key", which is a
///   local state the user fixes by unlocking. Folded into
///   [`SecureStoreError::Locked`] it would read as "the keychain is locked",
///   which is a different sentence and a different remedy; folded into an
///   `ApiError` it would read as a server answer, and no request was made.
/// - [`SyncError::UnknownNote`] is a refusal, never a transient fault. A body
///   fetched for a note this vault has no live record of would land with no row
///   to hang it on (chapter 07 §7.15), so the fetch is refused. **No copy may
///   describe it as something to retry.**
///
/// A non-2xx arrives as [`SyncError::Api`] carrying [`ApiError::Status`] or one
/// of its named arms — a **response**, never a transport failure — so a
/// permanent refusal from the server can never be mistaken for a lost
/// connection.
#[derive(Debug, Clone, PartialEq, Eq, Error, uniffi::Error)]
pub enum SyncError {
    #[error("{source}")]
    Api {
        #[from]
        source: ApiError,
    },

    #[error("{source}")]
    Storage {
        #[from]
        source: StorageError,
    },

    #[error("{source}")]
    SecureStore {
        #[from]
        source: SecureStoreError,
    },

    #[error("{source}")]
    Crypto {
        #[from]
        source: CryptoError,
    },

    /// No master key in the secure store: nothing has unlocked this device, so
    /// there is no vault key to open a record with. The keychain answered
    /// **absent**, not locked — a locked keychain crosses as
    /// [`SyncError::SecureStore`] and is the transient one of the two.
    #[error("this device is locked: no master key")]
    Locked,

    /// This vault holds no live note by that id, so there is no record to hang
    /// a body on. Permanent for this id, not a retryable fault.
    #[error("no live note `{id}` in this vault")]
    UnknownNote { id: String },

    /// This device's own identity could not be read.
    ///
    /// Forwarded rather than flattened, exactly as the four above are: an
    /// `AuthError` reaching the shell inside a sync is the same fact as one
    /// reaching it inside a sign-in, and a second set of sentences for it
    /// would be a second set to keep true.
    ///
    /// Reachable because a **write** needs a signing key and a device id where
    /// a read does not: an attachment manifest is signed, so uploading one
    /// asks for the identity that a pull never had to.
    #[error("{source}")]
    Auth {
        #[from]
        source: AuthError,
    },

    /// An attachment manifest could not be authenticated.
    ///
    /// **Its own variant, and never folded into [`SyncError::Api`] or
    /// [`SyncError::Crypto`]** (chapter 14 §14.4.1). The manifest is the only
    /// thing that names a file, so this is the one failure that means "the
    /// server may be pointing this note's picture at somebody else's bytes"
    /// rather than "something is broken". A shell must not offer a retry over
    /// it, which is why it does not look like a transport fault.
    ///
    /// Also the answer for a signer device this vault cannot resolve, which
    /// §14.4.1 makes a **hard failure rather than a fallback** — deliberately
    /// unlike a record, where chapter 01 §1.4.0 leaves an unresolvable signer
    /// *unverified* and refetches the directory.
    #[error("the attachment manifest signed by `{device_id}` could not be verified")]
    AttachmentUnverified { device_id: String },

    /// The attachment's bytes or its manifest were not what chapter 14 requires.
    ///
    /// On a download: a chunk that failed its hash or size check, would not
    /// decrypt, or never arrived; an assembled file that failed its whole-file
    /// checksum; a manifest that would not decode, decrypt or parse; or a
    /// manifest whose `id` names another attachment than the one asked for
    /// (§14.7). Separate from `AttachmentUnverified` because no signature
    /// failed: the server sent the wrong bytes or the wrong manifest, so a
    /// retry is reasonable here and is not there.
    ///
    /// On an upload: a file that needs more chunks than a session allows
    /// (§14.2), or a manifest that would not seal. The upload counts these as
    /// refused and does not retry them.
    #[error("the attachment bytes failed their integrity check: {what}")]
    AttachmentCorrupt { what: String },

    /// A pulled record envelope declared a `cryptoVersion` newer than this
    /// build supports (chapter 00 §0.2.1). Rejected before signature
    /// verification; the pull cursor holds so the record is never skipped and
    /// never silently verified as v1.
    #[error("crypto version {version} is not supported; please update the app")]
    UnsupportedCryptoVersion { version: u64 },
}

impl SyncError {
    /// A request the caller cut ([`TransportError::Cancelled`]): a paused
    /// driver's, never a failure of the pass.
    pub fn is_cancelled(&self) -> bool {
        matches!(
            self,
            Self::Api {
                source: ApiError::Transport {
                    source: TransportError::Cancelled
                }
            }
        )
    }
}

/// Why a property write was refused, as the shell meets it.
///
/// A separate type from [`crate::domain::properties::PropertyError`] rather
/// than a derive on it: that one carries `&'static str` discriminants, which
/// do not cross the FFI, and reshaping a domain type to suit the binding
/// generator would be the wrong direction of dependency.
///
/// [`Retyped`](PropertyWriteError::Retyped) stays a distinct case because it
/// is the behaviour FR-048 names: a surface has to be able to say "that is
/// not a valid value for this property" rather than "something went wrong".
#[derive(Debug, Clone, PartialEq, Eq, Error, uniffi::Error)]
pub enum PropertyWriteError {
    #[error(
        "property `{name}` holds {existing} and the edit would make it {proposed}; a value edit never retypes a property (FR-048)"
    )]
    Retyped {
        name: String,
        existing: String,
        proposed: String,
    },

    #[error(transparent)]
    Storage {
        #[from]
        source: StorageError,
    },
}

impl From<crate::domain::properties::PropertyError> for PropertyWriteError {
    fn from(error: crate::domain::properties::PropertyError) -> Self {
        use crate::domain::properties::PropertyError;
        match error {
            PropertyError::Retyped {
                name,
                existing,
                proposed,
            } => PropertyWriteError::Retyped {
                name,
                existing: existing.to_owned(),
                proposed: proposed.to_owned(),
            },
            PropertyError::Storage(source) => PropertyWriteError::Storage { source },
        }
    }
}
