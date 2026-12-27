import MemryCore
import PhotosUI
import SwiftUI

// JP033 (spec 005-journal). The parts of a note page under its title, shared
// by the note screen and the journal day page, so the day page composes the
// note page rather than forking it: the tags and properties rows (with the
// ghost row), the body as editable blocks, review comments and the
// connections card. What differs between the two pages is passed in: what an
// empty body says, and the reminders (a note's; none on a day, whose
// reminders live on the bell).
//
// Moved verbatim from `NoteReadView`; the note screen draws exactly what it
// drew before.

struct NotePageContent<EmptyBody: View>: View {
    let model: NoteReadViewModel
    let detail: NoteDetail
    let editorModel: NoteEditorViewModel
    let metadataModel: NoteMetadataViewModel
    let composer: NoteAttachmentComposer
    let backlinks: BacklinksViewModel
    /// Plain-text mentions of this note, with a Link action. `nil` on a page
    /// that cannot edit other notes (the journal day, whose editor is bound to
    /// its own date).
    var unlinkedMentions: UnlinkedMentionsViewModel?
    let linkedTasks: LinkedTasksViewModel
    /// `nil` on a journal day, whose reminders live on the bell.
    var reminders: NoteRemindersViewModel?
    let taskBridge: NoteTaskBridge
    /// Pushes another note. `nil` leaves links drawn but inert.
    let open: ((NoteRoute) -> Void)?
    let openTag: ((String) -> Void)?
    /// What the page says when it has no blocks to draw.
    @ViewBuilder let emptyBody: (NoteBodyPreview) -> EmptyBody
    /// The empty body stays, above the first blocks, until they are in the
    /// window: a journal day's first line holds the caret until its block
    /// takes it (#4705).
    var keepsEmptyBody = false
    /// A tap in the space under the body puts the caret at its end. `nil`
    /// leaves no such space (a read-only page, the journal day).
    var tapBelowBody: (() -> Void)?
    /// The journal day's `YYYY-MM-DD` when shown inside `JournalDayPage`; `nil` on notes.
    var currentJournalDate: String?

    /// The keyboard toolbar's paperclip source being shown (N214's upload path).
    @State private var attaching: EditorAttachmentSource?
    /// The title of a wiki link that resolved to nothing, for the Create
    /// note? alert.
    @State private var brokenLink: String?
    /// The attachments' Extract text and Copy text (Lens, #5979).
    @State private var textExtraction = AttachmentTextExtraction()
    /// The body's tags as last seen. `nil` until the note is first drawn:
    /// opening a note seeds it and writes nothing (desktop's #1454).
    @State private var inlineTags: (noteId: String, tags: [String])?
    @Environment(\.requestVaultSync) private var requestVaultSync
    @Environment(\.whiteboards) private var whiteboards
    @Environment(\.journalStore) private var journalStore
    /// The note inspector shows the properties, review and backlinks, so the
    /// page leaves them out (#4347).
    @Environment(\.noteInspectorShown) private var inspectorShown
    /// The split view's pane this page is in (#4377), `nil` elsewhere.
    @Environment(\.notesPane) private var pane

    /// Opens a wiki link's note, for the read view and the editor alike.
    /// Resolved on the tap, then pushed onto the stack the browse list pushes
    /// onto. A link naming no note offers to create it, as desktop does.
    private var openTarget: ((String) -> Void)? {
        open.map { open in
            { title in
                Task {
                    if let route = await model.wikiTarget(for: title) {
                        open(route)
                    } else {
                        brokenLink = title
                    }
                }
            }
        }
    }

    /// Opens a wiki link's note in the pane beside this one (#4377). A
    /// journal day still opens in the Journal.
    private var openTargetToSide: ((String) -> Void)? {
        guard let toSide = pane?.openToTheSide, let open else { return nil }
        return { title in
            Task {
                guard let route = await model.wikiTarget(for: title) else {
                    brokenLink = title
                    return
                }
                if JournalLink.date(fromJournalId: route.id) != nil { open(route) } else { toSide(route) }
            }
        }
    }

