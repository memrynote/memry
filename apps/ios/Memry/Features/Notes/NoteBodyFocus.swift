import MemryCore

extension NoteEditorViewModel {
    /// Puts the caret in the body: its first block (Return in the title) or
    /// its end (a tap under it). A body with nowhere to type gets a new empty
    /// paragraph, as desktop does. `carrying` takes the keys the title held
    /// since its Return, which the block types as it takes the caret.
    /// `scanning` starts the system's Scan Text there once it has the caret
    /// (`EditorSession.scanOnFocus`).
    func focusBody(
        in blocks: [Block], atEnd: Bool, carrying held: TitleBurst.Take? = nil, scanning: Bool = false
    ) async {
        let target = atEnd ? blocks.last : blocks.first
        let typable = target.map { block in
            atEnd
                ? block.kind == "paragraph" && block.inline.allSatisfy(\.text.isEmpty)
                : ["paragraph", "heading", "bulletListItem", "numberedListItem", "checkListItem", "quote"]
                    .contains(block.kind)
        } ?? false
        let id = typable ? target?.id : await insertParagraph(after: blocks.last?.id)
        guard let id else { return }
        session.titleBurst = held.map { TitleBurst(target: id, take: $0) }
        if scanning {
            session.scanOnFocus = id
            session.scanLine = typable ? nil : id
        }
        session.focus(id)
    }

    /// The note was opened to scan text into (`EditorFocusMemory.scanTextOnOpen`):
    /// the caret goes to the body's end, which `reload` draws, and the camera
    /// starts there. The request is spent once tried, so a later open of the
    /// note, after this one went before drawing, scans nothing (#6120).
    func scanIfOpenedToScan(
        in blocks: [Block], memory: EditorFocusMemory = .shared, reload: () async -> Void
    ) async {
        guard memory.scanNoteId == noteId else { return }
        await focusBody(in: blocks, atEnd: true, scanning: true)
        await reload()
        memory.scanTried(noteId)
    }
}
