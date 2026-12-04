import Foundation
import MemryCore

// Lens step 04 (#5977). Output modes, prepared payloads, destinations,
// receipts, writer seams, copy, and mapped errors shared by `LensSavePipeline`
// and `LensDestinationPicker`.

/// How a Lens capture is saved into its chosen destination.
enum LensOutputMode: String, CaseIterable, Identifiable, Sendable {
    case searchablePDF
    case images
    case ocrText
    case documentAndText

    var id: String { rawValue }

    var title: String {
        switch self {
        case .searchablePDF: "Searchable PDF"
        case .images: "Image"
        case .ocrText: "Text only (OCR)"
        case .documentAndText: "Document + Text"
        }
    }

    /// Singular "Image" for one page, plural "Images" for multiple pages.
    func title(pageCount: Int) -> String {
        if self == .images, pageCount > 1 { return "Images" }
        return title
    }

    var systemImage: String {
        switch self {
        case .searchablePDF: "doc.richtext"
        case .images: "photo.on.rectangle"
        case .ocrText: "text.alignleft"
        case .documentAndText: "doc.text.image"
        }
    }

    var includesAttachments: Bool { self != .ocrText }
    var includesText: Bool { self == .ocrText || self == .documentAndText }
}

/// Ready-to-save output produced by Lens scanning and OCR.
struct LensPreparedPayload: Equatable, Sendable {
    let mode: LensOutputMode
    /// Empty for `.ocrText`; 1 PDF for `.searchablePDF`; 1+ JPEGs for `.images`;
    /// 1 PDF or 1+ JPEGs for `.documentAndText`.
    let attachments: [AttachmentPayload]
    /// Empty for `.searchablePDF` / `.images`; OCR paragraphs for `.ocrText` /
    /// `.documentAndText`.
    let paragraphs: [String]
    let suggestedTitle: String

    /// Trimmed non-empty OCR paragraphs in original order.
    var nonEmptyParagraphs: [String] {
        paragraphs
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
    }

    /// OCR paragraphs joined with blank lines for plain-text targets (Inbox).
    var joinedText: String {
        nonEmptyParagraphs.joined(separator: "\n\n")
    }

    /// Suggested title with fallback when blank.
    var resolvedTitle: String {
        let trimmed = suggestedTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? LensDestination.fallbackNoteTitle : trimmed
    }
}

/// Where a Lens capture lands.
enum LensDestination: Equatable, Hashable, Sendable {
    /// Only offered when invoked from an active note or journal editor.
    case currentNote(id: String, title: String)
    case existingNote(id: String, title: String)
    case newNote(title: String, folderPath: String?)
    /// Addressed by `YYYY-MM-DD` date, never by `j<date>`.
    case journal(date: String)
    case inbox

    /// Picker chip kinds in display order.
    enum Kind: String, CaseIterable, Identifiable, Sendable {
        case currentNote
        case newNote
        case existingNote
        case journal
        case inbox

        var id: String { rawValue }

        var title: String {
            switch self {
            case .currentNote: "Current Note"
            case .newNote: "New Note"
            case .existingNote: "Existing Note"
            case .journal: "Journal"
            case .inbox: InboxCopy.title
            }
        }

        var systemImage: String {
            switch self {
            case .currentNote: "doc.text"
            case .newNote: "doc.badge.plus"
            case .existingNote: "doc.on.doc"
            case .journal: "book"
            case .inbox: "tray.and.arrow.down"
            }
        }

        var accessibilityIdentifier: String { "lens.destination.\(rawValue)" }

        /// Available destination chips, hiding Current Note when no editor is
        /// active and hiding disabled modules (`LocalSettings`).
        @MainActor
        static func available(
            hasCurrentNote: Bool,
            isFeatureOn: (AppFeature) -> Bool = { LocalSettings.shared.isOn($0) }
        ) -> [Kind] {
            allCases.filter { kind in
                switch kind {
                case .currentNote: hasCurrentNote
                case .newNote, .existingNote: true
                case .journal: isFeatureOn(.journal)
                case .inbox: isFeatureOn(.inbox)
                }
            }
        }
    }

    static let fallbackNoteTitle = "Untitled Scan"

    var kind: Kind {
        switch self {
        case .currentNote: .currentNote
        case .existingNote: .existingNote
        case .newNote: .newNote
        case .journal: .journal
        case .inbox: .inbox
        }
    }

    /// Today's local journal key, respecting `MEMRY_JOURNAL_TODAY` in debug builds.
    static func defaultJournalDate(clock: () -> Date = Date.init) -> String {
        JournalClock.debugPin() ?? JournalDates.key(clock())
    }
}

/// What a Lens save left behind, mapping cleanly into `CaptureReceipt` so
/// tapping "View" in `CaptureToast` opens the saved note, journal day, or inbox item.
struct LensReceipt: Equatable, Sendable {
    let destination: LensDestination
    /// Note id for notes, `YYYY-MM-DD` date for journal, primary item id for Inbox.
    let targetId: String
    /// Uploaded attachment ids (or captured Inbox item ids for file captures).
    let attachmentIds: [String]
    let message: String

    var captureReceipt: CaptureReceipt {
        let kind: CaptureKind = switch destination {
        case .currentNote, .existingNote, .newNote: .note
        case .journal: .journal
        case .inbox: .inbox
        }
        return CaptureReceipt(kind: kind, id: targetId, message: message)
    }
}

/// Uploaded attachment paired with the `AttachmentBlock` ready to insert.
struct LensUploadedAttachment: Equatable, Sendable {
    let attachmentId: String
    let block: AttachmentBlock
}

// MARK: - Writer seams

