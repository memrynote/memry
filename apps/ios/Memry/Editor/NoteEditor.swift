//
//  NoteEditor.swift
//  N302 — one editable paragraph, end to end through `Notes.editBlock`.
//
//  The skeleton of the surface N300 chose. It is deliberately small: one
//  block type, one operation, the whole path from a keystroke to a CRDT
//  update. Phase F grows it; this proves the path exists.
//

import Foundation
import MemryCore
import Observation

/// The editing state of one note's body.
@MainActor
@Observable
final class NoteEditorViewModel {
    /// What the editor is currently doing, so the screen can say so rather
    /// than guess.
    enum Status: Equatable {
        case idle
        case saving
        /// The edit did not land. **The block still shows what the user
        /// typed**, because discarding it would lose their work to report a
        /// failure about losing their work.
        case failed(UserFacingError)
    }

    let noteId: String
    /// Names this page's writes in `bodyChanged`, so it skips its own.
    let source: UUID
    private let editor: (any BlockEditing)?
    /// Creates the note a `[[` menu's Create row names, and Lens's new
    /// note. `nil` creates none.
    let notes: (any NotesWriting)?
    /// Edits any note by id, for a Lens save to another note. Not `editor`,
    /// which a journal day binds to its own date. `nil` leaves no such save.
    let vaultEditor: (any BlockEditing)?

    private(set) var status: Status = .idle
    /// Set while `redo` runs a step's edits: one that lands keeps the
    /// status of one before it that failed.
    @ObservationIgnored private var holdsFailure = false

    /// The keyboard toolbar's state and actions for this body.
    let session: EditorSession

    /// The blocks as the editor holds them, keyed by block id.
    ///
    /// Held separately from the read model's blocks because a block being
    /// typed into is ahead of the document until it commits.
    private(set) var drafts: [String: String] = [:]

    /// Where this page hears the app resign active and enter the
    /// background: its session, and its title and first line through
    /// `appLifecycle`. A seam for tests: the app-wide center reaches every
    /// page of every suite running in parallel (#5780).
    let notifications: NotificationCenter

    init(
        noteId: String, editor: (any BlockEditing)?, notes: (any NotesWriting)? = nil,
        vaultEditor: (any BlockEditing)? = nil, notifications: NotificationCenter = .default
    ) {
        self.noteId = noteId
        self.notifications = notifications
        session = EditorSession(notifications: notifications)
        let source = UUID()
        self.source = source
        self.editor = editor.map { AnnouncedEdits(editor: $0, source: source) }
        self.notes = notes
        self.vaultEditor = vaultEditor
    }

    /// Whether this note can be edited at all.
    ///
    /// **Absent rather than disabled**: with no editor there is nothing to
    /// write through, and a keyboard that opens onto a read-only note is a
    /// worse answer than no keyboard.
    var canEdit: Bool { editor != nil }

    /// The text to show for a block: the draft if the user has touched it,
    /// otherwise what the document says.
    func text(for blockId: String, fallback: String) -> String {
        drafts[blockId] ?? fallback
    }

    /// Records what the user typed without writing it.
    func draft(_ text: String, for blockId: String) {
        drafts[blockId] = text
    }

    /// Commits one block's text.
    ///
    /// Returns without writing when the text has not changed, because an
    /// unchanged commit is still a CRDT update and an outbox row (FR-030) —
    /// tapping into a block and back out must not enqueue a push.
    ///
    /// The write is a `ReplaceText` carrying `base`, the text the user's
    /// change started from. It edits in place, keeping the block's marks and
    /// inline nodes, and the core applies only the change, `base` to `text`,
    /// on the live block, so an edit that landed since survives: a second
    /// pane on the note (#4377) can write after this page last read it. For
    /// the same reason "unchanged" means the user changed nothing, whatever
    /// the peer did. Answers whether the text is written, and the text the
    /// write left the block at as far as it knows: `text`, or the last of
    /// its steps that landed (`send`), or `base`.
    @discardableResult
    func commit(_ text: String, for blockId: String, base: String) async -> (landed: Bool, held: String) {
        guard let editor else { return (false, base) }
        drafts[blockId] = text
        guard text != base else {
            status = .idle
            return (true, text)
        }

        status = .saving
        var held = base
        do {
            let landed = try await send(.replaceText(blockId: blockId, text: text, base: base)) { held = $0 }
            if landed {
                status = .idle
                return (true, text)
            } else {
                // The note is gone. Not an error the user caused, and not
                // something a retry fixes. The existing copy for exactly this
                // situation rather than a second sentence saying the same
                // thing in different words.
                status = .failed(ErrorMapping.unknownNote)
            }
        } catch {
            Log.storage.error("a block edit did not land")
            status = .failed(ErrorMapping.userFacing(error))
        }
        return (false, held)
    }

