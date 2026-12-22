import MemryCore
import SwiftUI

struct CoreNoteOpens: Sendable {
    private let opens: NoteOpens
    private let executor: CoreExecutor

    init(vault: Vault, executor: CoreExecutor) {
        opens = vault.noteOpens()
        self.executor = executor
    }

    func record(id: String, title: String) async {
        do {
            try await executor.run { try opens.record(id: id, title: title) }
        } catch {
            Log.storage.error("an opened note could not be recorded", .code(ErrorMapping.userFacing(error).code))
        }
    }

    func list() async -> [NoteOpen] {
        do {
            return try await executor.run { try opens.list() }
        } catch {
            Log.storage.error("recently opened notes could not be read", .code(ErrorMapping.userFacing(error).code))
            return []
        }
    }
}

struct NoteQuickOpen: ViewModifier {
    let read: NoteReadViewModel
    let scrollKey: String

    func body(content: Content) -> some View {
        content
            .pullToQuickOpen()
            .restoresScroll(scrollKey)
            .recordsNoteOpen(read)
    }
}

extension View {
    /// Only a loaded, visible page counts, not a prefetched journal neighbor.
    func recordsNoteOpen(_ read: NoteReadViewModel, shown: Bool = true) -> some View {
        modifier(NoteOpenRecorder(read: read, shown: shown))
    }
}

private struct NoteOpenRecorder: ViewModifier {
    let read: NoteReadViewModel
    let shown: Bool
    @Environment(\.vaultBrowse) private var browse

    private var visibleID: String? {
        guard shown, case .ready = read.phase else { return nil }
        return read.route.id
    }

    func body(content: Content) -> some View {
        let id = visibleID
        content.task(id: id) {
            guard let id, !Task.isCancelled else { return }
            await browse?.opens?.record(id: id, title: read.title)
        }
    }
}
