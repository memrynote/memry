import Foundation
import MemryCore
import SwiftUI

// One note: its cover, title and metadata, the body as blocks, and the
// sections under it (review, backlinks, reminders, tasks).
//
// This began as T157's read-only text preview; the body is now the core's
// block list drawn by `NoteBlocksView`, and a vault with a signing identity
// edits it in place. The preview (`NoteBodyView`) remains only for a note
// whose blocks are not on this phone.
//
// **Tokens only** (T160): no font, colour, spacing or radius literal appears
// here. Logical edges, Dynamic Type from the type roles, and reduce-motion
// branched inside `calmAnimation` on every evaluation.

struct NoteReadView: View {
    @State private var model: NoteReadViewModel

    /// The production entry point. `NotesListView.body`'s one
    /// `navigationDestination(for: NoteRoute.self)` calls exactly this, with
    /// the browse model's own reader — which on the production graph is
    /// `CoreNotesReader` over the shell's serial core queue.
    ///
    /// `State(initialValue:)` so the model outlives a re-render: a model minted
    /// in `body` would re-read the note, and its CRDT apply, every frame.
    /// Pushes another note onto the enclosing stack.
    ///
    /// Handed down rather than declared here: the destination stays registered
    /// once, on `NotesListView.body`, because a `navigationDestination`
    /// declared beside a lazily-realised row is registered only once that row
    /// has been drawn, and a restored path would then resolve against a stack
    /// that never heard of the route (research R15).
    ///
    /// `nil` for a caller with no stack — a preview, or a test rendering this
    /// screen alone. Wiki links then draw as links and go nowhere, which is
    /// the truth about that context.
    private let open: ((NoteRoute) -> Void)?
    /// Where a `#tag` goes (N600). `nil` leaves tags marked but inert.
    private let openTag: ((String) -> Void)?
    /// Where this note's scroll offset is kept across launches.
    private let scrollKey: String

    init(
        route: NoteRoute,
        reader: any NotesReading,
        filler: (any VaultFilling)? = nil,
        editor: (any BlockEditing)? = nil,
        metadataWriter: (any NoteMetadataWriting)? = nil,
        writer: (any NotesWriting)? = nil,
        search: (any VaultSearching)? = nil,
        open: ((NoteRoute) -> Void)? = nil,
        openTag: ((String) -> Void)? = nil,
        noteTasks: (any NoteTaskWriting)? = nil,
        notifications: NotificationCenter = .default,
        initialNotes: [NoteSummary] = [],
        initialTags: [TagSummary] = [],
        linkIndexStore: VaultLinkIndexStore? = nil
    ) {
        self.open = open
        self.openTag = openTag
        scrollKey = "note.\(route.id)"
        _actions = State(initialValue: NotePageActions(noteId: route.id, writer: writer))
        _backlinks = State(initialValue: BacklinksViewModel(noteId: route.id, search: search))
        _unlinkedMentions = State(
            initialValue: UnlinkedMentionsViewModel(
                noteId: route.id, search: search, reader: reader, editor: editor
            )
        )
        _reminders = State(initialValue: NoteRemindersViewModel(noteId: route.id, reader: reader, writer: writer))
        _linkedTasks = State(initialValue: LinkedTasksViewModel(noteId: route.id, reader: reader))
        _taskActions = State(initialValue: NoteTaskActions(noteId: route.id, tasks: noteTasks))
        _model = State(
            initialValue: NoteReadViewModel(
                route: route, reader: reader, filler: filler,
                reachability: PathReachability.forAttachments,
                initialNotes: initialNotes, initialTags: initialTags,
                linkIndexStore: linkIndexStore
            )
        )
        _composer = State(
            initialValue: NoteAttachmentComposer(noteId: route.id, filler: filler)
        )
        _editorModel = State(
            initialValue: NoteEditorViewModel(
                noteId: route.id, editor: editor, notes: writer, vaultEditor: editor, notifications: notifications
            )
        )
        _metadataModel = State(
            initialValue: NoteMetadataViewModel(noteId: route.id, writer: metadataWriter)
        )
    }

