import Foundation
import MemryCore
import SQLite3
import Testing

@testable import Memry

// TP052: the project editor's form rules (desktop `validateProject`,
// `canDeleteStatus`, `hasFormChanged`), the draft it saves, and the project
// writes and hub reads over a real scratch vault.

@MainActor
@Suite("Tasks projects", .serialized)
struct TasksProjectsTests {
    // MARK: Editor model

    @Test func a_new_project_starts_with_desktops_defaults_and_no_changes() {
        let model = ProjectEditorModel(project: nil)
        #expect(!model.isEditing)
        #expect(!model.hasChanges)
        #expect(model.form.color == ProjectPalette.defaultProjectColor)
        #expect(model.form.icon == ProjectIconValue.defaultIcon)
        #expect(model.form.statuses.map(\.statusType) == ["todo", "in_progress", "done"])
        #expect(model.nameError == TasksCopy.Projects.nameRequired)
        #expect(!model.isValid)
    }

    @Test func validation_follows_desktops_editor_rules() {
        let model = ProjectEditorModel(project: nil)
        model.form.name = String(repeating: "a", count: 51)
        #expect(model.nameError == TasksCopy.Projects.nameTooLong)
        model.form.name = "Agent Test Rules"
        #expect(model.nameError == nil)
        #expect(model.isValid)

        model.form.statuses[1].name = "to do"
        #expect(model.statusesError == TasksCopy.Projects.statusNamesUnique)
        model.form.statuses[1].name = " "
        #expect(model.statusesError == TasksCopy.Projects.statusNameRequired)
        model.form.statuses[1].name = "Doing"

        model.form.statuses[2].statusType = "in_progress"
        #expect(model.statusesError == TasksCopy.Projects.needsDoneForCompletedTasks)
        model.form.statuses[2].statusType = "done"
        model.form.statuses[0].statusType = "in_progress"
        #expect(model.statusesError == TasksCopy.Projects.needsTodoForNewTasks)
        model.form.statuses[0].statusType = "todo"

        model.form.statuses.removeLast(2)
        #expect(model.statusesError == TasksCopy.Projects.minStatuses)
    }

    @Test func a_status_that_must_stay_cannot_be_deleted() {
        let model = ProjectEditorModel(project: nil)
        let todo = model.form.statuses[0]
        let doing = model.form.statuses[1]
        #expect(model.deleteBlocker(todo) == TasksCopy.Projects.needsTodoStatus)
        #expect(model.deleteBlocker(doing) == nil)
        model.deleteStatus(todo)
        #expect(model.form.statuses.count == 3)
        model.deleteStatus(doing)
        #expect(model.form.statuses.count == 2)
        #expect(model.deleteBlocker(model.form.statuses[0]) == TasksCopy.Projects.minStatuses)
    }

    @Test func moving_and_reverting_tracks_unsaved_changes() {
        let model = ProjectEditorModel(project: nil)
        let first = model.form.statuses[0]
        model.moveStatus(first, by: 1)
        #expect(model.form.statuses[1] == first)
        #expect(model.hasChanges)
        model.moveStatus(first, by: -1)
        #expect(!model.hasChanges)
        model.moveStatus(first, by: -1)
        #expect(model.form.statuses[0] == first)
    }

    @Test func inputs_are_clamped_to_desktops_max_lengths() {
        let model = ProjectEditorModel(project: nil)
        model.form.name = String(repeating: "n", count: 80)
        model.form.description = String(repeating: "d", count: 300)
        model.form.statuses[0].name = String(repeating: "s", count: 40)
        model.clampInputs()
        #expect(model.form.name.count == ProjectEditorModel.maxNameLength)
        #expect(model.form.description.count == ProjectEditorModel.maxDescriptionLength)
        #expect(model.form.statuses[0].name.count == ProjectEditorModel.maxStatusNameLength)
    }

    @Test func the_icon_field_keeps_emoji_only() {
        #expect(ProjectIconValue.sanitize("📚") == "📚")
        #expect(ProjectIconValue.sanitize("ab") == nil)
        #expect(ProjectIconValue.emoji("Folder") == nil)
        #expect(ProjectIconValue.emoji("icon:Book") == nil)
        #expect(ProjectIconValue.emoji("🚀") == "🚀")
    }

    /// #2598: opening and saving an icon field without editing it keeps
    /// every desktop icon shape byte for byte.
    @Test(arguments: ["icon:StarIcon", "custom:i4D0i_NKqVZr0a9eb-6B3", "👨‍👩‍👧‍👦", "Folder", "BookOpenText"])
    func an_untouched_icon_field_saves_the_stored_icon(stored: String) {
        let shown = ProjectIconValue.emoji(stored) ?? ""
        let saved = ProjectIconValue.saved(stored: stored, typed: shown)
        #expect(saved.map { Array($0.utf8) } == Array(stored.utf8))
    }