/// Active editor seam for `.currentNote`, keeping undo and live rendering intact.
@MainActor
protocol LensNoteAttaching: AnyObject {
    var noteId: String { get }
    func upload(_ payload: AttachmentPayload) async -> Result<LensUploadedAttachment, UserFacingError>
    func detach(attachmentId: String) async
    func insertAttachment(_ block: AttachmentBlock, after blockId: String?) async -> Result<String, UserFacingError>
    func insertParagraph(_ text: String, after blockId: String?) async -> Result<String, UserFacingError>
}

/// Note creation, attachment upload, and block editing seam.
protocol LensNoteWriting: Sendable {
    func createNote(title: String, folderPath: String?) async throws -> String
    func deleteNote(id: String) async throws
    func uploadAttachment(noteId: String, filename: String, mimeType: String, bytes: Data) async throws -> String
    func detachAttachment(noteId: String, attachmentId: String) async throws
    func editBlock(noteId: String, _ edit: BlockEdit) async throws -> Bool
}

/// Journal seam addressed strictly by `YYYY-MM-DD` date (never `j<date>`).
protocol LensJournalWriting: Sendable {
    func entryId(date: String) async throws -> String?
    func editDay(date: String, edit: BlockEdit) async throws -> JournalEditResult
    func deleteDay(date: String) async throws
    func uploadAttachment(noteId: String, filename: String, mimeType: String, bytes: Data) async throws -> String
    func detachAttachment(noteId: String, attachmentId: String) async throws
    func finishWrite(date: String) async
}

/// Inbox capture seam wrapping `InboxStore`.
@MainActor
protocol LensInboxCapturing: AnyObject {
    func captureFile(
        data: Data, filename: String, mimeType: String, source: String
    ) async -> Result<String, UserFacingError>
    func captureText(_ text: String, force: Bool, source: String) async -> Result<String, UserFacingError>
    func setContent(itemId: String, content: String) async -> Result<Void, UserFacingError>
    func deleteItem(id: String) async
}

/// Live dependencies bundled for `LensSavePipeline.live(_:)`.
@MainActor
struct LensLiveDependencies {
    var session: EditorSession?
    var composer: NoteAttachmentComposer?
    var writer: (any NotesWriting)?
    var editor: (any BlockEditing)?
    var filler: (any VaultFilling)?
    var journalStore: JournalStore?
    var inboxStore: InboxStore?
    var notifyJournalWrite: @MainActor () -> Void = {}
    var requestSync: (@MainActor () -> Void)?
    var searchIndex: VaultSearchIndex?
}

enum LensCopy {
    static let destinationHeading = "Save to"
    static let newNoteTitlePlaceholder = "Note title"
    static let folderLabel = "Folder"
    static let vaultRoot = "Vault root"
    static let chooseFolderTitle = "Choose folder"
    static let chooseNotePlaceholder = "Choose a note"
    static let chooseNoteTitle = "Choose note"
    static let searchNotesPrompt = "Search notes"
    static let today = "Today"
    static let pickDate = "Pick date"
    static let inboxSummary = "Saves to Inbox for later triage"
    static let untitledNote = "Untitled"
    static let cancel = "Cancel"

    static func savedMessage(for destination: LensDestination, itemCount: Int = 1) -> String {
        switch destination {
        case .currentNote: "Added to current note"
        case .existingNote: "Added to note"
        case .newNote: "Saved as new note"
        case let .journal(date):
            date == LensDestination.defaultJournalDate()
                ? "Added to today's journal"
                : "Added to journal (\(date))"
        case .inbox:
            itemCount > 1 ? "Added \(itemCount) items to Inbox" : "Added to Inbox"
        }
    }
}

extension LensDestination {
    /// A scan PDF stored as `<prefix>-scan-<stamp>.pdf`, whatever the title:
    /// a long or CJK title never reaches the file system or desktop's download
    /// sanitize. Only its card shows `scanName` (#6669).
    func scanPayload(_ pdf: Data, at date: Date) -> AttachmentPayload {
        let filename = NoteAttachmentComposer.capturedName("scan", at: date, extension: "pdf")
        return AttachmentPayload(filename: filename, mimeType: "application/pdf", bytes: pdf, name: scanName(at: date))
    }

    /// The scan PDF's name on its card: a new note's title, otherwise
    /// `Scan <date> at <time>`.
    func scanName(at date: Date, timeZone: TimeZone = .current) -> String {
        if case let .newNote(title, _) = self {
            let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
            if trimmed.lowercased().hasSuffix(".pdf") { return trimmed }
            if !trimmed.isEmpty { return "\(trimmed).pdf" }
        }
        return AttachmentPayload.scanName(at: date, timeZone: timeZone)
    }
}

extension ErrorMapping {
    static let lensEmptyPayload = UserFacingError(
        code: "lens.emptyPayload",
        title: "Nothing to save.",
        guidance: "Scan a page or choose an output mode with content.",
        recourse: .blocked,
        isUserVisible: true
    )

    static let lensInvalidDestination = UserFacingError(
        code: "lens.invalidDestination",
        title: "Choose a valid destination.",
        guidance: "Pick a note, journal day, or Inbox before saving.",
        recourse: .blocked,
        isUserVisible: true
    )

    static let lensEditorInsertFailed = UserFacingError(
        code: "lens.editorInsertFailed",
        title: "The scan could not be inserted into this note.",
        guidance: "Try saving again, or choose New Note.",
        recourse: .retry,
        isUserVisible: true
    )

    static let lensInboxCaptureFailed = UserFacingError(
        code: "lens.inboxCaptureFailed",
        title: "The scan could not be saved to Inbox.",
        guidance: "Try again.",
        recourse: .retry,
        isUserVisible: true
    )
}
