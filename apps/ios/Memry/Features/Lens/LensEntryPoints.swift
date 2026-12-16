import SwiftUI

// Lens step 08 (#5981). What an app-wide Scan document asks the vault shell
// to open. Quick Capture, the Inbox composer, the Notes "+", the Journal day
// menu and the ⇧⌘D command all hand one of these to `LensShellPresenter`,
// which owns the one sheet that shows it: two entry points can never stack
// two sheets (`MemryCommands` single-presentation rule). Scan text opens no
// sheet: it is the system's camera input in a text field (`CameraTextCapture`).

/// One request for the shell's Lens presenter.
struct LensEntry: Equatable {
    enum Kind: Equatable {
        case document(LensLaunchRequest)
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

    /// Quick Capture's Scan document: it files where the picked chip would.
    static func quickCapture(kind: CaptureKind, today: String) -> LensEntry {
        var entry = document(kind.lensDestination(today: today), from: .home)
        entry.returnsToCapture = true
        return entry
    }

    /// ⇧⌘D from anywhere: Inbox when it is on, else a new note.
    static func scanDocumentCommand(inboxOn: Bool) -> LensEntry {
        document(inboxOn ? .inbox : .newNote(title: "", folderPath: nil), from: .app)
    }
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

extension EnvironmentValues {
    /// Opens a Lens flow over the vault shell; `nil` outside one.
    @Entry var openLens: ((LensEntry) -> Void)?
}

enum LensEntryCopy {
    static let scanDocument = String(localized: "Scan document")
    static let scanText = String(localized: "Scan text")
    static let scanDocumentSymbol = "doc.viewfinder"
    static let scanTextSymbol = "text.viewfinder"
}