    /// Inserts a paragraph after `blockId` and returns its new id.
    ///
    /// The id is minted here rather than read back, which is what lets the
    /// caret move into the new block without a second read.
    func insertParagraph(after blockId: String?) async -> String? {
        guard let editor else { return nil }
        let newId = UUID().uuidString.lowercased()
        status = .saving
        do {
            _ = try await editor.edit(
                noteId: noteId,
                .insertParagraph(afterBlockId: blockId, text: "", newBlockId: newId)
            )
            status = .idle
            drafts[newId] = ""
            return newId
        } catch {
            status = .failed(ErrorMapping.userFacing(error))
            return nil
        }
    }

    func dismissFailure() {
        status = .idle
    }

    // MARK: - Block boundaries (N501)

    /// Return inside a block's text (desktop's `splitBlockTr`): the text
    /// from the caret on, marks and inline nodes kept, moves to a new block
    /// below in one write (`BlockEdit.splitBlock`). `typed` is the block as
    /// the pane shows it and `caret` a UTF-16 location in it; the split goes
    /// where the block holds that place when it is written, so another
    /// pane's typing before it does not move it. `kind` is the new block's
    /// type, or `nil` for the block's own type and props.
    ///
    /// - Returns: the new block's id and the step that undoes it, a merge
    ///   back; `nil` when it did not land or the place is gone.
    func split(_ blockId: String, typed: String, at caret: Int, kind: String?) async -> (id: String, step: EditorUndoStep)? {
        let newId = UUID().uuidString.lowercased()
        let located = await run(in: blockId) { runs in
            let live = runs.map(BlockText.shown) ?? typed
            guard let at = BlockText.follow(caret, length: 0, from: typed, to: live) else { return nil }
            let characters = (live as NSString).substring(to: min(at, (live as NSString).length)).unicodeScalars.count
            return .splitBlock(blockId: blockId, at: UInt32(characters), kind: kind, newBlockId: newId)
        }
        guard case let .landed(forward)? = located else { return nil }
        drafts[blockId] = nil
        return (newId, EditorUndoStep(
            name: String(localized: "Split", comment: "Undo step name: splitting a block"),
            backward: .mergeBlocks(blockId: newId, intoBlockId: blockId), forward: forward
        ))
    }

    /// Plain text pasted at `caret` in `blockId`, which the core reads as
    /// markdown (`BlockEdit.pasteMarkdown`): its `count` blocks go in at the
    /// caret, the text after it moves below them, and an empty block is
    /// replaced. `typed` and `caret` are as `split` takes them.
    ///
    /// - Returns: the last pasted block's id, and the step that undoes the
    ///   paste (`blockId` put back whole, then the blocks it wrote deleted),
    ///   `nil` when the surface reads no snapshot; `nil` when it did not land.
    func paste(
        _ markdown: String, into blockId: String, typed: String, at caret: Int, count: Int
    ) async -> (lastId: String, step: EditorUndoStep?)? {
        let ids = (0 ..< count).map { _ in UUID().uuidString.lowercased() }
        let tailId = UUID().uuidString.lowercased()
        guard let lastId = ids.last else { return nil }
        let before = await snapshot(blockId)
        let located = await run(in: blockId) { runs in
            let live = runs.map(BlockText.shown) ?? typed
            guard let at = BlockText.follow(caret, length: 0, from: typed, to: live) else { return nil }
            let characters = (live as NSString).substring(to: min(at, (live as NSString).length)).unicodeScalars.count
            let inside = characters > 0 && characters < live.unicodeScalars.count
            return .pasteMarkdown(
                blockId: blockId, at: UInt32(characters), markdown: markdown, newBlockIds: inside ? ids + [tailId] : ids
            )
        }
        guard case let .landed(forward)? = located, case let .pasteMarkdown(_, _, _, written) = forward else { return nil }
        drafts[blockId] = nil
        let step = before.map {
            EditorUndoStep(
                name: String(localized: "Paste", comment: "Undo step name: a paste"),
                backward: .restoreBlock(snapshot: $0), forward: forward,
                backwardAfter: written.map { .delete(blockId: $0) }
            )
        }
        return (lastId, step)
    }

