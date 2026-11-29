import MemryCore
import SwiftUI

// Lens step 06 (#5979). The paperclip's and the catalog's Scan document and
// Scan text, on every page `NotePageContent` draws: notes and journal days.
// Scan document opens Lens with this page as its destination, saved through
// the live editor (`LensSavePipeline.live`). Scan text puts its text in at
// the caret the sheet opened from (`EditorSession.insertScannedText`).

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
    @State private var scanningText = false
    /// Scan text's "Choose photo for OCR": Lens opens once the sheet is gone.
    @State private var photoForText = false
    /// A Lens save that went somewhere other than this page.
    @State private var receipt: LensReceipt?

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
                switch picked {
                case .scan:
                    source = nil
                    lens = .documentScan
                case .scanText:
                    source = nil
                    scanningText = true
                default:
                    break
                }
            }
            .fullScreenCover(item: $lens) { initial in
                LensFlowSheet(
                    request: LensLaunchRequest(
                        initialSource: initial,
                        defaultDestination: .currentNote(id: composer.noteId, title: title),
                        currentNote: (composer.noteId, title)
                    ),
                    pipeline: .live(dependencies),
                    notes: notes
                ) { saved in
                    if saved.destination.kind != .currentNote { receipt = saved }
                }
            }
            .sheet(isPresented: $scanningText, onDismiss: {
                if photoForText {
                    photoForText = false
                    lens = .photoLibrary
                }
            }, content: {
                LiveTextScannerSheet(
                    onChoosePhotoForOCR: { photoForText = true },
                    onCancel: { session.scanTextTarget = nil },
                    onComplete: { scanned in
                        session.insertScannedText(scanned.paragraphs, at: session.scanTextTarget)
                        session.scanTextTarget = nil
                    }
                )
            })
            .safeAreaInset(edge: .top) {
                if let receipt {
                    CaptureToast(receipt: receipt.captureReceipt) { view(receipt) }
                        .padding(.bottom, Tokens.Space.small)
                }
            }
            .task(id: receipt) {
                guard let receipt else { return }
                UIAccessibility.post(notification: .announcement, argument: receipt.message)
                try? await Task.sleep(for: .seconds(4))
                self.receipt = nil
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
        receipt = nil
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
