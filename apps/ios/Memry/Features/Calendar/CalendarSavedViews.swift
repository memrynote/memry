import Foundation
import MemryCore
import SwiftUI

struct SavedCalendarView: Identifiable, Equatable, Codable, Sendable {
    var id = UUID()
    var name: String
    var filter: CalendarFilterKey
}

extension CalendarFilterKey {
    static let all = CalendarFilterKey(CalendarViewState())
}

extension CalendarViewState {
    var isFiltered: Bool { CalendarFilterKey(self) != .all }

    var activeView: SavedCalendarView? {
        let filter = CalendarFilterKey(self)
        return savedViews.first { $0.filter == filter }
    }

    var scopeName: String {
        activeView?.name ?? (isFiltered ? String(localized: "Active filters") : String(localized: "All"))
    }

    mutating func apply(_ filter: CalendarFilterKey) {
        projects = filter.projects
        tags = filter.tags
        showMemryItems = filter.showMemryItems
        showImportedCalendars = filter.showImportedCalendars
        importedSourceIds = filter.importedSourceIds
        visualTypes = filter.visualTypes
    }

    func matches(projects ids: [String], tags values: [String]) -> Bool {
        (projects.isEmpty || projects.contains(where: ids.contains)) &&
            (tags.isEmpty || tags.contains { tag in
                values.contains { Tokens.Palette.fold($0) == Tokens.Palette.fold(tag) }
            })
    }
}

struct CalendarSavedViewsMenu: View {
    let store: CalendarStore
    let edit: (CalendarSheet) -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Button { select(.all) } label: {
                        Label("All", systemImage: "calendar")
                    }
                    ForEach(store.state.savedViews) { view in
                        Button { select(view.filter) } label: {
                            HStack {
                                Label(view.name, systemImage: "bookmark")
                                Spacer()
                                if store.state.activeView?.id == view.id {
                                    Image(systemName: "checkmark")
                                }
                            }
                            .frame(minHeight: Tokens.Size.minimumHitArea)
                        }
                    }
                    .onDelete { offsets in store.state.savedViews.remove(atOffsets: offsets) }
                }
                Section {
                    Button { edit(.filter) } label: {
                        Label("Edit view", systemImage: "line.3.horizontal.decrease")
                    }
                    Button { edit(.newView) } label: { Label("New view", systemImage: "plus") }
                }
            }
            .navigationTitle("Views")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(CalendarCopy.close) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { EditButton() }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func select(_ filter: CalendarFilterKey) {
        store.state.apply(filter)
        dismiss()
    }
}

struct CalendarFacetSections: View {
    @Bindable var store: CalendarStore
    let creating: Bool
    let close: () -> Void
    @State private var name = ""
    @State private var editing: SavedCalendarView?
    @State private var naming = false
    @State private var initial: SavedCalendarView?

    private var trimmed: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        Section("Filter by") {
            NavigationLink {
                List(store.tasks?.projects ?? [], id: \.id) { project in
                    Button {
                        if store.state.projects.contains(project.id) {
                            store.state.projects.removeAll { $0 == project.id }
                        } else {
                            store.state.projects.append(project.id)
                        }
                    } label: {
                        HStack {
                            Text(project.name)
                            Spacer()
                            if store.state.projects.contains(project.id) { Image(systemName: "checkmark") }
                        }
                    }
                }
                .navigationTitle("Projects")
            } label: {
                LabeledContent("Projects", value: projectNames)
            }
            CalendarTagsRow(store: store, tags: $store.state.tags)
            if store.state.isFiltered {
                Button("Clear filters") { store.state.apply(.all) }
            }
        }
        Section {
            if !creating {
                Button("Save as view") {
                    name = ""
                    editing = nil
                    naming = true
                }
            }
            if !creating, let initial {
                Button("Edit view") {
                    name = initial.name
                    editing = initial
                    naming = true
                }
            }
        }
        .onAppear { if initial == nil { initial = store.state.activeView } }
        .alert("Save as view", isPresented: $naming) {
            TextField("Name", text: $name)
            Button(CalendarCopy.cancel, role: .cancel) {}
            Button(CalendarCopy.save) {
                let filter = CalendarFilterKey(store.state)
                if let editing, let index = store.state.savedViews.firstIndex(where: { $0.id == editing.id }) {
                    store.state.savedViews[index] = SavedCalendarView(id: editing.id, name: trimmed, filter: filter)
                } else {
                    store.state.savedViews.append(SavedCalendarView(name: trimmed, filter: filter))
                }
                close()
            }
            .disabled(trimmed.isEmpty || store.state.savedViews.contains {
                $0.id != editing?.id && $0.name.caseInsensitiveCompare(trimmed) == .orderedSame
            })
        }
    }

    private var projectNames: String {
        if store.state.projects.isEmpty { return String(localized: "All") }
        return store.state.projects.map { id in
            store.tasks?.projects.first { $0.id == id }?.name ?? String(localized: "Project not found")
        }.joined(separator: ", ")
    }
}
