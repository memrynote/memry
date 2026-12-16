import Foundation

// IB031. The inbox's own failure sentences, for refusals the shell decides
// before the core is asked (desktop's `toast.failed*` and `loading.*`). Core
// errors still go through `ErrorMapping`.

enum InboxErrors {
    private static func make(_ code: ErrorCode, _ title: String, _ guidance: String?) -> UserFacingError {
        UserFacingError(code: code, title: title, guidance: guidance, recourse: .blocked, isUserVisible: true)
    }

    /// A file capture whose bytes are on the capturing device (§5 F3).
    static let fileElsewhere = make(
        "inbox.fileElsewhere",
        String(localized: "This file is on the device that captured it."),
        String(localized: "File it there, or archive it here. Nothing was changed.")
    )

    /// Filing a file needs the upload, which needs a session.
    static let offline = make(
        "inbox.uploadUnavailable",
        String(localized: "Filing a file needs a connection to Memry."),
        String(localized: "It stays in the inbox. Nothing was changed.")
    )

    /// `loading.unsupportedImageType` / desktop's MIME allow-list.
    static let unsupportedType = make(
        "inbox.unsupportedType",
        String(localized: "This file type can't be captured."),
        String(localized: "Images, audio, video and PDFs up to 50 MB can be.")
    )

    /// `loading.imageTooLarge`.
    static let tooLarge = make(
        "inbox.tooLarge",
        String(localized: "File too large (max 50MB)."),
        String(localized: "Nothing was captured.")
    )

    /// The row for a file `checkFile` refused: its size, else its type.
    static func fileRefusal(size: UInt64) -> UserFacingError {
        size > 50 * 1024 * 1024 ? tooLarge : unsupportedType
    }

    /// A dropped file the provider would not hand over or that would not copy.
    static let dropUnreadable = make(
        "inbox.dropUnreadable",
        String(localized: "A dropped file couldn't be copied."),
        String(localized: "Nothing was captured. Try dropping it again.")
    )

    /// A dropped file copied but would not open.
    static let dropUnopenable = make(
        "inbox.dropUnopenable",
        String(localized: "A dropped file couldn't be opened."),
        String(localized: "Nothing was captured from it. Try dropping it again.")
    )

    /// More than one item of a drop failed, for whatever reasons; `first`
    /// is the first one's row, when it has one.
    static func dropFailed(_ count: Int, first: UserFacingError?) -> UserFacingError {
        make(
            "inbox.dropFailed",
            String(localized: "\(count) items couldn't be added."),
            first.map { String(localized: "One reason: \($0.title)") }
        )
    }

    static let microphoneDenied = make(
        "inbox.microphoneDenied",
        String(localized: "Microphone access denied."),
        String(localized: "Allow Memry to use the microphone in Settings to record voice memos.")
    )

    static let noMicrophone = make(
        "inbox.noMicrophone",
        String(localized: "No microphone found."),
        String(localized: "Voice memos need a microphone. Nothing was recorded.")
    )

    static let recordingFailed = make(
        "inbox.recordingFailed",
        String(localized: "Failed to start recording."),
        String(localized: "Nothing was recorded. Try again.")
    )
}