    /// The editing bridge, or `nil` on a read-only page.
    private var editing: NoteEditingBridge? {
        guard editorModel.canEdit else { return nil }
        // Re-read after a write so the block shows the document rather than
        // only the draft.
        let bridge = NoteEditingBridge(
            model: editorModel,
            linkNotes: model.vaultNotes,
            icons: Dictionary(
                model.vaultNotes.compactMap { note in ProjectIconValue.emoji(note.emoji).map { (note.title.lowercased(), $0) } },
                uniquingKeysWith: { first, _ in first }
            ),
            titleExists: model.titleExists,
            drawnGeneration: { model.blocksGeneration }
        ) { await model.reload() }
        let session = bridge.session
        model.landedWrites = { [weak session] in session?.landedWrites ?? 0 }
        session.tags = model.vaultTagNames
        session.tagColors = model.tagColors
        session.blocks = { model.blocks }
        session.storedBlocks = { [reader = model.reader, id = model.route.id] in try await reader.blocks(id: id) }
        session.openTag = openTag
        session.openWikiTarget = openTarget
        session.openWikiTargetToSide = openTargetToSide
        session.openPdfHighlight = { PdfHighlightJumpRouter.shared.open(highlightId: $0) }
        session.requestSync = requestVaultSync
        session.whiteboards = whiteboards
        let noteTitle = detail.summary.title
        session.noteTitle = { noteTitle }
        let noteId = detail.summary.id
        session.relinkTask = taskBridge.relink.map { relink in
            { taskId, target in await relink(taskId, noteId, target) }
        }
        session.convertTypedChecklist = taskBridge.convertTyped
        session.convertChecklist = taskBridge.convert
        session.applyTaskCommand = taskBridge.applyTaskCommand
        session.replayTaskCommand = taskBridge.replayTaskCommand
        if let journalStore {
            session.appendToJournalDay = { snapshot, targetDate in
                try await journalStore.appendBlockSnapshot(snapshot, toDate: targetDate)
            }
            if currentJournalDate != nil {
                session.onMovedToJournalDay = { targetDate in
                    journalStore.toast = JournalCopy.movedToDay(targetDate)
                }
            } else {
                session.onMovedToJournalDay = nil
            }
        } else {
            session.appendToJournalDay = nil
            session.onMovedToJournalDay = nil
        }
        // Assigned only when it appears or goes, so drawing does not keep
        // invalidating the toolbar that observes it.
        if (session.attach == nil) == composer.canUpload {
            session.attach = composer.canUpload ? { attaching = $0 } : nil
        }
        session.attachDropped = composer.canUpload
            ? { [composer, weak session] providers, after in
                guard let session else { return }
                Task { await composer.attachDropped(providers, in: session, after: after) }
            } : nil
        return bridge
    }

