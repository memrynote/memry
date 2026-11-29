import MemryCore
import SwiftUI

// Lens step 08 (#5981). The vault shell's one Lens presenter. Every app-wide
// entry point (`LensEntry`) lands here, so `LensFlowSheet` and
// `LiveTextScannerSheet` open from one place, never over another sheet.
//
// **Quick Capture hand-off.** The shell closes Quick Capture first and asks
// only once it is gone (`VaultTabsView`). Its draft lives on the vault's
// `QuickCapture`, so closing loses nothing; a scan that saves nothing, and
// every Scan text aimed at the draft, reopens Quick Capture once this sheet
// is gone.
//
// **Scan text saved straight to a note or a day** writes through the same
// `LensSavePipeline` as a document. When that write fails, the text goes into
// the Quick Capture draft and Quick Capture opens, so it is never dropped.

extension View {
    func lensPresenter(
        _ request: Binding<LensEntry?>,
        receipt: Binding<CaptureReceipt?>,
        openCapture: @escaping () -> Void
    ) -> some View {
        modifier(LensShellPresenter(request: request, receipt: receipt, openCapture: openCapture))
    }
}

/// One open `LensFlowSheet`, kept for telemetry and the return to Quick Capture.
@MainActor
final class LensScanSession: Identifiable {
    let model: LensViewModel
    let entry: LensEntry
    let started = Date()
    var saved = false

    init(model: LensViewModel, entry: LensEntry) {
        self.model = model
        self.entry = entry
    }
}

/// One open `LiveTextScannerSheet` and the text it produced, if any.
@MainActor
final class LensTextSession: Identifiable {
    let target: LiveTextTarget
    let entry: LensEntry
    var scanned: LensScannedText?

    init(target: LiveTextTarget, entry: LensEntry) {
        self.target = target
        self.entry = entry
    }
}

private struct LensShellPresenter: ViewModifier {
    @Binding var request: LensEntry?
    @Binding var receipt: CaptureReceipt?
    let openCapture: () -> Void

    @Environment(\.vaultBrowse) private var browse
    @Environment(\.inboxStore) private var inboxStore
    @Environment(\.journalStore) private var journalStore
    @Environment(\.requestVaultSync) private var requestVaultSync
    @Environment(\.vaultSearchIndex) private var searchIndex
    @Environment(\.quickCapture) private var capture
    @State private var scan: LensScanSession?
    @State private var textScan: LensTextSession?
    /// The session just dismissed: `onDismiss` runs after the item is cleared.
    @State private var closingScan: LensScanSession?
    @State private var closingText: LensTextSession?
    /// A failed Scan text save asked for Quick Capture while a Lens sheet showed.
    @State private var captureAfterLens = false

    func body(content: Content) -> some View {
        content
            .environment(\.openLens) { request = $0 }
            .onChange(of: request) { _, entry in
                guard let entry else { return }
                request = nil
                start(entry)
            }
            .sheet(item: $scan, onDismiss: finishScan) { session in
                LensShellFlow(session: session, browse: browse) { saved in
                    session.saved = true
                    receipt = saved.captureReceipt
                }
            }
            .sheet(item: $textScan, onDismiss: finishText) { session in
                LiveTextScannerSheet { session.scanned = $0 }
            }
    }

    private var pipeline: LensSavePipeline {
        LensSavePipeline.live(LensLiveDependencies(
            writer: browse?.writer,
            editor: browse?.editor,
            filler: browse?.filler,
            journalStore: journalStore,
            inboxStore: inboxStore,
            requestSync: requestVaultSync,
            searchIndex: searchIndex
        ))
    }

    private func start(_ entry: LensEntry) {
        // One Lens sheet at a time: a second request while one shows is dropped.
        guard scan == nil, textScan == nil else { return }
        switch entry.kind {
        case let .document(launch):
            let session = LensScanSession(model: LensViewModel(request: launch, pipeline: pipeline), entry: entry)
            closingScan = session
            scan = session
        case let .text(target):
            let session = LensTextSession(target: target, entry: entry)
            closingText = session
            textScan = session
        }
    }