    @Test func an_edited_icon_field_saves_the_edit() {
        #expect(ProjectIconValue.saved(stored: "icon:StarIcon", typed: "📚") == "📚")
        #expect(ProjectIconValue.saved(stored: "🚀", typed: "") == nil)
        #expect(ProjectIconValue.saved(stored: nil, typed: "") == nil)
    }

    @Test func the_palette_is_desktops() {
        #expect(ProjectPalette.swatches.count == 10)
        #expect(ProjectPalette.swatch(for: "#6366F1")?.id == "indigo")
        #expect(Tokens.colorDisplayName("teal") == "Teal")
    }

    // MARK: Store over the core

    @Test func create_sends_the_form_statuses_and_update_leaves_untouched_ones() async throws {
        let vault = try TasksTestVault()
        await vault.store.load()
        let model = ProjectEditorModel(project: nil)
        model.form.name = "Agent Test Create"
        model.form.icon = "🚀"
        #expect(model.draft.statuses?.count == 3)
        #expect(await model.save(in: vault.store) != nil)
        let created = try #require(vault.store.projects.first { $0.name == "Agent Test Create" })
        #expect(created.icon == "🚀")
        #expect(created.statuses.count == 3)
        #expect(vault.store.toast == TasksCopy.Projects.projectCreated)

        let edit = ProjectEditorModel(project: created)
        #expect(!edit.hasChanges)
        edit.form.description = "About"
        #expect(edit.draft.statuses == nil)
        edit.addStatus()
        edit.form.statuses[3].name = "Review"
        edit.form.statuses[3].statusType = "in_progress"
        #expect(edit.draft.statuses?.map(\.order) == [0, 1, 2, 3])
        #expect(await edit.save(in: vault.store) != nil)
        let updated = try #require(vault.store.project(created.id))
        #expect(updated.description == "About")
        #expect(updated.statuses.map(\.name).contains("Review"))
        #expect(vault.store.toast == TasksCopy.Projects.projectUpdated)
    }

    @Test func archive_reorder_and_delete_go_through_the_core() async throws {
        let vault = try TasksTestVault()
        let first = try vault.project("Agent Test One")
        let second = try vault.project("Agent Test Two")
        _ = try vault.task("[agent] in two", project: second)
        await vault.store.load()

        await vault.store.reorderProjects([second, first])
        // `load` seeded the Inbox after the two, and it keeps its place.
        #expect(vault.store.activeProjects.map(\.id) == [second, first, "inbox"])

        await vault.store.setProjectArchived(first, archived: true)
        #expect(vault.store.archivedProjects.map(\.id) == [first])
        #expect(!vault.store.activeProjects.contains { $0.id == first })

        let stats = await vault.store.projectStatsById()
        #expect(stats[second]?.taskCount == 1)

        #expect(await vault.store.deleteProject(second, moveTasksToInbox: false))
        #expect(vault.store.project(second) == nil)
        #expect(vault.store.ordered.isEmpty)
        #expect(vault.store.toast == TasksCopy.Projects.projectDeleted)
    }

    @Test func the_hub_links_pins_and_picks_an_overview_note() async throws {
        let vault = try TasksTestVault()
        let project = try vault.project("Agent Test Hub")
        let writer = try vault.vault.notesWriter(store: TaskTestKeychain())
        let noteId = try writer.create(title: "Agent Test Note", folderPath: nil)
        let taskId = try vault.task("[agent] hub task", project: project)
        await vault.store.load()

        let found = await vault.store.searchLinkable("Agent Test Note")
        let note = try #require(found.first { $0.id == noteId })
        #expect(ProjectLinkPickerMode.note.admits(note))
        #expect(!ProjectLinkPickerMode.file.admits(note))

        await vault.store.link(note, to: project)
        var links = try #require(await vault.store.projectLinks(project))
        #expect(links.map(\.itemId) == [noteId])
        #expect(ProjectLinkKind(itemType: links[0].itemType) == .note)

        await vault.store.setPinned(links[0], pinned: true, in: project)
        links = try #require(await vault.store.projectLinks(project))
        #expect(links[0].pinned)
        let titles = await vault.store.linkableTitles(for: links, homeNoteId: nil)
        #expect(titles[noteId]?.title == "Agent Test Note")

        await vault.store.setHomeNote(noteId, for: project)
        #expect(vault.store.project(project)?.homeNoteId == noteId)
        await vault.store.setHomeNote(nil, for: project)
        #expect(vault.store.project(project)?.homeNoteId == nil)

        await vault.store.unlink(links[0], from: project)
        #expect(await vault.store.projectLinks(project)?.isEmpty == true)

        let tasks = await vault.store.projectTasks(project)
        #expect(tasks?.taskIds == [taskId])
    }