    var body: some View {
        // Under the title and above the body, which is where desktop puts
        // them and where a reader looks for what a note *is* before reading
        // what it says. Absent until the read answers, and absent again when
        // there is nothing.
        if let metadata = model.metadata, !inspectorShown {
            NotePropertiesBlock(model: model, metadata: metadata, metadataModel: metadataModel)
        }
        let preview = NoteBodyPreview.of(detail.body)
        if let file = model.file {
            NoteFileView(noteId: detail.summary.id, file: file, fetch: model.fileFetch) { Task { await model.fetchFile() } }
                .environment(\.attachmentDownloads, model)
        } else if (model.blocks.isEmpty && model.showsPreview(preview)) || keepsEmptyBody {
            // No blocks to draw. Which of the three reasons it is — never
            // pulled, genuinely empty, or a walk that failed — is the
            // caller's to say.
            emptyBody(preview)
        }
        if !model.blocks.isEmpty {
            // With no stack to push onto (`open` is nil) the links are still
            // drawn and readable; they lead nowhere.
            NoteBlocksView(
                blocks: model.blocks,
                openTarget: openTarget,
                openTag: openTag,
                tableContent: { model.tables[$0] },
                attachment: { model.attachments[$0] ?? .unknown },
                removeAttachment: { id in
                    if await composer.detach(attachmentId: id) {
                        await model.refreshAttachments()
                    }
                },
                editing: editing,
                tableEditing: editorModel.canEdit
                    ? NoteTableEditing(editor: editorModel) { await model.reload() }
                    : nil,
                lazy: true
            )
            .environment(\.openNote, open)
            .environment(\.portalHostNote, detail.summary.id)
            .environment(\.pdfOwnerNoteId, detail.summary.id)
            .environment(\.attachmentDownloads, model)
            .modifier(EditorAttachmentSources(source: $attaching, composer: composer, session: editorModel.session))
            .modifier(EditorScanSources(
                source: $attaching,
                composer: composer,
                editorModel: editorModel,
                filler: model.filler,
                notes: model.vaultNotes,
                title: detail.summary.title,
                open: open
            ))
            .environment(\.attachmentTextExtraction, textExtraction)
            .onChange(of: editorModel.canEdit, initial: true) { _, canEdit in
                textExtraction.session = canEdit ? editorModel.session : nil
            }
            .modifier(MoveBlockPresenter(
                session: editorModel.session,
                notes: model.vaultNotes,
                currentNoteId: detail.summary.id,
                currentJournalDate: currentJournalDate,
                today: journalStore?.clock.today ?? JournalDates.key(Date())
            ))
            .sheet(item: Binding(
                get: { editorModel.session.dateEdit },
                set: { if $0 == nil { editorModel.session.cancelDateEdit() } }
            )) { request in
                DateMentionEditSheet(value: request.value) { editorModel.session.applyDateEdit($0) }
            }
            .sheet(item: Binding(
                get: { editorModel.session.linkRequest },
                set: { if $0 == nil { editorModel.session.cancelLink() } }
            )) { request in
                LinkBlockSheet(kind: request.kind) { editorModel.session.insertLink($0) }
            }
            .sheet(item: Binding(
                get: { editorModel.session.sourceEdit },
                set: { if $0 == nil { editorModel.session.cancelSourceEdit() } }
            )) { request in
                BlockSourceSheet(request: request) { editorModel.session.saveSource($0) }
            }
            .sheet(item: Binding(
                get: { editorModel.session.viewEdit },
                set: { if $0 == nil { editorModel.session.cancelViewEdit() } }
            )) { request in
                ViewQuerySheet(request: request) { editorModel.session.saveView($0) }
            }
            .modifier(WhiteboardPresentation(session: editorModel.session, boards: whiteboards))
        }
        if let tapBelowBody {
            Color.clear
                .frame(maxWidth: .infinity, minHeight: Tokens.Size.coverHeight)
                .contentShape(Rectangle())
                .onTapGesture(perform: tapBelowBody)
                .accessibilityHidden(true)
        }
        // Read only (N604): §12.5.1 forbids writing them.
        ReviewCommentsSection(comments: inspectorShown ? [] : model.shownComments)
            // On a view that is always present, so the first block typed
            // into an empty note is seen too.
            .onChange(of: model.blocks, initial: true) { syncInlineTags() }
        // Under the body, where desktop puts them and where a reader looks
        // after finishing the note (N800).
        NoteConnections(
            backlinks: inspectorShown ? nil : backlinks,
            linkedTasks: linkedTasks,
            reminders: reminders,
            unlinkedMentions: unlinkedMentions,
            targetTitle: detail.summary.title,
            open: open,
            openTask: taskBridge.open
        )
        // On a view that is always present, like the inline tag sync above.
        .alert(
            editorModel.notes == nil
                ? String(localized: "There is no note called \u{201c}\(brokenLink ?? "")\u{201d}")
                : String(localized: "Create note?"),
            isPresented: Binding(get: { brokenLink != nil }, set: { if !$0 { brokenLink = nil } }),
            presenting: brokenLink
        ) { title in
            if editorModel.notes == nil {
                Button("OK", role: .cancel) {}
            } else {
                Button("Cancel", role: .cancel) {}
                Button("Create") { Task { await createLinkedNote(title) } }
            }
        } message: { title in
            if editorModel.notes == nil {
                Text("The link points at a note this vault does not hold. You can create it on another device.")
            } else {
                Text("No note titled \u{201c}\(title)\u{201d}. Create it?")
            }
        }
    }