    private func finishScan() {
        guard let session = closingScan else { return }
        closingScan = nil
        let model = session.model
        let outcome: TelemetryResult = session.saved ? .success : model.saveState.failure != nil ? .failed : .canceled
        let facts = LensScanFacts(
            source: model.request.initialSource,
            mode: model.outputMode,
            destination: model.destination.kind,
            pageCount: model.pages.count,
            outcome: outcome,
            duration: Date().timeIntervalSince(session.started)
        )
        LensTelemetry.record(LensTelemetry.scanCompleted(facts, surface: session.entry.surface))
        if model.ocrState != .idle {
            LensTelemetry.record(LensTelemetry.ocrCompleted(
                source: "lens_pages",
                pageCount: model.pages.count,
                outcome: LensTelemetry.outcome(model.ocrState),
                surface: session.entry.surface
            ))
        }
        if !session.saved, session.entry.returnsToCapture { captureAfterLens = true }
        openPendingCapture()
    }

    private func finishText() {
        guard let session = closingText else { return }
        closingText = nil
        LensTelemetry.record(LensTelemetry.ocrCompleted(
            source: "live_text",
            pageCount: nil,
            outcome: session.scanned == nil ? .canceled : .success,
            surface: session.entry.surface
        ))
        switch session.target {
        case let .captureDraft(kind):
            if let text = session.scanned?.plainText { capture?.homeDraft.appendScanned(text, kind: kind) }
            captureAfterLens = true
        case let .save(destination):
            if let scanned = session.scanned { Task { await save(scanned, to: destination) } }
        }
        openPendingCapture()
    }

    private func openPendingCapture() {
        guard captureAfterLens else { return }
        captureAfterLens = false
        openCapture()
    }

    /// SwiftUI drops a sheet asked for over another one, which would leave
    /// Quick Capture's `capturing` stuck true. Over a Lens sheet, Quick Capture
    /// opens when that sheet closes. Over any other sheet, the text stays in
    /// the draft for the next time Quick Capture opens.
    private func reopenCapture() {
        if scan != nil || textScan != nil {
            captureAfterLens = true
        } else if !MemryCommands.isPresenting {
            openCapture()
        }
    }

    private func save(_ scanned: LensScannedText, to destination: LensDestination) async {
        let firstLine = scanned.paragraphs.first.map { String($0.prefix(80)) } ?? ""
        let payload = LensPreparedPayload(
            mode: .ocrText, attachments: [], paragraphs: scanned.paragraphs, suggestedTitle: firstLine
        )
        switch await pipeline.save(payload, to: destination) {
        case let .success(saved):
            receipt = saved.captureReceipt
        case let .failure(error):
            Log.capture.error("a scanned text did not save; kept in quick capture", .code(error.code))
            capture?.homeDraft.appendScanned(scanned.plainText, kind: destination.captureKind)
            reopenCapture()
        }
    }
}

/// `LensFlowSheet` with the vault's folders and notes for its destination
/// picker, read when the sheet opens.
private struct LensShellFlow: View {
    let session: LensScanSession
    let browse: VaultBrowseViewModel?
    let saved: (LensReceipt) -> Void
    @State private var folders: [FolderSummary] = []
    @State private var notes: [NoteSummary] = []

    var body: some View {
        LensFlowSheet(model: session.model, folders: folders, notes: notes, onSaved: saved)
            .task {
                guard let reader = browse?.reader else { return }
                do {
                    folders = try await reader.folders()
                    notes = try await reader.list()
                } catch {
                    // The picker still offers Inbox, Journal and a new note.
                    let code = ErrorMapping.userFacing(error).code
                    Log.storage.error("lens could not read the vault outline", .code(code))
                }
            }
    }
}
