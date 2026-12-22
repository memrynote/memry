import AppIntents
import Foundation

// #4924. What a Tasks widget lists: a tab of the Tasks page, one project or
// one saved filter. The `list` parameter stores `id`: a `TaskListKey` raw
// value, `project:<id>` or `filter:<id>`. iOS keeps that string for every
// placed widget, so the keys never change, and a well-formed key names its
// list without a snapshot: a widget keeps its project across a sign-out or a
// cleared snapshot.

enum TaskListSelection: Hashable, Sendable {
    case tab(TaskListKey)
    case project(id: String)
    case filter(id: String)

    static let projectPrefix = "project:"
    static let filterPrefix = "filter:"

    /// The list a stored value names. Unset, unknown or malformed is Today.
    init(_ value: String?) {
        guard let value else { self = .tab(.today); return }
        if let key = TaskListKey(rawValue: value) {
            self = .tab(key)
        } else if value.hasPrefix(Self.projectPrefix), value.count > Self.projectPrefix.count {
            self = .project(id: String(value.dropFirst(Self.projectPrefix.count)))
        } else if value.hasPrefix(Self.filterPrefix), value.count > Self.filterPrefix.count {
            self = .filter(id: String(value.dropFirst(Self.filterPrefix.count)))
        } else {
            self = .tab(.today)
        }
    }

    /// The stored value, and the key of the list in `tasks.json`.
    var id: String {
        switch self {
        case let .tab(key): key.rawValue
        case let .project(id): Self.projectPrefix + id
        case let .filter(id): Self.filterPrefix + id
        }
    }

    /// The tab whose row rules apply: All for a project or a saved filter.
    var key: TaskListKey {
        if case let .tab(key) = self { return key }
        return .all
    }
}

/// The edit sheet's `list` picker: the four lists, then the projects, then
/// the saved filters of the last `tasks.json`. With the content switch off
/// the file holds no names, and each reads "Project" or "Filter".
struct TaskListOptions: DynamicOptionsProvider {
    var store = WidgetSnapshotStore.shared

    struct Section: Equatable {
        let title: String?
        let items: [Item]
    }

    struct Item: Equatable {
        let id: String
        let title: String
    }

    func results() async throws -> ItemCollection<String> {
        let file = store.read(TaskListCatalog.self).value
        let meta = store.read(WidgetMeta.self).value
        let scopedFile = meta?.features.tasks == true && meta?.vaultId == file?.vaultId ? file : nil
        let sections = Self.sections(
            projects: scopedFile?.projects, filters: scopedFile?.filters, showContent: meta?.showContent == true
        )
        return ItemCollection(sections: sections.map { section in
            let items = section.items.map { IntentItem($0.id, title: LocalizedStringResource(stringLiteral: $0.title)) }
            guard let title = section.title else { return ItemSection(items: items) }
            return ItemSection(LocalizedStringResource(stringLiteral: title), items: items)
        })
    }

    static func sections(
        projects: [TasksSnapshot.Project]?, filters: [TasksSnapshot.Filter]?, showContent: Bool
    ) -> [Section] {
        var sections = [Section(title: nil, items: TaskListKey.allCases.map { Item(id: $0.rawValue, title: $0.title) })]
        if let projects, !projects.isEmpty {
            sections.append(Section(title: TasksWidgetCopy.projectsSection, items: projects.prefix(TasksSnapshot.projectLimit).map {
                Item(
                    id: TaskListSelection.project(id: $0.id).id,
                    title: (showContent ? $0.name : nil) ?? TasksWidgetCopy.projectFallback
                )
            }))
        }
        if let filters, !filters.isEmpty {
            sections.append(Section(title: TasksWidgetCopy.filtersSection, items: filters.prefix(TasksSnapshot.filterLimit).map {
                Item(
                    id: TaskListSelection.filter(id: $0.id).id,
                    title: (showContent ? $0.name : nil) ?? TasksWidgetCopy.filterFallback
                )
            }))
        }
        return sections
    }
}

/// A read-only projection of tasks.json: the picker never decodes rows or
/// daily lists. The store caps the file before either decoder sees it.
private struct TaskListCatalog: WidgetSnapshotFile {
    static let fileName = TasksSnapshot.fileName
    static let supportedSchema = TasksSnapshot.supportedSchema
    static let byteLimit = TasksSnapshot.byteLimit
    let schema: Int
    let vaultId: String
    var writtenAt: Date
    let projects: [TasksSnapshot.Project]?
    let filters: [TasksSnapshot.Filter]?
}
