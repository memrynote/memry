import MemryCore
import SwiftUI

// Lens step 06 (#5979). The paperclip's and the catalog's Scan document, on
// every page `NotePageContent` draws: notes and journal days. It opens Lens
// with this page as its destination, saved through the live editor
// (`LensSavePipeline.live`). Scan text is the system's camera input in the
// caret's block (`EditorSession.startCameraScan`, #6120).

struct EditorScanSources: ViewModifier {
    @Binding var source: EditorAttachmentSource?
    let composer: NoteAttachmentComposer
    let editorModel: NoteEditorViewModel
    let filler: (any VaultFilling)?
    let notes: [NoteSummary]
    let title: String
    /// Pushes a note: a Lens save's View, when it went to another note.
    let open: ((NoteRoute) -> Void)?

    @State private var lens: LensCaptureSource?
    /// A Lens save that went somewhere other than this page.
    @State private var toast = CaptureToastState<LensReceipt>()

    @Environment(\.journalStore) private var journalStore
    @Environment(\.inboxStore) private var inboxStore
    @Environment(\.requestVaultSync) private var requestVaultSync
    @Environment(\.vaultSearchIndex) private var searchIndex
    @Environment(\.openJournalDay) private var openJournalDay
    @Environment(InboxRouter.self) private var inboxRouter: InboxRouter?
    @Environment(TasksRouter.self) private var tasksRouter: TasksRouter?

    private var session: EditorSession { editorModel.session }

    func body(content: Content) -> some View {
        content
            .onChange(of: source) { _, picked in
                guard picked == .scan else { return }
                source = nil
                lens = .documentScan
            }
            .fullScreenCover(item: $lens, onDismiss: toast.sheetGone) { initial in
                LensFlowSheet(
                    request: LensLaunchRequest(
                        initialSource: initial,
                        defaultDestination: .currentNote(id: composer.noteId, title: title),
                        currentNote: (composer.noteId, title)
                    ),
                    pipeline: .live(dependencies),
                    notes: notes
                ) { saved in
                    if saved.destination.kind != .currentNote { toast.hold(saved) }
                }
                .onAppear(perform: toast.sheetOpened)
            }
            .safeAreaInset(edge: .top) {
                if let receipt = toast.receipt {
                    CaptureToast(receipt: receipt.captureReceipt) { view(receipt) }
                        .padding(.bottom, Tokens.Space.small)
                }
            }
            .task(id: toast.showing) {
                guard let receipt = toast.receipt else { return }
                UIAccessibility.post(notification: .announcement, argument: receipt.message)
                await toast.expire { try await Task.sleep(for: $0) }
            }
    }

    private var dependencies: LensLiveDependencies {
        LensLiveDependencies(
            session: session,
            composer: composer,
            writer: editorModel.notes,
            editor: editorModel.vaultEditor,
            filler: filler,
            journalStore: journalStore,
            inboxStore: inboxStore,
            requestSync: requestVaultSync,
            searchIndex: searchIndex
        )
    }

    private func view(_ saved: LensReceipt) {
        toast.clear()
        switch saved.destination {
        case .currentNote, .existingNote, .newNote:
            open?(NoteRoute(id: saved.targetId))
        case let .journal(date):
            openJournalDay?(date)
        case .inbox:
            if let tasksRouter { inboxRouter?.openItem(saved.targetId, in: tasksRouter) }
        }
    }
}