    @Test func linkable_titles_skips_ffi_for_empty_and_events_only() async throws {
        let vault = try TasksTestVault()
        let spy = SpyRelatedTasks(vault.tasks)
        let store = TasksStore(core: spy, filler: nil, vaultId: "spy-empty", defaults: vault.store.defaults)

        let emptyTitles = await store.linkableTitles(for: [], homeNoteId: nil)
        #expect(emptyTitles.isEmpty)
        #expect(spy.resolveCallCount == 0)
        #expect(spy.searchCallCount == 0)

        let eventLink = ProjectLinkItem(
            id: "link-event",
            itemType: "calendar_event",
            itemId: "evt-1",
            position: 0,
            pinned: false,
            createdAt: nil
        )
        let eventOnlyTitles = await store.linkableTitles(for: [eventLink], homeNoteId: nil)
        #expect(eventOnlyTitles.isEmpty)
        #expect(spy.resolveCallCount == 0)
        #expect(spy.searchCallCount == 0)
    }

    @Test func linkable_titles_uses_resolve_related_with_exact_search_parity() async throws {
        let vault = try TasksTestVault()
        let spy = SpyRelatedTasks(vault.tasks)
        let store = TasksStore(core: spy, filler: nil, vaultId: "spy-parity", defaults: vault.store.defaults)
        let project = try vault.project("Parity Hub")
        let writer = try vault.vault.notesWriter(store: TaskTestKeychain())
        let linkedNoteId = try writer.create(title: "Linked Spec", folderPath: "Specs")
        let homeNoteId = try writer.create(title: "Project Overview", folderPath: nil)
        let deletedNoteId = try writer.create(title: "Deleted Note", folderPath: nil)
        try writer.delete(id: deletedNoteId)

        // Seed a filed binary without `attachment_id` and a journal day with a
        // shadow `notes` row directly in data.db to prove exact metadata parity.
        let fileId = "file-no-attach-ios"
        let journalDayId = "j2026-04-16"
        try seedProjectHubParityRows(
            in: vault.directory.appendingPathComponent(VaultFiles.dataDatabaseName).path,
            fileId: fileId,
            journalDayId: journalDayId
        )

        await store.load()
        await store.setHomeNote(homeNoteId, for: project)

        let links: [ProjectLinkItem] = [
            ProjectLinkItem(id: "l1", itemType: "note", itemId: linkedNoteId, position: 0, pinned: true, createdAt: nil),
            ProjectLinkItem(id: "l2", itemType: "file", itemId: fileId, position: 1, pinned: false, createdAt: nil),
            ProjectLinkItem(id: "l3", itemType: "note", itemId: deletedNoteId, position: 2, pinned: false, createdAt: nil),
            ProjectLinkItem(id: "l4", itemType: "note", itemId: journalDayId, position: 3, pinned: false, createdAt: nil),
            ProjectLinkItem(id: "l5", itemType: "note", itemId: "canvas-42", position: 4, pinned: false, createdAt: nil),
            ProjectLinkItem(id: "l6", itemType: "calendar_event", itemId: "event-99", position: 5, pinned: false, createdAt: nil),
            ProjectLinkItem(id: "l7", itemType: "note", itemId: "missing-99", position: 6, pinned: false, createdAt: nil),
            // Duplicate of homeNoteId to prove deduplication.
            ProjectLinkItem(id: "l8", itemType: "note", itemId: homeNoteId, position: 7, pinned: false, createdAt: nil),
        ]

        let resolved = await store.linkableTitles(for: links, homeNoteId: homeNoteId)
        #expect(spy.searchCallCount == 0)
        #expect(spy.resolveCallCount == 1)
        #expect(spy.lastResolvedIds == [
            linkedNoteId,
            fileId,
            deletedNoteId,
            journalDayId,
            "canvas-42",
            "missing-99",
            homeNoteId,
        ])

        let all = await store.searchLinkable("", limit: UInt32.max)
        let expectedIds: Set<String> = [linkedNoteId, fileId, deletedNoteId, journalDayId, "canvas-42", "missing-99", homeNoteId]
        let expected: [String: RelatedItemRecord] = Dictionary(
            all.filter { expectedIds.contains($0.id) }.map { ($0.id, $0) },
            uniquingKeysWith: { first, _ in first }
        )
        #expect(resolved == expected)
        #expect(resolved[linkedNoteId]?.kind == "note")
        #expect(resolved[linkedNoteId]?.title == "Linked Spec")
        #expect(resolved[fileId]?.kind == "file")
        #expect(resolved[fileId]?.title == "Contract.pdf")
        #expect(resolved[homeNoteId]?.title == "Project Overview")
        #expect(resolved[deletedNoteId] == nil)
        #expect(resolved[journalDayId] == nil)
        #expect(resolved["canvas-42"] == nil)
        #expect(resolved["event-99"] == nil)
        #expect(resolved["missing-99"] == nil)
    }

    @Test func project_hub_reload_key_ignores_other_projects_and_tracks_own_changes() async throws {
        let vault = try TasksTestVault()
        let projectA = try vault.project("Project A")
        let projectB = try vault.project("Project B")
        let writer = try vault.vault.notesWriter(store: TaskTestKeychain())
        let overviewId = try writer.create(title: "Overview A", folderPath: nil)
        _ = try vault.task("[agent] task in A", project: projectA)
        await vault.store.load()

        let baselineKey = ProjectHubReloadKey(projectId: projectA, store: vault.store)

        // Adding a task in another project must not change Project A's reload key.
        _ = try vault.task("[agent] task in B", project: projectB)
        await vault.store.refresh()
        let afterOtherProjectTask = ProjectHubReloadKey(projectId: projectA, store: vault.store)
        #expect(afterOtherProjectTask == baselineKey)

        // Adding a task in Project A must change its reload key.
        _ = try vault.task("[agent] second task in A", project: projectA)
        await vault.store.refresh()
        let afterOwnTask = ProjectHubReloadKey(projectId: projectA, store: vault.store)
        #expect(afterOwnTask != baselineKey)

        // Setting and clearing homeNoteId must change the key and leave homeNoteId nil.
        await vault.store.setHomeNote(overviewId, for: projectA)
        let afterSetHome = ProjectHubReloadKey(projectId: projectA, store: vault.store)
        #expect(afterSetHome != afterOwnTask)
        #expect(afterSetHome.project?.homeNoteId == overviewId)

        await vault.store.setHomeNote(nil, for: projectA)
        let afterClearHome = ProjectHubReloadKey(projectId: projectA, store: vault.store)
        #expect(afterClearHome != afterSetHome)
        #expect(afterClearHome.project?.homeNoteId == nil)
    }
}