    /// Merges a block into the one above it, which is Backspace at offset 0:
    /// its content, marks and inline nodes kept, joins the end of
    /// `previousId`'s in one write (`BlockEdit.mergeBlocks`), so no failure
    /// leaves the text twice or not at all.
    ///
    /// - Returns: the step that undoes it, or `nil` when it did not land or a
    ///   block could not be read first.
    func merge(_ blockId: String, into previousId: String) async -> EditorUndoStep? {
        guard let editor else { return nil }
        let removed = await snapshot(blockId)
        let target = await snapshot(previousId)
        status = .saving
        do {
            _ = try await editor.edit(noteId: noteId, .mergeBlocks(blockId: blockId, intoBlockId: previousId))
            drafts[previousId] = nil
            drafts[blockId] = nil
            status = .idle
        } catch {
            Log.storage.error("a block merge did not land")
            status = .failed(ErrorMapping.userFacing(error))
            return nil
        }
        guard let removed, let target else { return nil }
        // The removed block comes back after its sibling first, then the
        // block it joined gets its own content back.
        return EditorUndoStep(
            name: String(localized: "Merge", comment: "Undo step name: merging two blocks"),
            backward: .restoreBlock(snapshot: removed),
            forward: .mergeBlocks(blockId: blockId, intoBlockId: previousId),
            backwardAfter: [.restoreBlock(snapshot: target)]
        )
    }

    /// The block and everything under it, for an undo step that has to put
    /// it back (`BlockEdit.restoreBlock`). `nil` when the editor has no
    /// snapshot read or the read failed: the caller then records no step
    /// rather than one that cannot undo.
    func snapshot(_ blockId: String) async -> String? {
        guard let editor else { return nil }
        do {
            return try await editor.snapshot(noteId: noteId, blockId: blockId)
        } catch {
            Log.storage.error("a block snapshot could not be read")
            return nil
        }
    }

    /// Promotes the body's text date and link mention tokens before a walk
    /// (`BlockEditing.promoteMentionTokens`). A failure leaves the text and is
    /// logged: the walk still shows the body.
    ///
    /// - Returns: whether the body changed.
    func promoteMentionTokens() async -> Bool {
        guard let editor else { return false }
        do {
            return try await editor.promoteMentionTokens(noteId: noteId)
        } catch {
            let mapped = ErrorMapping.userFacing(error)
            Log.storage.error("a body's mention tokens could not be promoted", .code(mapped.code))
            return false
        }
    }

    /// Whether a block can be moved to another note from here.
    var canMoveBlocks: Bool { editor?.movesBlocksBetweenNotes ?? false }

    /// Desktop's block menu "Move to" (`moveBlockToNote`): the block, with
    /// its children, marks and inline nodes, is appended to the end of
    /// `targetId`'s body, then removed here. **Removed only after the append
    /// landed**, so a failure leaves it where it was.
    ///
    /// - Returns: `nil` when it moved, otherwise what to tell the user.
    func moveBlock(_ blockId: String, toNote targetId: String) async -> UserFacingError? {
        guard let editor else { return ErrorMapping.unknownNote }
        status = .saving
        do {
            // A surface that reads blocks answers `nil` only for a note it
            // does not hold.
            guard let snapshot = try await editor.snapshot(noteId: noteId, blockId: blockId),
                  try await editor.appendSnapshot(snapshot, toNote: targetId)
            else {
                status = .failed(ErrorMapping.unknownNote)
                return ErrorMapping.unknownNote
            }
            _ = try await editor.edit(noteId: noteId, .delete(blockId: blockId))
            drafts[blockId] = nil
            status = .idle
            return nil
        } catch {
            Log.storage.error("a block did not move to another note")
            let mapped = ErrorMapping.userFacing(error)
            status = .failed(mapped)
            return mapped
        }
    }