    init(
        model: NoteReadViewModel,
        editor: (any BlockEditing)? = nil,
        metadataWriter: (any NoteMetadataWriting)? = nil,
        writer: (any NotesWriting)? = nil,
        search: (any VaultSearching)? = nil,
        open: ((NoteRoute) -> Void)? = nil,
        openTag: ((String) -> Void)? = nil,
        noteTasks: (any NoteTaskWriting)? = nil,
        notifications: NotificationCenter = .default
    ) {
        self.open = open
        self.openTag = openTag
        scrollKey = "note.\(model.route.id)"
        _actions = State(initialValue: NotePageActions(noteId: model.route.id, writer: writer))
        _backlinks = State(
            initialValue: BacklinksViewModel(noteId: model.route.id, search: search)
        )
        _unlinkedMentions = State(
            initialValue: UnlinkedMentionsViewModel(
                noteId: model.route.id, search: search, reader: model.reader, editor: editor
            )
        )
        _reminders = State(
            initialValue: NoteRemindersViewModel(
                noteId: model.route.id, reader: model.reader, writer: writer
            )
        )
        _linkedTasks = State(
            initialValue: LinkedTasksViewModel(noteId: model.route.id, reader: model.reader)
        )
        _taskActions = State(
            initialValue: NoteTaskActions(noteId: model.route.id, tasks: noteTasks)
        )
        _model = State(initialValue: model)
        _composer = State(initialValue: NoteAttachmentComposer(noteId: model.route.id, filler: model.filler))
        // A fresh session counts writes from 0 while `model` may keep a
        // `blocksGeneration` from an earlier page's session (#4738). The
        // stamp only holds back a read older than a row's own write, and
        // this page's rows start with none, so an old stamp draws for them;
        // `loadBlocks` stamps from this session from its next read on.
        _editorModel = State(
            initialValue: NoteEditorViewModel(
                noteId: model.route.id, editor: editor, notes: writer, vaultEditor: editor,
                notifications: notifications
            )
        )
        _metadataModel = State(
            initialValue: NoteMetadataViewModel(noteId: model.route.id, writer: metadataWriter)
        )
    }

    /// The body write surface. Read-only when absent.
    @State private var editorModel: NoteEditorViewModel

    /// The metadata write surface. Read-only when absent.
    @State private var metadataModel: NoteMetadataViewModel

    /// Adds and removes this note's attachments.
    @State private var composer: NoteAttachmentComposer

    /// This session's undo history (N509).
    @State private var history = EditorUndoStack()

    /// The page menu's three write actions (N808).
    @State private var actions: NotePageActions

    /// The notes linking here (N800).
    @State private var backlinks: BacklinksViewModel

    /// Plain-text mentions of this note (#3330).
    @State private var unlinkedMentions: UnlinkedMentionsViewModel

    /// What is set to remind the reader about this note (N804).
    @State private var reminders: NoteRemindersViewModel

    /// The tasks linked to this note (N807).
    @State private var linkedTasks: LinkedTasksViewModel