    /// Desktop's wiki-link Create (#1716, #7286): a note's link creates next
    /// to it (#6759), a journal day's in the new-notes folder, as on desktop.
    /// The page re-reads so the link draws as resolved, then opens the note.
    private func createLinkedNote(_ title: String) async {
        let folder = currentJournalDate == nil ? model.folderPath : nil
        guard let id = await editorModel.createNote(titled: title, in: folder) else { return }
        requestVaultSync?()
        await model.reload()
        open?(NoteRoute(id: id))
    }

    /// A `#tag` typed into the body becomes one of the note's tags, and one
    /// deleted from it stops being one, as on desktop.
    private func syncInlineTags() {
        let current = InlineTagSync.tags(in: model.blocks)
        let noteId = detail.summary.id
        guard let seen = inlineTags, seen.noteId == noteId, let tags = model.metadata?.tags,
              editorModel.canEdit, metadataModel.canEdit
        else {
            if model.metadata != nil { inlineTags = (noteId, current) }
            return
        }
        inlineTags = (noteId, current)
        guard let next = InlineTagSync.next(noteTags: tags, previous: seen.tags, current: current) else { return }
        Task {
            await metadataModel.setTags(next)
            await model.reload()
        }
    }
}

/// A note's other names, tags and properties: under the title on the page,
/// or in the note inspector while it is shown (#4347).
struct NotePropertiesBlock: View {
    let model: NoteReadViewModel
    let metadata: NoteMetadata
    let metadataModel: NoteMetadataViewModel
    /// The quiet row's `+ Name` asked the names line for a field.
    @State private var addingName = false
    @Environment(\.vaultProjects) private var vaultProjects

    var body: some View {
        NoteNamesLine(
            names: metadata.aliases,
            write: metadataModel.canEdit
                ? { names in
                    Task {
                        await metadataModel.setAliases(names)
                        await model.reload()
                    }
                } : nil,
            adding: $addingName
        )
        if metadataModel.canEdit {
            NoteMetadataEditors(
                metadata: metadata,
                model: metadataModel,
                reload: { await model.reload() },
                noteTitle: { id in model.vaultNotes.first { $0.id == id }?.title },
                noteIcon: { id in ProjectIconValue.emoji(model.vaultNotes.first { $0.id == id }?.emoji) },
                tagColors: model.tagColors,
                tagSuggestions: model.vaultTagNames,
                relationCandidates: model.vaultNotes,
                projects: vaultProjects,
                addName: metadata.aliases.isEmpty ? { addingName = true } : nil
            )
        } else {
            NoteMetaView(metadata: metadata)
        }
    }
}

/// The environment a note page's blocks read: which titles exist, the task
/// cards, the task bridge and the review marks.
struct NotePageEnvironment: ViewModifier {
    let model: NoteReadViewModel
    let taskBridge: NoteTaskBridge

    func body(content: Content) -> some View {
        content
            .environment(\.noteTitleExists, model.titleExists)
            .environment(
                \.noteLinkSource,
                NoteLinkSource(reader: model.reader, filler: model.filler, reachability: model.reachability)
            )
            .environment(\.taskCards, model.taskCards)
            .environment(\.noteTasks, taskBridge)
            .environment(
                \.reviewMarks,
                ReviewMarkStyle.unambiguous(model.shownComments, in: model.exportText)
            )
    }
}
