import MemryCore
import SwiftUI

// Lens step 08 (#5981). The vault shell's one Lens presenter. Every app-wide
// Scan document (`LensEntry`) lands here, so `LensFlowSheet` opens from one
// place, never over another sheet.
//
// **Quick Capture hand-off.** The shell closes Quick Capture first and asks
// only once it is gone (`VaultTabsView`). Its draft lives on the vault's
// `QuickCapture`, so closing loses nothing; a scan that saves nothing
// reopens Quick Capture once this sheet is gone.
//
// **The toast waits for the sheet** (#6667). The shell clears a receipt 4 s
// after it is set, so one set at Save lost the dismiss animation's time
// under the sheet, and all of it when the dismiss was slow. The save's
// receipt goes to the shell once the sheet is gone, so every route shows
// the toast for the same time.

extension View {
    func lensPresenter(
        _ request: Binding<LensEntry?>,
        receipt: Binding<CaptureReceipt?>,
        openCapture: @escaping () -> Void
    ) -> some View {
        modifier(LensShellPresenter(request: request, receipt: receipt, openCapture: openCapture))
    }
}

/// One open `LensFlowSheet`, kept for telemetry, the toast, and the return to Quick Capture.
@MainActor
final class LensScanSession: Identifiable {
    let model: LensViewModel
    let entry: LensEntry
    let started = Date()
    /// The save's toast, shown once the sheet is gone.
    var receipt: CaptureReceipt?
    var saved: Bool { receipt != nil }

    init(model: LensViewModel, entry: LensEntry) {
        self.model = model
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
    @State private var scan: LensScanSession?
    /// The session just dismissed: `onDismiss` runs after the item is cleared.
    @State private var closingScan: LensScanSession?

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
                    session.receipt = saved.captureReceipt
                }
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
        guard scan == nil else { return }
        switch entry.kind {
        case let .document(launch):
            let session = LensScanSession(model: LensViewModel(request: launch, pipeline: pipeline), entry: entry)
            closingScan = session
            scan = session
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
        if let saved = session.receipt {
            receipt = saved
        } else if session.entry.returnsToCapture {
            openCapture()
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