    /// Moves a block (with its props and nested children) from this note or
    /// journal day to the end of `targetDate`'s journal entry. The append
    /// lands first so a failed write never drops the source block.
    func moveBlock(
        _ blockId: String,
        toJournalDay targetDate: String,
        append: @MainActor (String, String) async throws -> String
    ) async -> (targetId: String?, failure: UserFacingError?) {
        guard let editor else { return (nil, ErrorMapping.unknownNote) }
        status = .saving
        do {
            guard let snapshot = try await editor.snapshot(noteId: noteId, blockId: blockId) else {
                status = .failed(ErrorMapping.unknownNote)
                return (nil, ErrorMapping.unknownNote)
            }
            let targetId = try await append(snapshot, targetDate)
            _ = try await editor.edit(noteId: noteId, .delete(blockId: blockId))
            drafts[blockId] = nil
            status = .idle
            return (targetId, nil)
        } catch {
            Log.storage.error("a block did not move to another journal day")
            let mapped = ErrorMapping.userFacing(error)
            status = .failed(mapped)
            return (nil, mapped)
        }
    }

    /// Deletes a block outright.
    func delete(_ blockId: String) async {
        await run(.delete(blockId: blockId)) { [weak self] in self?.drafts[blockId] = nil }
    }

    // MARK: - The rest of the operations (N500, N503 - N507)

    /// Changes a block's type (N503). `level` rides along for a heading,
    /// because "Heading 2" is one choice to a user and two operations here.
    func turnInto(_ blockId: String, kind: String, level: Int? = nil) async {
        guard let editor else { return }
        status = .saving
        do {
            _ = try await editor.edit(noteId: noteId, .turnInto(blockId: blockId, kind: kind))
            if let level {
                _ = try await editor.edit(
                    noteId: noteId,
                    .setProp(blockId: blockId, name: "level", value: String(level))
                )
            }
            status = .idle
        } catch {
            status = .failed(ErrorMapping.userFacing(error))
        }
    }

    /// Sets one prop: a callout's `type`, a code block's `language`, a
    /// toggle's `open`, a check item's `checked`, a colour, an alignment.
    ///
    /// The value travels as text and the **core** converts it to the prop's
    /// declared type, which is why a boolean written here still reads as a
    /// boolean (N408).
    func setProp(_ blockId: String, _ name: String, _ value: String) async {
        await run(.setProp(blockId: blockId, name: name, value: value))
    }

    func insert(_ kind: String, after blockId: String?, text: String = "") async -> String? {
        guard let editor else { return nil }
        let newId = UUID().uuidString.lowercased()
        status = .saving
        do {
            _ = try await editor.edit(
                noteId: noteId,
                .insertBlock(
                    kind: kind, afterBlockId: blockId, text: text, newBlockId: newId
                )
            )
            status = .idle
            return newId
        } catch {
            status = .failed(ErrorMapping.userFacing(error))
            return nil
        }
    }

    /// A column list of `columns` columns after `blockId`, each column
    /// holding one empty paragraph (desktop's `insertColumnList`). Returns
    /// the list's own id.
    ///
    /// Only the list's id is minted here: the core shapes the columns and
    /// their paragraphs and mints their ids, so the caller reads them back.
    func insertColumnList(after blockId: String?, columns: Int) async -> String? {
        guard let editor else { return nil }
        let newId = UUID().uuidString.lowercased()
        status = .saving
        do {
            _ = try await editor.edit(
                noteId: noteId,
                .insertColumnList(afterBlockId: blockId, columns: UInt32(max(0, columns)), newBlockId: newId)
            )
            status = .idle
            return newId
        } catch {
            status = .failed(ErrorMapping.userFacing(error))
            return nil
        }
    }

    func duplicate(_ blockId: String) async -> String? {
        guard let editor else { return nil }
        let newId = UUID().uuidString.lowercased()
        status = .saving
        do {
            _ = try await editor.edit(
                noteId: noteId, .duplicate(blockId: blockId, newBlockId: newId)
            )
            status = .idle
            return newId
        } catch {
            status = .failed(ErrorMapping.userFacing(error))
            return nil
        }
    }

    func move(_ blockId: String, after: String?) async {
        await run(.moveBlock(blockId: blockId, afterBlockId: after))
    }