private func seedProjectHubParityRows(in dbPath: String, fileId: String, journalDayId: String) throws {
    var db: OpaquePointer?
    defer { sqlite3_close(db) }
    guard sqlite3_open_v2(dbPath, &db, SQLITE_OPEN_READWRITE, nil) == SQLITE_OK else {
        throw CocoaError(.fileWriteUnknown)
    }
    let statements = [
        """
        INSERT INTO notes (id, title, file_type, created_at, modified_at)
        VALUES ('\(fileId)', 'Contract.pdf', 'pdf', 1760000000000, 1760000001000)
        """,
        """
        INSERT INTO journal_entries (id, date, created_at, modified_at)
        VALUES ('\(journalDayId)', '2026-04-16', 1760000000000, 1760000002000)
        """,
        """
        INSERT INTO notes (id, title, file_type, created_at, modified_at)
        VALUES ('\(journalDayId)', 'Shadow journal row', 'markdown', 1760000000000, 1760000002000)
        """,
    ]
    for sql in statements {
        guard sqlite3_exec(db, sql, nil, nil, nil) == SQLITE_OK else {
            throw CocoaError(.fileWriteUnknown)
        }
    }
}

private final class SpyRelatedTasks: Tasks, @unchecked Sendable {
    private let lock = NSLock()
    private var _resolveCallCount = 0
    private var _searchCallCount = 0
    private var _lastResolvedIds: [String] = []

    var resolveCallCount: Int { lock.withLock { _resolveCallCount } }
    var searchCallCount: Int { lock.withLock { _searchCallCount } }
    var lastResolvedIds: [String] { lock.withLock { _lastResolvedIds } }

    init(_ tasks: Tasks) {
        super.init(unsafeFromHandle: tasks.uniffiCloneHandle())
    }

    required init(unsafeFromHandle handle: UInt64) {
        super.init(unsafeFromHandle: handle)
    }

    override func resolveRelated(ids: [String]) throws -> [RelatedItemRecord] {
        lock.withLock {
            _resolveCallCount += 1
            _lastResolvedIds = ids
        }
        return try super.resolveRelated(ids: ids)
    }

    override func searchRelated(query: String, limit: UInt32) throws -> [RelatedItemRecord] {
        lock.withLock {
            _searchCallCount += 1
        }
        return try super.searchRelated(query: query, limit: limit)
    }
}
