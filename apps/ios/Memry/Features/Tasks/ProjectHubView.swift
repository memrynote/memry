import MemryCore
import SwiftUI

// TP052, redesigned (RD18). Desktop's project hub (`pages/project/*`,
// `use-project-hub.ts`) as one scrolling list: the header (ring, name,
// progress from `projectStats`, description, the overview note card), the
// project's tasks (the core's `all` view scoped to the project), then one
// Linked list with pin and unlink. The "…" menu edits, links a note or file,
// picks the overview note, archives and deletes; the floating "+" opens the
// composer in this project.

private typealias Copy = TasksCopy.Projects

/// TP052 — one project's hub.
struct ProjectHubView: View {
    let projectId: String
    let store: TasksStore

    @Environment(\.dismiss) private var dismiss
    @Environment(TasksRouter.self) private var router: TasksRouter?
    @State private var hub = ProjectHubData()
    @State private var picker: ProjectLinkPickerMode?
    @State private var editing: ProjectEditorTarget?
    @State private var deleting: ProjectItem?
    @State private var showsDone = false
    @State private var composer: TaskComposerRequest?
    @State private var composerText = ""
    @State private var titleCollapsed = false
    @State private var openTracked = false

    var body: some View {
        Group {
            if let project = store.project(projectId) {
                content(project)
            } else if (store.result == nil && store.failure == nil) || store.isLoading {
                ProgressView(TasksCopy.loading)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                ContentUnavailableView(Copy.projectNotFound, systemImage: "folder.badge.questionmark")
                    .accessibilityIdentifier("tasks.projectHub.notFound")
            }
        }
        .task(id: ProjectHubReloadKey(projectId: projectId, store: store)) { await reload() }
        .onAppear {
            guard !openTracked else { return }
            openTracked = true
            TasksTelemetry.projectOpened()
        }
    }