    /// Ticking task lines and converting checklist items (TP054).
    @State private var taskActions: NoteTaskActions
    /// Opens a task in the Tasks tab. Absent outside the vault shell.
    @Environment(TasksRouter.self) private var router: TasksRouter?
    /// Opens a day in the Journal tab. Absent outside the vault shell.
    @Environment(\.openJournalDay) private var openJournalDay
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.verticalSizeClass) private var verticalSizeClass

    /// `open`, with a day's `j<date>` route (a wiki link to a day) sent to
    /// the Journal tab instead of pushed as a note (JP052).
    private var openRoute: ((NoteRoute) -> Void)? {
        guard let open else { return nil }
        let openJournalDay = openJournalDay
        return { route in
            if let openJournalDay, let date = JournalLink.date(fromJournalId: route.id) {
                openJournalDay(date)
            } else {
                open(route)
            }
        }
    }
    @Environment(\.requestVaultSync) private var requestVaultSync

    private var taskBridge: NoteTaskBridge {
        .note(tasks: taskActions, editor: editorModel, router: router) {
            requestVaultSync?()
            await model.reload()
            await linkedTasks.load()
        }
    }

    /// The page menu's sheets and alert (N808).
    @State private var renaming = false
    @State private var renameDraft = ""
    @State private var moving = false
    @State private var confirmingDelete = false
    /// The cover picker, raised by the page menu's "Change cover".
    @State private var choosingCover = false
    /// The reposition sheet, raised by the page menu's "Reposition cover".
    @State private var repositioningCover = false
    /// The navigation bar's height, which a cover reaches under.
    @State private var topInset: CGFloat = 0
    /// Find in note (N801), shown on demand rather than always.
    @State private var finding = false
    /// The heading the inspector's outline asked for, by block index.
    @State private var outlineJump: Int?

    /// Applies one direction of an undo step.
    ///
    /// The step is already off its stack by the time this runs, so a failure
    /// is reported and the stacks are left as they are rather than trying to
    /// put it back — a half-restored history is harder to reason about than
    /// one that simply did not move.
    private func applyHistory(_ edit: BlockEdit?) async {
        guard let edit else { return }
        await editorModel.apply(edit)
        await model.reload()
    }

    private func focusBody(atEnd: Bool, carrying held: TitleBurst.Take? = nil) async {
        await editorModel.focusBody(in: model.blocks, atEnd: atEnd, carrying: held)
        await model.reload()
    }

    var body: some View {
        ScrollView {
            // The cover sits above everything, as desktop puts it, and spans
            // the pane; the page under it keeps the reading measure. Spacing
            // 0: the band brings its own gap.
            VStack(alignment: .leading, spacing: 0) {
            if case .ready = model.phase {
                NoteCoverSection(
                    noteId: model.route.id,
                    coverJson: model.metadata?.coverJson,
                    reader: model.reader,
                    filler: model.filler,
                    reachability: model.reachability,
                    metadataModel: metadataModel,
                    composer: composer,
                    reload: { await model.reload() },
                    bleed: Tokens.Space.screenInline,
                    topBleed: Tokens.Space.screenBlock + topInset,
                    header: topInset,
                    picking: $choosingCover,
                    repositioning: $repositioningCover
                )
            }
            VStack(alignment: .leading, spacing: Tokens.Space.section) {
                switch model.phase {
                case .loading:
                    // Words, never a bare spinner, and never a duration.
                    ProgressView { Text("Reading this note") }
                        .progressViewStyle(.circular)
                        .font(Tokens.Typography.supporting.font)
                        .tint(Tokens.Text.secondary.color)
                        .frame(maxWidth: .infinity, alignment: .leading)
                case .missing:
                    NoteMissingNotice()
                case let .unreadable(error):
                    ErrorNotice(error: error, code: nil)
                    Button("Try again") { Task { await model.reload() } }
                        .memrySecondaryAction()
                case let .ready(detail):
                    NotePageTitle(
                        model: model, detail: detail, metadataModel: metadataModel,
                        // Immediate: a drawn first block takes the caret in
                        // the Return's own turn, before the title lets go.
                        // A binary note has no body to type into.
                        returnToBody: editorModel.canEdit && model.file == nil
                            ? { held in Task.immediate { await focusBody(atEnd: false, carrying: held) } } : nil
                    )
                    NotePageContent(
                        model: model,
                        detail: detail,
                        editorModel: editorModel,
                        metadataModel: metadataModel,
                        composer: composer,
                        backlinks: backlinks,
                        unlinkedMentions: unlinkedMentions,
                        linkedTasks: linkedTasks,
                        reminders: reminders,
                        taskBridge: taskBridge,
                        open: openRoute,
                        openTag: openTag,
                        emptyBody: { preview in
                            // An empty body on an editable page is the
                            // editor's space, not a notice.
                            if case .empty = preview, editorModel.canEdit {
                                EmptyView()
                            } else {
                            NoteBodyView(
                                preview: preview,
                                fetch: model.fetch,
                                download: model.canFetchBody ? { Task { await model.fetchBody() } } : nil
                            )
                            }
                        },
                        tapBelowBody: model.tapStartsParagraph(canEdit: editorModel.canEdit)
                            ? { Task { await focusBody(atEnd: true) } } : nil
                    )
                }
            }
            // Top: the body's lazy stack outgrows its measured height as rows
            // realise, and the title stays under the cover (#6674).
            .frame(maxWidth: .infinity, alignment: .topLeading)
            .readingColumn()
            }
            .padding(.horizontal, Tokens.Space.screenInline)
            .padding(.vertical, Tokens.Space.screenBlock)
        }
        .environment(\.appLifecycle, editorModel.notifications)
        .pullToQuickOpen()
        .restoresScroll(scrollKey, ready: model.phase != .loading, skip: model.route.heading != nil)
        .accessibilityIdentifier("note.read")
        .modifier(NotePageDrop(session: editorModel.session))
        .modifier(NoteHeadingScroll(heading: model.route.heading, blocks: model.blocks, jump: $outlineJump))
        .onGeometryChange(for: CGFloat.self) { $0.safeAreaInsets.top } action: { topInset = $0 }
        // A cover runs under the navigation bar; the edge blur would smear it.
        .scrollEdgeEffectHidden(model.hasCover, for: .top)
        .modifier(NoteFindScroll(target: .note(model.route.id), blocks: model.blocks, blocksRead: model.blocksRead, finding: $finding))
        // The keyboard accessory is floating glass: paint the page colour under
        // it and drop the bottom edge blur, or the strip behind the toolbar reads
        // as a black band with a shadow over it.
        .scrollEdgeEffectHidden(true, for: .bottom)
        .background(Tokens.Canvas.background.color.ignoresSafeArea())
        .modifier(NotePageEnvironment(model: model, taskBridge: taskBridge))
        .calmAnimation(.normal, value: model.phase)
        // This screen carries its own bottom toolbar (link and date menus,
        // undo/redo). Left showing, the platform tab bar renders underneath
        // it as a second glass surface, and the two composite into a
        // ghosted overlap of icons behind the tab bar's own. A pushed note
        // hides the tab bar, as a detail screen does everywhere else on
        // this OS, so exactly one bottom bar is on screen at a time. At
        // regular width the tab bar sits at the top and holds the button that
        // brings a hidden page sidebar back, so it stays.
        .toolbar(
            LayoutWidth(horizontal: horizontalSizeClass, vertical: verticalSizeClass) == .compact
                ? .hidden : .automatic,
            for: .tabBar
        )
        .modifier(
            NoteReadToolbar(
                model: model,
                editorModel: editorModel,
                metadataModel: metadataModel,
                actions: actions,
                composer: composer,
                history: history,
                renaming: $renaming,
                renameDraft: $renameDraft,
                moving: $moving,
                confirmingDelete: $confirmingDelete,
                choosingCover: $choosingCover,
                repositioningCover: $repositioningCover,
                addReminder: reminders.canWrite ? { reminders.adding = true } : nil,
                applyHistory: applyHistory,
                export: NoteExport(title: model.displayTitle, text: model.exportText),
                backlinks: backlinks,
                finding: $finding,
                open: openRoute
            )
        )
        .modifier(
            NoteReadDialogs(
                model: model,
                actions: actions,
                taskActions: taskActions,
                renaming: $renaming,
                renameDraft: $renameDraft,
                moving: $moving,
                confirmingDelete: $confirmingDelete
            )
        )
        .modifier(NotePageSync(actions: actions, metadata: metadataModel, reminders: reminders))
        .modifier(NotePageLoad(model: model, source: editorModel.source, editor: editorModel))
        .modifier(NoteInspector(rail: NoteInspectorRail(
            model: model, metadataModel: metadataModel, backlinks: backlinks, open: openRoute
        ) { outlineJump = $0 }))
        .handoff(.note(model.route.id))
        .recordsNoteOpen(model)
    }
}