    /// Tab and Shift-Tab. A block with no previous sibling **cannot** indent,
    /// which the core refuses rather than inventing a parent for.
    func indent(_ blockId: String) async { await run(.indent(blockId: blockId)) }
    func outdent(_ blockId: String) async { await run(.outdent(blockId: blockId)) }

    // MARK: - Marks (N504)

    /// Applies a mark over a selection.
    ///
    /// This is the operation that makes formatting possible without losing
    /// the rest of the block: `SetText` replaces everything and drops every
    /// mark, so a toolbar built on it could only ever format a whole block.
    func mark(
        _ blockId: String, from start: Int, to end: Int, _ mark: String, value: String? = nil
    ) async {
        await run(
            .setMark(
                blockId: blockId, start: UInt32(max(0, start)), end: UInt32(max(0, end)),
                mark: mark, value: value
            )
        )
    }

    func unmark(_ blockId: String, from start: Int, to end: Int, _ mark: String) async {
        await run(
            .removeMark(
                blockId: blockId, start: UInt32(max(0, start)), end: UInt32(max(0, end)),
                mark: mark
            )
        )
    }

    // MARK: - Inline nodes (N601, N602, N603)

    /// Puts an inline node into a block at `anchor`, found on the block as
    /// the core holds it (`NodeAnchor.range(in:)`).
    ///
    /// **Not a mark.** y-prosemirror carries a mention, a wiki link and a date
    /// as elements beside the block's text, so `mark` cannot make one and the
    /// core has its own operation for it.
    ///
    /// A node whose place another pane's edit took goes at the end of the
    /// block's text instead, never over that edit and never lost (a date's
    /// reminder with it), and the status says so.
    ///
    /// Answers the node, which an undo step's redo puts back at `anchor`
    /// after the pane's typing (`place`), or `nil` when it did not land
    /// there: a step must not redo a node the user never had.
    @discardableResult
    func insertInline(
        _ blockId: String,
        at anchor: NodeAnchor,
        kind: String,
        text: String,
        attrs: [String: String]
    ) async -> EditorUndoStep.PlacedNode? {
        let edit = { @Sendable (range: Range<Int>) in
            BlockEdit.insertInline(
                blockId: blockId, start: UInt32(range.lowerBound), end: UInt32(range.upperBound),
                kind: kind, text: text, attrs: attrs
            )
        }
        switch await run(in: blockId, locating: { runs in anchor.range(in: runs).map(edit) }) {
        case .landed?:
            return EditorUndoStep.PlacedNode(anchor: anchor, edit: edit(anchor.paneRange))
        case .notFound?:
            let moved = await run(in: blockId) { runs in NodeAnchor.textEnd(in: runs).map { edit($0 ..< $0) } }
            if case .landed? = moved { status = .failed(NodeAnchor.moved) }
            return nil
        case .refused?, nil:
            return nil
        }
    }

    /// A wiki link to `title` (N602), in desktop's shape.
    ///
    /// Desktop's `wikiLink` is an atom (`content: "none"`) whose props are
    /// `target` and `alias` (`packages/editor-schema/src/inline/wiki-link.ts`):
    /// no text inside the node, and an empty `alias` when the link shows its
    /// target. An alias equal to the target is no alias, as `wikiLinkToText`
    /// treats it.
    @discardableResult
    func insertWikiLink(
        in blockId: String,
        at anchor: NodeAnchor,
        title: String,
        alias: String? = nil
    ) async -> EditorUndoStep.PlacedNode? {
        await insertInline(
            blockId,
            at: anchor,
            kind: "wikiLink",
            text: "",
            attrs: WikiLinkAttrs.attrs(target: title, alias: alias)
        )
    }

    /// The link node for a `[[target]]` literal a commit wrote, for
    /// `insert(_:over:typedLength:)`. `start` is in the pane's text.
    static func wikiLinkNode(_ link: WikiLinkText.Typed, in blockId: String) -> EditorUndoStep.TextNode {
        EditorUndoStep.TextNode(
            start: link.start, literal: link.literal,
            edit: .insertInline(
                blockId: blockId, start: UInt32(link.start), end: UInt32(link.start + link.literal.utf8.count),
                kind: "wikiLink", text: "", attrs: WikiLinkAttrs.attrs(target: link.target, alias: link.alias)
            )
        )
    }