    private func content(_ project: ProjectItem) -> some View {
        List {
            Group {
                if let failure = store.failure {
                    ErrorNotice(error: failure, code: nil)
                }
                ProjectHubHeader(
                    project: project,
                    hub: hub,
                    onChooseHome: { picker = .homeNote },
                    onClearHome: {
                        Task {
                            await store.setHomeNote(nil, for: project.id)
                            await reload()
                        }
                    }
                )
                ProjectHubTasks(store: store, result: hub.tasks, showsDone: $showsDone)
                ProjectHubLinks(hub: hub) { action in Task { await perform(action, in: project.id) } }
            }
            // Plain-list cells default to the system background (black in dark),
            // not the canvas.
            .listRowBackground(Tokens.Canvas.background.color)
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(Tokens.Canvas.background.color)
        .environment(\.defaultMinListRowHeight, Tokens.Size.minimumHitArea)
        // On the list only: set on the whole screen it would rename the "+".
        .accessibilityIdentifier("tasks.projectHub")
        .onScrollGeometryChange(for: Bool.self) { geometry in
            geometry.contentOffset.y + geometry.contentInsets.top > Tokens.Size.minimumHitArea
        } action: { _, collapsed in
            titleCollapsed = collapsed
        }
        .navigationTitle(titleCollapsed ? project.name : "")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { toolbar(project) }
        .overlay {
            // A tap outside the composer closes it (the draft stays).
            if composer != nil {
                Color.clear
                    .contentShape(.rect)
                    .onTapGesture { composer = nil }
                    .accessibilityHidden(true)
            }
        }
        .overlay(alignment: .bottom) {
            HStack(alignment: .center, spacing: Tokens.Space.medium) {
                TasksToast(store: store)
                if composer == nil, router?.tasksSplit != true {
                    FloatingAddButton(
                        label: TasksCopy.addTask,
                        hint: TasksCopy.addButtonHint,
                        identifier: "tasks.addButton"
                    ) { composer = TaskComposerRequest(projectId: project.id) }
                }
            }
            .padding(.horizontal, Tokens.Space.inset)
            .padding(.bottom, Tokens.Space.medium)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if let composer {
                TaskComposer(store: store, request: composer, text: $composerText) { self.composer = nil }
            }
        }
        .environment(\.taskOpenComposer) { composer = $0 }
        .sheet(item: $picker) { mode in
            ProjectLinkPicker(store: store, mode: mode, excluded: mode == .homeNote ? [] : hub.linkedIds) { item in
                Task {
                    if mode == .homeNote {
                        await store.setHomeNote(item.id, for: project.id)
                    } else {
                        await store.link(item, to: project.id)
                    }
                    await reload()
                }
            }
        }
        .sheet(item: $editing) { target in
            ProjectEditorSheet(store: store, projectId: target.projectId) { dismiss() }
        }
        .pullToQuickOpen()
    }

    @ToolbarContentBuilder
    private func toolbar(_ project: ProjectItem) -> some ToolbarContent {
        if router?.tasksSplit == true {
            ToolbarItem(placement: .topBarTrailing) {
                TaskAddToolbarButton { composer = TaskComposerRequest(projectId: project.id) }
            }
        }
        ToolbarItem(placement: .primaryAction) {
            Menu {
                Button(Copy.editProject, systemImage: "pencil") {
                    editing = ProjectEditorTarget(projectId: project.id)
                }
                .accessibilityIdentifier("tasks.projectHub.edit")
                Section {
                    Button(Copy.addNote, systemImage: "doc.badge.plus") { picker = .note }
                        .accessibilityIdentifier("tasks.projectHub.add.note")
                    Button(Copy.addFile, systemImage: "doc.badge.arrow.up") { picker = .file }
                        .accessibilityIdentifier("tasks.projectHub.add.file")
                    Button(Copy.chooseOverviewNote, systemImage: "doc.text.magnifyingglass") { picker = .homeNote }
                        .accessibilityIdentifier("tasks.projectHub.chooseHome")
                }
                if !project.isInbox {
                    let archived = project.archivedAt != nil
                    Button(
                        archived ? Copy.unarchiveProject : Copy.archiveProject,
                        systemImage: archived ? "tray.and.arrow.up" : "archivebox"
                    ) {
                        Task { await store.setProjectArchived(project.id, archived: !archived) }
                    }
                    .accessibilityIdentifier("tasks.projectHub.archive")
                    Button(Copy.deleteProject, systemImage: "trash", role: .destructive) { deleting = project }
                        .accessibilityIdentifier("tasks.projectHub.delete")
                }
            } label: {
                Label(Copy.projectActions, systemImage: "ellipsis")
            }
            .accessibilityIdentifier("tasks.projectHub.menu")
            // On the menu, so the popover points at it on iPad.
            .projectDeleteDialog($deleting, store: store) { dismiss() }
        }
    }

    private func perform(_ action: ProjectHubLinkAction, in projectId: String) async {
        switch action {
        case let .unlink(link): await store.unlink(link, from: projectId)
        case let .pin(link, pinned): await store.setPinned(link, pinned: pinned, in: projectId)
        }
        await reload()
    }

    private func reload() async {
        guard store.project(projectId) != nil else { return }
        async let stats = store.projectStatsById()
        async let links = store.projectLinks(projectId)
        async let tasks = store.projectTasks(projectId)
        let resolvedLinks = await links ?? hub.links
        guard let currentProject = store.project(projectId) else { return }
        let homeNoteId = currentProject.homeNoteId
        let titles = await store.linkableTitles(for: resolvedLinks, homeNoteId: homeNoteId)
        let resolvedStats = await stats[projectId]
        let resolvedTasks = await tasks ?? hub.tasks
        guard !Task.isCancelled, let latestProject = store.project(projectId) else { return }
        hub = ProjectHubData(
            stats: resolvedStats,
            links: resolvedLinks,
            titles: titles,
            tasks: resolvedTasks,
            homeNoteId: latestProject.homeNoteId
        )
    }
}

/// Reloads the hub only when this project, its own tasks, or a sync pass
/// changes — edits to tasks in other projects stay silent.
struct ProjectHubReloadKey: Equatable {
    let projectId: String
    let project: ProjectItem?
    let projectTasks: [TaskItem]
    let syncPasses: Int

    @MainActor
    init(projectId: String, store: TasksStore) {
        self.projectId = projectId
        project = store.project(projectId)
        projectTasks = store.ordered.filter { $0.projectId == projectId }
        syncPasses = store.syncPasses
    }
}

/// What the hub shows, read in one pass.
struct ProjectHubData: Equatable {
    var stats: ProjectStats?
    var links: [ProjectLinkItem] = []
    var titles: [String: RelatedItemRecord] = [:]
    var tasks: TaskViewResult?
    var homeNoteId: String?

    var linkedIds: Set<String> { Set(links.map(\.itemId)) }

    func links(of kind: ProjectLinkKind) -> [ProjectLinkItem] {
        links.filter { ProjectLinkKind(itemType: $0.itemType) == kind }
    }

    /// Desktop's rail pins notes only.
    var pinnedNotes: [ProjectLinkItem] {
        links(of: .note).filter(\.pinned)
    }
}

enum ProjectHubLinkAction {
    case unlink(ProjectLinkItem)
    case pin(ProjectLinkItem, Bool)
}
