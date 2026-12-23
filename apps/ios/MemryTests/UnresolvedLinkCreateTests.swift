import Foundation
import MemryCore
import Testing

@testable import Memry

// #7286: Create on an unresolved wiki link writes the note into the folder
// the page asks for (the linking note's, desktop's #6759), and the link
// resolves to it at once, over the real core.

@MainActor
@Suite("#7286 An unresolved link creates its note")
struct UnresolvedLinkCreateTests {
    @Test(.timeLimit(.minutes(1)))
    func theNoteLandsInTheSourceFolderAndTheLinkResolves() async throws {
        let vault = try TasksTestVault()
        let notes = CoreNotesWriter(vault: vault.vault, store: TaskTestKeychain(), executor: .shared)
        let reader = CoreNotesReader(vault: vault.vault, executor: .shared)
        let editor = NoteEditorViewModel(noteId: "source", editor: nil, notes: notes)
        #expect(try await reader.resolveWikiTarget("test note 1") == nil)

        let id = try #require(await editor.createNote(titled: "test note 1", in: "Projects/Q1"))

        #expect(try await reader.resolveWikiTarget("test note 1")?.id == id)
        #expect(try await reader.read(id: id)?.summary.folderPath == "Projects/Q1")
    }
}