    /// Puts each node's `insertInline` in over its literal, where `blockId`
    /// holds it when its node goes in. Each `start` is in text
    /// `typedLength` core bytes long that a write rebased onto the live
    /// block (#4377): a commit's, or a redo's `forward`. Another pane's
    /// typing may have moved a literal, so it is found in the block as the
    /// core holds it then, and one no longer there stays text. Answers the
    /// nodes that landed, last first, as they went in.
    @discardableResult
    func insert(
        _ nodes: [EditorUndoStep.TextNode], over blockId: String, typedLength: Int
    ) async -> [EditorUndoStep.TextNode] {
        let ordered = nodes.sorted { $0.start < $1.start }
        var landed: [EditorUndoStep.TextNode] = []
        // The literal bytes the nodes that went in took out of the block.
        var taken = 0
        // Last first, so each offset still counts only the text before it.
        for index in ordered.indices.reversed() {
            let node = ordered[index]
            guard case let .insertInline(_, _, _, kind, text, attrs) = node.edit else { continue }
            let links = ordered[...index].map { ($0.start, $0.literal) }
            let length = typedLength - taken
            let located = await run(in: blockId) { runs in
                // No runs: the surface reads no block (the journal), and
                // holds only this pane's text.
                let start = runs.map {
                    WikiLinkText.locate(links, in: $0.map(\.text).joined(), typedLength: length).last ?? nil
                } ?? node.start
                return start.map {
                    .insertInline(
                        blockId: blockId, start: UInt32($0), end: UInt32($0 + node.literal.utf8.count),
                        kind: kind, text: text, attrs: attrs
                    )
                }
            }
            guard case let .landed(edit)? = located else { continue }
            landed.append(.init(start: node.start, literal: node.literal, edit: edit))
            taken += node.literal.utf8.count
        }
        return landed
    }

    /// Does `step` again: `forward`, then its nodes over text where the
    /// block now holds their literals, then its other nodes at their
    /// anchors, then the rest. None of them when `forward` did not land: a
    /// literal found then is another writer's text. A failure stays the
    /// status through the edits after it.
    func redo(_ step: EditorUndoStep) async {
        if let date = step.date {
            await rewriteDate(date.chip, in: date.blockId, to: date.to)
            return
        }
        guard await run(step.forward) else { return }
        holdsFailure = true
        defer { holdsFailure = false }
        if case let .replaceText(blockId, _, _) = step.forward {
            await insert(step.forwardOverText, over: blockId, typedLength: step.forwardLength)
        }
        for node in step.forwardNodes { await place(node) }
        for edit in step.forwardProps { await run(edit) }
    }

    /// Puts `node` back where the block holds its anchor, read and written
    /// in one core turn. One whose place is gone is not written, neither at
    /// the pane's offsets, which may sit inside another writer's text, nor
    /// at the end, as a first pick would: the user undid it, so nothing is
    /// lost, and the status says so (#4794).
    private func place(_ node: EditorUndoStep.PlacedNode) async {
        guard case let .insertInline(blockId, _, _, kind, text, attrs) = node.edit else { return }
        let located = await run(in: blockId) { runs in
            node.anchor.range(in: runs).map {
                .insertInline(
                    blockId: blockId, start: UInt32($0.lowerBound), end: UInt32($0.upperBound),
                    kind: kind, text: text, attrs: attrs
                )
            }
        }
        if case .notFound? = located { status = .failed(NodeAnchor.gone) }
    }

    /// Takes `step` back: `backward`, then the rest, in order.
    func undo(_ step: EditorUndoStep) async {
        if let date = step.date {
            await rewriteDate(date.chip, in: date.blockId, to: date.from)
            return
        }
        for edit in [step.backward] + step.backwardAfter { await run(edit) }
    }

    /// Creates the note titled `title` and returns its id, for the `[[`
    /// menu's Create row (#4154) and an unresolved link's Create (#7286): a
    /// link to a note that exists is one a tap can follow. `folderPath` `nil`
    /// is the new-notes folder. A failure leaves the link broken and says so.
    @discardableResult
    func createNote(titled title: String, in folderPath: String? = nil) async -> String? {
        guard let notes else { return nil }
        do {
            return try await notes.create(title: title, folderPath: folderPath ?? LocalSettings.shared.newNotesFolder)
        } catch {
            let mapped = ErrorMapping.userFacing(error)
            Log.storage.error("a linked note could not be created", .code(mapped.code))
            status = .failed(mapped)
            return nil
        }
    }

