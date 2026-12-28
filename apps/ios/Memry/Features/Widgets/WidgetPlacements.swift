import Foundation
import WidgetKit

/// The configurations WidgetKit reports for the installed widget kinds.
struct WidgetPlacements: Sendable {
    var notes = Placed()
    var taskLists: Set<TaskListSelection> = []

    /// Project and saved-filter selections placed Tasks widgets ask for.
    /// Built-in tabs (Today, Tomorrow, Next 7, All) are always exported.
    var customTaskLists: Set<TaskListSelection> {
        taskLists.filter { selection in
            switch selection {
            case .tab: false
            case .project, .filter: true
            }
        }
    }

    struct Placed: Equatable, Sendable {
        /// The sources the placed Notes widgets are set to.
        var noteSources: Set<NoteSource> = []
        /// The note ids the placed Note widgets are set to.
        var notes: Set<String> = []
    }

    /// Nil when WidgetKit cannot report configurations.
    static func read(
        _ read: @Sendable () async throws -> [WidgetInfo] = { try await WidgetCenter.shared.currentConfigurations() }
    ) async -> WidgetPlacements? {
        do {
            let placed = try await read()
            return WidgetPlacements(
                notes: Placed(
                    noteSources: Set(placed.lazy.filter { $0.kind == WidgetKind.notes }.compactMap {
                        $0.widgetConfigurationIntent(of: NotesConfigurationIntent.self)?.selection
                    }),
                    notes: Set(placed.lazy.filter { $0.kind == WidgetKind.note }.compactMap {
                        $0.widgetConfigurationIntent(of: NoteConfigurationIntent.self)?.noteId
                    })
                ),
                taskLists: Set(placed.lazy.filter { $0.kind == WidgetKind.tasks }.compactMap {
                    $0.widgetConfigurationIntent(of: TasksConfigurationIntent.self)?.selection
                })
            )
        } catch {
            Log.storage.error("the placed widgets could not be read", .code(ErrorMapping.userFacing(error).code))
            return nil
        }
    }
}

extension WidgetPlacements.Placed {
    /// What the last file for this vault was written for.
    init(_ last: NotesSnapshot?, vaultId: String) {
        guard let last, last.vaultId == vaultId else {
            self.init()
            return
        }
        self.init(noteSources: last.placedSources, notes: Set((last.pinned ?? [:]).keys))
    }

    /// Keep evidence for still-installed choices across writes. Only reuse
    /// removal markers when the same-vault snapshot certifies them.
    mutating func remember(_ last: NotesSnapshot?, keeping placed: Self) {
        noteSources.formIntersection(placed.noteSources)
        notes.formIntersection(placed.notes)
        guard let last else { return }
        noteSources.formUnion(last.lists.keys.map { NoteSource($0) })
        noteSources.formUnion((last.folders ?? []).map { .folder(path: $0.path) })
        noteSources.formUnion((last.tags ?? []).map { .tag(name: $0.name) })
        notes.formUnion(last.notes.keys)
        if last.removalsVerified == true {
            noteSources.formUnion(last.gone.map { NoteSource($0) })
        }
        for (id, pin) in last.pinned ?? [:] {
            let verified = pin.state == .missing
                ? last.removalsVerified == true
                : pin.state == .readable || pin.title != nil || pin.modifiedAt != nil
            if verified { notes.insert(id) }
        }
    }
}

extension TasksSnapshot {
    /// The custom project and saved-filter selections this snapshot holds lists
    /// or archived-list markers for.
    var placedCustomLists: Set<TaskListSelection> {
        var result: Set<TaskListSelection> = []
        for key in lists.keys where key.hasPrefix(TaskListSelection.projectPrefix) {
            result.insert(TaskListSelection(key))
        }
        if let firstDay = days.first {
            for key in firstDay.lists.keys where key.hasPrefix(TaskListSelection.filterPrefix) {
                result.insert(TaskListSelection(key))
            }
        }
        for id in missingInstalledLists ?? [] where
            id.hasPrefix(TaskListSelection.projectPrefix) || id.hasPrefix(TaskListSelection.filterPrefix) {
            result.insert(TaskListSelection(id))
        }
        return result
    }
}
