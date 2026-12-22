import Foundation

// #4929. The Note widget's part of `notes.json`: the edit sheet's choices and
// one entry per note a placed Note widget is set to. An excerpt is the core's
// `journalPreview(text:)` of the note's body: at most 100 characters of its
// text leave the vault. With the content switch off there is no picker, and
// an entry holds its state and date and nothing the note says.

extension NotesSnapshot {
    /// What a pinned note's body is on this device. The raw values are
    /// stored; a new state bumps `schema`.
    enum PinState: String, Codable, Sendable {
        /// The note and its body are here (or it is a file note, which has
        /// no body).
        case readable = "ok"
        /// The note is here and its body is not, or will not read.
        case notPulled
        /// The vault holds no live note by that id.
        case missing
    }

    /// One note a placed Note widget is set to.
    struct Pinned: Codable, Equatable, Sendable {
        var state: PinState
        /// Absent with the content switch off and for a missing note; empty
        /// for an untitled note.
        var title: String?
        /// The note's emoji or `icon:<HugeIconsName>`. Absent with the content switch off.
        var emoji: String?
        var iconColor: String?
        /// The name of the note's folder. Absent at the vault root and with
        /// the content switch off.
        var folder: String?
        var modifiedAt: Date?
        /// The start of the body, at most 100 characters and a trailing
        /// "...". Absent with the content switch off, for an empty body, a
        /// file note, and a body that is not here.
        var excerpt: String?
    }

    /// One note the edit sheet offers.
    struct Choice: Codable, Equatable, Sendable {
        var id: String
        /// Empty for an untitled note.
        var title: String
        var emoji: String?
    }

    /// The edit sheet's notes: the bookmarked notes in the user's order, then
    /// the most recently changed notes that are not bookmarked.
    struct Picker: Codable, Equatable, Sendable {
        var favorites: [Choice]
        var recent: [Choice]
    }

    /// How many of the most recently changed notes the edit sheet offers.
    static let pickerRecentLimit = 200
}