    /// A date mention (N601), in desktop's shape.
    ///
    /// Desktop's `dateMention` is an atom whose props are `anchorId`,
    /// `dateISO`, `hasTime`, `dateFormat`, `remind` and `timeFormat`
    /// (`packages/editor-schema/src/inline/date-mention.ts`), minted by
    /// `insertDatePill` with a `dm_<uuid>` anchor. An edited date keeps its
    /// `anchorId`, as desktop's `updateDateMention` does.
    @discardableResult
    func insertDateMention(
        in blockId: String,
        at anchor: NodeAnchor,
        value: DateMentionValue,
        anchorId: String? = nil
    ) async -> EditorUndoStep.PlacedNode? {
        await insertInline(
            blockId,
            at: anchor,
            kind: "dateMention",
            text: "",
            attrs: value.attrs(anchorId: anchorId ?? DateMentionValue.mintAnchorId())
        )
    }

    /// Rewrites the date chip at `chip` to `value` under the same anchor, as
    /// desktop's `updateDateMention` does: its U+FFFC becomes a space, read
    /// and written in one core-queue turn, then the node goes back over that
    /// space (`insertInline`), which keeps #4706's rules. A chip the block
    /// no longer holds gets `value` at the end of its text, so the date is
    /// never lost, and the status says so. Answers whether the node went
    /// back where the chip was.
    @discardableResult
    func rewriteDate(_ chip: DateChipAnchor, in blockId: String, to value: DateMentionValue) async -> Bool {
        let swapped = await run(in: blockId) { runs in
            guard let at = chip.location(in: runs) else { return nil }
            let live = runs.map(BlockText.shown) ?? chip.place.typed
            let text = (live as NSString).replacingCharacters(in: NSRange(location: at, length: 1), with: " ")
            return .replaceText(blockId: blockId, text: text, base: live)
        }
        switch swapped {
        case let .landed(.replaceText(_, text, base?))?:
            // The chip's place: where the two first differ.
            let at = zip(base.utf16, text.utf16).prefix { $0 == $1 }.count
            let anchor = NodeAnchor(typed: text, location: at, replaces: true, paneRange: chip.place.paneRange)
            return await insertDateMention(in: blockId, at: anchor, value: value, anchorId: chip.anchorId) != nil
        case .notFound?:
            let attrs = value.attrs(anchorId: chip.anchorId)
            let appended = await run(in: blockId) { runs in
                NodeAnchor.textEnd(in: runs).map {
                    .insertInline(blockId: blockId, start: UInt32($0), end: UInt32($0), kind: "dateMention", text: "", attrs: attrs)
                }
            }
            if case .landed? = appended { status = .failed(NodeAnchor.moved) }
            return false
        default:
            return false
        }
    }

    // MARK: - Tables (N505)

    /// A cell is addressed by its table plus row and column, because a cell
    /// carries no id of its own (Q1).
    func setCell(_ tableId: String, row: Int, column: Int, text: String) async {
        await run(
            .setCellText(
                tableId: tableId, row: UInt32(row), column: UInt32(column), text: text
            )
        )
    }

    func setCellProp(_ tableId: String, row: Int, column: Int, _ name: String, _ value: String)
        async
    {
        await run(
            .setCellProp(
                tableId: tableId, row: UInt32(row), column: UInt32(column), name: name,
                value: value
            )
        )
    }

    /// Ticks or unticks one inline checkbox in a cell (N605).
    ///
    /// Addressed by position because an inline checkbox has no id: it is an
    /// inline node inside the cell's paragraph, not a block (§12.7.1).
    func setCellCheckbox(
        _ tableId: String, row: Int, column: Int, index: Int, checked: Bool
    ) async {
        await run(
            .setCellCheckbox(
                tableId: tableId, row: UInt32(row), column: UInt32(column),
                index: UInt32(index), checked: checked
            )
        )
    }

