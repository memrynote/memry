import SwiftUI
import VisionKit

// Lens step 08 (#5981). What an app-wide Lens entry point asks the vault
// shell to open. Quick Capture, the Inbox composer, the Notes "+", the Journal
// day menu and the ⇧⌘D / ⇧⌘T commands all hand one of these to
// `LensShellPresenter`, which owns the one sheet that shows it: two entry
// points can never stack two sheets (`MemryCommands` single-presentation rule).

/// Where Scan text's recognized text goes.
enum LiveTextTarget: Equatable {
    /// Appended to Home's Quick Capture draft, which then reopens so the user
    /// picks where it goes. `kind` preselects that chip.
    case captureDraft(CaptureKind?)
    /// Saved straight to `destination` as OCR text.
    case save(LensDestination)
}

/// One request for the shell's Lens presenter.
struct LensEntry: Equatable {
    enum Kind: Equatable {
        case document(LensLaunchRequest)
        case text(LiveTextTarget)
    }

    /// Fresh per request, so asking twice for the same scan opens it twice.
    let id = UUID()
    let kind: Kind
    /// Where it was asked from, for telemetry only.
    let surface: TelemetrySurface
    /// Started from Quick Capture: a scan that saves nothing returns there.
    var returnsToCapture = false

    static func document(
        _ destination: LensDestination,
        from surface: TelemetrySurface,
        source: LensCaptureSource = .documentScan
    ) -> LensEntry {
        LensEntry(
            kind: .document(LensLaunchRequest(initialSource: source, defaultDestination: destination)),
            surface: surface
        )
    }

    static func text(_ target: LiveTextTarget, from surface: TelemetrySurface) -> LensEntry {
        LensEntry(kind: .text(target), surface: surface)
    }

    /// A Quick Capture scan button: the document scan files where the picked
    /// chip would, and the text scan lands back in the draft.
    static func quickCapture(_ scan: LensScanKind, kind: CaptureKind, today: String) -> LensEntry {
        var entry = switch scan {
        case .document: document(kind.lensDestination(today: today), from: .home)
        case .text: text(.captureDraft(kind), from: .home)
        }
        entry.returnsToCapture = true
        return entry
    }

    /// ⇧⌘D from anywhere: Inbox when it is on, else a new note.
    static func scanDocumentCommand(inboxOn: Bool) -> LensEntry {
        document(inboxOn ? .inbox : .newNote(title: "", folderPath: nil), from: .app)
    }

    /// ⇧⌘T from anywhere: the text goes to Quick Capture to be filed.
    static func scanTextCommand() -> LensEntry { text(.captureDraft(nil), from: .app) }
}

/// The two Lens flows an entry point offers.
enum LensScanKind {
    case document, text
}

extension CaptureKind {
    /// Where a scan started from this Quick Capture chip saves by default. A
    /// task has no attachments, so its scan goes to Inbox for triage.
    func lensDestination(today: String) -> LensDestination {
        switch self {
        case .inbox, .task: .inbox
        case .note: .newNote(title: "", folderPath: nil)
        case .journal: .journal(date: today)
        }
    }
}

extension LensDestination {
    /// The Quick Capture chip that files to the same place, for a scanned
    /// text whose direct save failed and that falls back to the draft.
    var captureKind: CaptureKind {
        switch self {
        case .currentNote, .existingNote, .newNote: .note
        case .journal: .journal
        case .inbox: .inbox
        }
    }
}

extension CaptureDraft {
    /// Adds scanned text below what the draft already holds. Never replaces
    /// it: the draft may hold text the user typed before scanning.
    func appendScanned(_ scanned: String, kind: CaptureKind?) {
        let trimmed = scanned.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        text = text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? trimmed : text + "\n" + trimmed
        if let kind { self.kind = kind }
    }
}

enum LensEntryAvailability {
    /// Live camera text needs `DataScannerViewController`'s hardware. Scan
    /// document always shows: without a scanner it opens the source chooser.
    @MainActor static var liveText: Bool { DataScannerViewController.isSupported }
}

extension EnvironmentValues {
    /// Opens a Lens flow over the vault shell; `nil` outside one.
    @Entry var openLens: ((LensEntry) -> Void)?
}

enum LensEntryCopy {
    static let scanDocument = "Scan document"
    static let scanText = "Scan text"
    static let scanDocumentSymbol = "doc.viewfinder"
    static let scanTextSymbol = "text.viewfinder"
}