    func insertRow(_ tableId: String, at index: Int) async {
        await run(.insertRow(tableId: tableId, at: UInt32(index)))
    }
    func deleteRow(_ tableId: String, at index: Int) async {
        await run(.deleteRow(tableId: tableId, at: UInt32(index)))
    }
    func insertColumn(_ tableId: String, at index: Int) async {
        await run(.insertColumn(tableId: tableId, at: UInt32(index)))
    }
    func deleteColumn(_ tableId: String, at index: Int) async {
        await run(.deleteColumn(tableId: tableId, at: UInt32(index)))
    }

    /// Applies one operation as given.
    ///
    /// The undo path's entry point: a step already knows the exact operation
    /// that reverses it, so it does not go back through the helpers that mint
    /// ids and compute text.
    func apply(_ edit: BlockEdit) async {
        await run(edit)
    }

    /// One operation, with the status handling every caller would repeat.
    /// Answers whether it landed: the core refuses one that no longer
    /// applies, such as a range past the block's end.
    @discardableResult
    private func run(_ edit: BlockEdit, then finish: (() -> Void)? = nil) async -> Bool {
        let outcome = await write(then: finish) { try await self.send(edit) ? .landed(edit) : .refused }
        if case .landed? = outcome { return true }
        return false
    }

    /// `run`, for an edit `locate` builds from the block as the core holds
    /// it (`BlockEditing.edit(noteId:blockId:locating:)`). `nil` when it
    /// threw.
    private func run(
        in blockId: String, locating locate: @escaping @Sendable ([InlineRun]?) -> BlockEdit?
    ) async -> LocatedEdit? {
        guard let editor else { return nil }
        return await write { try await editor.edit(noteId: self.noteId, blockId: blockId, locating: locate) }
    }

    /// One write, with the status handling every caller would repeat.
    /// Answers what it did, or `nil` when it threw.
    private func write(then finish: (() -> Void)? = nil, _ attempt: () async throws -> LocatedEdit) async -> LocatedEdit? {
        guard editor != nil else { return nil }
        let failure: Status? = if holdsFailure, case .failed = status { status } else { nil }
        status = .saving
        do {
            let outcome = try await attempt()
            finish?()
            switch outcome {
            case .landed:
                status = failure ?? .idle
            case .refused:
                // Refused, as `commit` reports it: the note or block is gone.
                status = failure ?? .failed(ErrorMapping.unknownNote)
                Log.storage.error("a block edit was refused")
            case .notFound:
                // Another writer took the text the edit went at: writing at
                // the offsets this page holds would replace theirs.
                status = failure ?? .idle
                Log.storage.error("an inline node's place was gone from its block")
            }
            return outcome
        } catch {
            Log.storage.error("a block edit did not land")
            status = .failed(ErrorMapping.userFacing(error))
            return nil
        }
    }
}

extension NoteEditorViewModel {
    /// `edit`, with a `ReplaceText` written one run of text between nodes at
    /// a time (`BlockText.stepsAroundNodes`), so it keeps every node, each
    /// step's text to `landed` as it lands. Answers whether every write
    /// landed.
    fileprivate func send(_ edit: BlockEdit, landed: (String) -> Void = { _ in }) async throws -> Bool {
        guard let editor else { return false }
        guard case let .replaceText(blockId, text, base?) = edit else { return try await editor.edit(noteId: noteId, edit) }
        var from = base
        for step in BlockText.stepsAroundNodes(from: base, to: text) {
            guard try await editor.edit(noteId: noteId, .replaceText(blockId: blockId, text: step, base: from)) else { return false }
            landed(step)
            from = step
        }
        return true
    }
}

/// What a block view needs to become editable.
///
/// Built by the page (`NotePageContent`) each render, so the session always
/// has the page's current reload and note titles.
struct NoteEditingBridge {
    let session: EditorSession

    @MainActor
    init(
        model: NoteEditorViewModel,
        linkNotes: [NoteSummary] = [],
        icons: [String: String] = [:],
        titleExists: ((String) -> Bool)? = nil,
        drawnGeneration: @escaping () -> Int,
        didChange: @escaping () async -> Void
    ) {
        session = model.session
        session.model = model
        session.drawnGeneration = drawnGeneration
        session.reload = didChange
        session.linkNotes = linkNotes
        session.icons = icons
        session.titleExists = titleExists
    }
}
