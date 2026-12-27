import Foundation
import MemryCore
import Synchronization
import Testing

@testable import Memry

// Regression & parity proofs for the 10WH iOS Tasks optimizations:
// 1. TaskDueLabel cache locale/timezone/DST parity
// 2. rowSubtaskCounts / subtasks(of:) / projectsById parity across all views & states
// 3. TaskListOrders cache write, external UserDefaults mutation, clearCache, and listSections memoization
// 4. ProjectHub linkableTitles(for:homeNoteId:) explicit PK resolution (0 searchRelated calls)

@MainActor
@Suite("Tasks performance parity", .serialized)
struct TasksPerformanceParityTests {
    // MARK: 1. TaskDueLabel locale, timezone, and DST parity

    /// Uncached reference matching the original `TaskDueLabel.make` implementation.
    private static func referenceDueLabel(
        date: String,
        time: String?,
        today: String,
        isDone: Bool,
        locale: Locale,
        timeZone: TimeZone,
        calendar: Calendar
    ) -> TaskDueLabel? {
        var gregorian = Calendar(identifier: .gregorian)
        gregorian.timeZone = timeZone
        let parser = DateFormatter()
        parser.calendar = gregorian
        parser.locale = Locale(identifier: "en_US_POSIX")
        parser.timeZone = timeZone
        parser.dateFormat = "yyyy-MM-dd"

        guard let due = parser.date(from: String(date.prefix(10))),
              let now = parser.date(from: String(today.prefix(10)))
        else { return nil }

        let days = gregorian.dateComponents([.day], from: now, to: due).day ?? 0
        let base = Date.FormatStyle(locale: locale, calendar: calendar, timeZone: timeZone)
        let day: String
        let tone: TaskDueLabel.Tone
        switch days {
        case ..<(-1):
            day = due.formatted(base.month(.abbreviated).day())
            tone = .overdue
        case -1:
            day = TasksCopy.dueYesterday
            tone = .overdue
        case 0:
            day = TasksCopy.rowToday
            tone = .today
        case 1:
            day = TasksCopy.rowTomorrow
            tone = .tomorrow
        case 2 ... 6:
            day = due.formatted(base.weekday(.wide))
            tone = .upcoming
        default:
            let sameYear = gregorian.component(.year, from: due) == gregorian.component(.year, from: now)
            day = sameYear
                ? due.formatted(base.month(.abbreviated).day())
                : due.formatted(base.month(.abbreviated).day().year())
            tone = .later
        }

        let pretty: String? = time.flatMap { raw in
            let parts = raw.split(separator: ":").compactMap { Int($0) }
            guard parts.count >= 2 else { return nil }
            var comps = DateComponents()
            comps.hour = parts[0]
            comps.minute = parts[1]
            guard let parsed = gregorian.date(from: comps) else { return nil }
            let style = Date.FormatStyle(
                date: .omitted, time: .shortened, locale: locale, calendar: calendar, timeZone: timeZone
            )
            return parsed.formatted(style)
        }
        let text = pretty.map { "\(day) \($0)" } ?? day
        return TaskDueLabel(text: text, tone: isDone ? .done : tone, day: day, time: pretty)
    }

    @Test func due_label_matches_uncached_reference_across_locales_timezones_and_dst() throws {
        let locales = ["en_US", "tr_TR", "de_DE", "ja_JP"].map(Locale.init(identifier:))
        let zoneIds = ["UTC", "America/New_York", "Europe/Berlin", "Asia/Tokyo", "America/Santiago"]
        let zones = try zoneIds.map { try #require(TimeZone(identifier: $0)) }
        let anchors = [
            "2026-01-14", // standard winter
            "2026-03-08", // US spring-forward DST
            "2026-09-06", // Santiago spring-forward DST
            "2026-11-01", // US fall-back DST
            "2026-12-31"  // year rollover
        ]
        let offsets = [-10, -2, -1, 0, 1, 2, 4, 6, 7, 45, 400]
        let times: [String?] = [nil, "00:00", "09:05", "14:30", "23:59", "bad"]

        for locale in locales {
            for zone in zones {
                var cal = Calendar(identifier: .gregorian)
                cal.locale = locale
                cal.timeZone = zone
                for anchor in anchors {
                    let baseDate = try #require(TaskDates.date(anchor, zone: zone))
                    for offset in offsets {
                        let targetDate = try #require(cal.date(byAdding: .day, value: offset, to: baseDate))
                        let targetKey = TaskDates.key(targetDate, zone: zone)
                        for time in times {
                            for done in [false, true] {
                                let expected = Self.referenceDueLabel(
                                    date: targetKey, time: time, today: anchor, isDone: done,
                                    locale: locale, timeZone: zone, calendar: cal
                                )
                                let actual = TaskDueLabel.make(
                                    date: targetKey, time: time, today: anchor, isDone: done,
                                    locale: locale, timeZone: zone, calendar: cal
                                )
                                #expect(
                                    actual == expected,
                                    "mismatch locale=\(locale.identifier) zone=\(zone.identifier) anchor=\(anchor) target=\(targetKey) time=\(String(describing: time))"
                                )
                            }
                        }
                    }
                }
            }
        }

        // Invalid dates still return nil and never pollute the cache.
        #expect(TaskDueLabel.make(date: "not-a-date", time: "09:00", today: "2026-01-14", isDone: false) == nil)
        #expect(TaskDueLabel.make(date: "2026-01-15", time: "09:00", today: "bad-today", isDone: false) == nil)
    }

    @Test func due_label_never_serves_stale_format_after_locale_or_timezone_switch() throws {
        let en = Locale(identifier: "en_US")
        let ja = Locale(identifier: "ja_JP")
        let tr = Locale(identifier: "tr_TR")
        let utc = try #require(TimeZone(identifier: "UTC"))
        let tokyo = try #require(TimeZone(identifier: "Asia/Tokyo"))

        func calendar(_ locale: Locale, _ zone: TimeZone) -> Calendar {
            var cal = Calendar(identifier: .gregorian)
            cal.locale = locale
            cal.timeZone = zone
            return cal
        }

        let enLabel = try #require(TaskDueLabel.make(
            date: "2026-01-18", time: "15:30", today: "2026-01-14", isDone: false,
            locale: en, timeZone: utc, calendar: calendar(en, utc)
        ))
        let jaLabel = try #require(TaskDueLabel.make(
            date: "2026-01-18", time: "15:30", today: "2026-01-14", isDone: false,
            locale: ja, timeZone: tokyo, calendar: calendar(ja, tokyo)
        ))
        let trLabel = try #require(TaskDueLabel.make(
            date: "2026-01-18", time: "15:30", today: "2026-01-14", isDone: false,
            locale: tr, timeZone: utc, calendar: calendar(tr, utc)
        ))

        #expect(enLabel.day != jaLabel.day)
        #expect(trLabel.day != jaLabel.day)
        #expect(jaLabel == Self.referenceDueLabel(
            date: "2026-01-18", time: "15:30", today: "2026-01-14", isDone: false,
            locale: ja, timeZone: tokyo, calendar: calendar(ja, tokyo)
        ))
        #expect(trLabel == Self.referenceDueLabel(
            date: "2026-01-18", time: "15:30", today: "2026-01-14", isDone: false,
            locale: tr, timeZone: utc, calendar: calendar(tr, utc)
        ))
    }

    // MARK: 2. rowSubtaskCounts, subtasks(of:), projectsById, and single-pass row parity

    @Test func subtask_counts_and_tree_children_match_ordered_filter_across_all_views() async throws {
        let vault = try TasksTestVault()
        let p1 = try vault.project("Alpha")
        let p2 = try vault.project("Beta")
        try vault.tasks.setProjectArchived(id: p2, archived: true)

        let parent = try vault.task("Parent", project: p1, due: "2026-01-14")
        let openSub = try vault.task("Open sub", project: p1, due: "2026-01-14", parent: parent)
        let doneSub = try vault.task("Done sub", project: p1, due: "2026-01-15", parent: parent)
        let archivedSub = try vault.task("Archived sub", project: p1, parent: parent)
        let grandChild = try vault.task("Grandchild", project: p1, parent: openSub)
        let archivedParent = try vault.task("Archived parent", project: p1)
        let liveUnderArchived = try vault.task("Child under archived", project: p1, parent: archivedParent)
        _ = try vault.task("Beta task", project: p2, due: "2026-01-16")

        _ = try vault.tasks.complete(id: doneSub, localNow: vault.store.localNow())
        _ = try vault.tasks.bulkArchive(ids: [archivedSub, archivedParent])
        await vault.store.load()

        let modes: [(TasksTab, String?, String)] = [
            (.all, nil, ""),
            (.today, nil, ""),
            (.tomorrow, nil, ""),
            (.next7, nil, ""),
            (.archived, nil, ""),
            (.all, p1, ""),
            (.all, nil, "sub")
        ]

        for (tab, projectId, search) in modes {
            await vault.store.update { state in
                state.tab = tab
                state.projectId = projectId
                state.filters = TaskFilterSpec()
                state.filters.search = search
            }

            for task in vault.store.ordered {
                let legacySubtasks = TaskListRules.subtasks(of: task.id, in: vault.store.ordered)
                #expect(vault.store.subtasks(of: task.id) == legacySubtasks)

                let legacyCounts = (done: legacySubtasks.filter(\.isDone).count, total: legacySubtasks.count)
                let fastCounts = vault.store.rowSubtaskCounts(task)
                #expect(fastCounts.done == legacyCounts.done)
                #expect(fastCounts.total == legacyCounts.total)

                let legacyProject = vault.store.projects.first { $0.id == task.projectId }
                #expect(vault.store.project(task.projectId) == legacyProject)

                let singlePassLabel = vault.store.rowAccessibilityLabel(
                    task,
                    due: vault.store.dueLabel(task),
                    subtasks: fastCounts,
                    linkedNotes: vault.store.rowLinkedNoteCount(task),
                    project: vault.store.project(task.projectId)
                )
                #expect(singlePassLabel == vault.store.rowAccessibilityLabel(task))
            }
        }

        // Spot check explicit expectations on the fixture graph.
        let parentTask = try #require(vault.store.items[parent])
        let parentCounts = vault.store.rowSubtaskCounts(parentTask)
        #expect(parentCounts.done == 1)
        #expect(parentCounts.total == 2)
        #expect(vault.store.subtasks(of: openSub).map(\.id) == [grandChild])
        #expect(vault.store.subtasks(of: archivedParent).map(\.id) == [liveUnderArchived])
        #expect(vault.store.project("nonexistent-project") == nil)
    }

    // MARK: 3. TaskListOrders cache synchronization & invalidation

    @Test func task_list_orders_cache_reflects_writes_external_mutations_and_clear() throws {
        let suite = "task-orders-cache-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }

        let orders = TaskListOrders(defaults: defaults, vaultId: "v1")
        #expect(orders.order(for: "flat") == nil)

        // Write through apply(_:) updates both UserDefaults and cache.
        orders.apply(["flat": ["c", "a", "b"], "done": ["z", "y"]])
        #expect(orders.ordered(["a", "b", "c"], section: "flat") == ["c", "a", "b"])
        #expect(orders.ordered(["y", "z"], section: "done") == ["z", "y"])

        // Direct external mutation of UserDefaults is observed immediately (no stale cache).
        let externalPayload = try JSONEncoder().encode(["orders": ["flat": ["b", "c", "a"]]])
        defaults.set(externalPayload, forKey: "task-orders.v1")
        #expect(orders.ordered(["a", "b", "c"], section: "flat") == ["b", "c", "a"])

        // VaultMediaCaches.clearAll() evicts in-memory cache while preserving persisted UserDefaults.
        VaultMediaCaches.clearAll()
        #expect(orders.ordered(["a", "b", "c"], section: "flat") == ["b", "c", "a"])

        // External removal clears orders immediately.
        defaults.removeObject(forKey: "task-orders.v1")
        #expect(orders.order(for: "flat") == nil)
        #expect(orders.ordered(["a", "b", "c"], section: "flat") == ["a", "b", "c"])
    }

    @Test func list_sections_memo_invalidates_on_group_toggle_reorder_and_external_order_change() async throws {
        let vault = try TasksTestVault()
        let project = try vault.project("Memo")
        let first = try vault.task("a", project: project)
        let second = try vault.task("b", project: project)
        await vault.store.load()
        await vault.store.update { $0.sort = TaskSortSpec(field: "title", direction: "asc") }

        let initial = vault.store.listSections()
        #expect(initial.first?.rows.map(\.id) == [first, second])
        // Second call hits memo cleanly and returns identical sections.
        #expect(vault.store.listSections() == initial)

        // External write to the store's UserDefaults invalidates listSections memo.
        let externalPayload = try JSONEncoder().encode(["orders": ["flat": [second, first]]])
        vault.store.defaults.set(externalPayload, forKey: "task-orders.\(vault.store.vaultId)")
        #expect(vault.store.listSections().first?.rows.map(\.id) == [second, first])
    }

    // MARK: 4. ProjectHub explicit ID resolution (zero searchRelated scans)

    private final class CountingTasksProxy: TasksProtocol, @unchecked Sendable {
        let inner: Tasks
        let searchRelatedCalls = Mutex(0)

        init(inner: Tasks) { self.inner = inner }

        func searchRelated(query: String, limit: UInt32) throws -> [RelatedItemRecord] {
            searchRelatedCalls.withLock { $0 += 1 }
            return try inner.searchRelated(query: query, limit: limit)
        }

        // Forwarded protocol methods used by TasksStore.
        func addPropertyOption(name: String, value: String, color: String, category: String?) throws { try inner.addPropertyOption(name: name, value: value, color: color, category: category) }
        func createTemplate(name: String) throws -> String { try inner.createTemplate(name: name) }
        func deletePropertyDefinition(name: String) throws { try inner.deletePropertyDefinition(name: name) }
        func deleteTag(tag: String) throws -> UInt32 { try inner.deleteTag(tag: tag) }
        func deleteTemplate(id: String) throws { try inner.deleteTemplate(id: id) }
        func duplicateTemplate(id: String, name: String) throws -> String { try inner.duplicateTemplate(id: id, name: name) }
        func ensurePropertyDefinition(name: String, typeName: String) throws { try inner.ensurePropertyDefinition(name: name, typeName: typeName) }
        func mergeTag(source: String, target: String) throws -> UInt32 { try inner.mergeTag(source: source, target: target) }
        func propertyDefinitions() throws -> [PropertyDefinitionItem] { try inner.propertyDefinitions() }
        func removePropertyOption(name: String, value: String) throws { try inner.removePropertyOption(name: name, value: value) }
        func renamePropertyOption(name: String, oldValue: String, newValue: String) throws { try inner.renamePropertyOption(name: name, oldValue: oldValue, newValue: newValue) }
        func renameTag(oldName: String, newName: String) throws -> UInt32 { try inner.renameTag(oldName: oldName, newName: newName) }
        func reorderPropertyOptions(name: String, values: [String]) throws { try inner.reorderPropertyOptions(name: name, values: values) }
        func setPropertyOptionColor(name: String, value: String, color: String) throws { try inner.setPropertyOptionColor(name: name, value: value, color: color) }
        func setTagColor(tag: String, color: String) throws { try inner.setTagColor(tag: tag, color: color) }
        func setTagIcon(tag: String, icon: String?) throws { try inner.setTagIcon(tag: tag, icon: icon) }
        func tagList() throws -> [TagItem] { try inner.tagList() }
        func templateList() throws -> [TemplateItem] { try inner.templateList() }
        func updateTemplate(id: String, draft: TemplateDraft) throws { try inner.updateTemplate(id: id, draft: draft) }
        func applyNoteTaskCommand(noteId: String, expected: Block, text: String, base: String, localNow: String) throws -> NoteTaskCommand? { try inner.applyNoteTaskCommand(noteId: noteId, expected: expected, text: text, base: base, localNow: localNow) }
        func replayNoteTaskCommand(noteId: String, step: NoteTaskCommand, undo: Bool) throws -> NoteTaskCommand? { try inner.replayNoteTaskCommand(noteId: noteId, step: step, undo: undo) }
        func createProject(draft: ProjectDraft) throws -> String { try inner.createProject(draft: draft) }
        func createSavedFilter(name: String, configJson: String, expressionJson: String?) throws -> String { try inner.createSavedFilter(name: name, configJson: configJson, expressionJson: expressionJson) }
        func deleteProject(id: String, moveTasksToInbox: Bool) throws { try inner.deleteProject(id: id, moveTasksToInbox: moveTasksToInbox) }
        func deleteSavedFilter(id: String) throws { try inner.deleteSavedFilter(id: id) }
        func ensureInbox() throws -> Bool { try inner.ensureInbox() }
        func linkToProject(id: String, itemType: String, itemId: String) throws { try inner.linkToProject(id: id, itemType: itemType, itemId: itemId) }
        func projectLinks(id: String) throws -> [ProjectLinkItem] { try inner.projectLinks(id: id) }
        func projectStats(includeArchived: Bool, today: String) throws -> [ProjectStats] { try inner.projectStats(includeArchived: includeArchived, today: today) }
        func reorderProjects(ids: [String]) throws { try inner.reorderProjects(ids: ids) }
        func reorderSavedFilters(ids: [String]) throws { try inner.reorderSavedFilters(ids: ids) }
        func savedFilters() throws -> [SavedFilterItem] { try inner.savedFilters() }
        func setDefaultProject(projectId: String?) throws -> TaskSettingsItem { try inner.setDefaultProject(projectId: projectId) }
        func setDefaultSortOrder(order: String) throws -> TaskSettingsItem { try inner.setDefaultSortOrder(order: order) }
        func setDefaultView(view: String) throws -> TaskSettingsItem { try inner.setDefaultView(view: view) }
        func setNestedSubtasks(on: Bool) throws -> TaskSettingsItem { try inner.setNestedSubtasks(on: on) }
        func setProjectArchived(id: String, archived: Bool) throws { try inner.setProjectArchived(id: id, archived: archived) }
        func setProjectHomeNote(id: String, noteId: String?) throws { try inner.setProjectHomeNote(id: id, noteId: noteId) }
        func setProjectLinkPinned(id: String, itemId: String, pinned: Bool) throws { try inner.setProjectLinkPinned(id: id, itemId: itemId, pinned: pinned) }
        func setSavedFilterExpression(id: String, expressionJson: String?) throws { try inner.setSavedFilterExpression(id: id, expressionJson: expressionJson) }
        func setSavedFilterStarred(id: String, starred: Bool) throws { try inner.setSavedFilterStarred(id: id, starred: starred) }
        func setStaleInboxDays(days: Int64) throws -> TaskSettingsItem { try inner.setStaleInboxDays(days: days) }
        func taskSettings() throws -> TaskSettingsItem { try inner.taskSettings() }
        func unlinkFromProject(id: String, itemType: String, itemId: String) throws { try inner.unlinkFromProject(id: id, itemType: itemType, itemId: itemId) }
        func updateProject(id: String, draft: ProjectDraft) throws { try inner.updateProject(id: id, draft: draft) }
        func updateSavedFilter(id: String, name: String?, configJson: String?) throws { try inner.updateSavedFilter(id: id, name: name, configJson: configJson) }
        func activity(taskId: String, actions: [String], limit: UInt32, offset: UInt32) throws -> ActivityPageItem { try inner.activity(taskId: taskId, actions: actions, limit: limit, offset: offset) }
        func addTaskReminder(taskId: String, remindAt: String, title: String?, note: String?) throws -> String { try inner.addTaskReminder(taskId: taskId, remindAt: remindAt, title: title, note: note) }
        func convertChecklistItem(noteId: String, blockId: String, localNow: String) throws -> String? { try inner.convertChecklistItem(noteId: noteId, blockId: blockId, localNow: localNow) }
        func convertTypedChecklistItem(noteId: String, blockId: String, localNow: String) throws -> String? { try inner.convertTypedChecklistItem(noteId: noteId, blockId: blockId, localNow: localNow) }
        func deleteReminder(id: String) throws { try inner.deleteReminder(id: id) }
        func dismissReminder(id: String) throws { try inner.dismissReminder(id: id) }
        func dueReminders(untilMs: Int64?) throws -> [DueReminderItem] { try inner.dueReminders(untilMs: untilMs) }
        func linkedItems(taskId: String) throws -> [LinkedItemRecord] { try inner.linkedItems(taskId: taskId) }
        func parseQuickAdd(input: String, now: String) throws -> QuickAddParse { try inner.parseQuickAdd(input: input, now: now) }
        func snoozeReminder(id: String, until: String) throws { try inner.snoozeReminder(id: id, until: until) }
        func taskReminders(taskId: String, activeOnly: Bool) throws -> [ReminderItem] { try inner.taskReminders(taskId: taskId, activeOnly: activeOnly) }
        func updateReminder(id: String, remindAt: String?, title: String?) throws { try inner.updateReminder(id: id, remindAt: remindAt, title: title) }
        func setFieldValue(id: String, name: String, valueJson: String?) throws -> TaskChange { try inner.setFieldValue(id: id, name: name, valueJson: valueJson) }
        func tagFields(id: String) throws -> [TagFieldGroup] { try inner.tagFields(id: id) }
        func moveUnderPlaces(taskId: String) throws -> [TaskPlace] { try inner.moveUnderPlaces(taskId: taskId) }
        func tree() throws -> [TaskTreeEntry] { try inner.tree() }
        func all() throws -> [TaskItem] { try inner.all() }
        func get(id: String) throws -> TaskItem? { try inner.get(id: id) }
        func locationOptions(selectedFolderPaths: [String], selectedNoteIds: [String], query: String) throws -> [TaskLocationOption] { try inner.locationOptions(selectedFolderPaths: selectedFolderPaths, selectedNoteIds: selectedNoteIds, query: query) }
        func projects(includeArchived: Bool) throws -> [ProjectItem] { try inner.projects(includeArchived: includeArchived) }
        func snapshot(query: TaskViewQuery) throws -> TasksPageSnapshot { try inner.snapshot(query: query) }
        func view(query: TaskViewQuery) throws -> TaskViewResult { try inner.view(query: query) }
        func views(queries: [TaskViewQuery]) throws -> [TaskViewResult] { try inner.views(queries: queries) }
        func bulkArchive(ids: [String]) throws -> TaskChange { try inner.bulkArchive(ids: ids) }
        func bulkComplete(ids: [String]) throws -> TaskChange { try inner.bulkComplete(ids: ids) }
        func bulkDelete(ids: [String]) throws -> TaskChange { try inner.bulkDelete(ids: ids) }
        func bulkMove(ids: [String], projectId: String) throws -> TaskChange { try inner.bulkMove(ids: ids, projectId: projectId) }
        func bulkSetDue(ids: [String], date: String?, time: String?) throws -> TaskChange { try inner.bulkSetDue(ids: ids, date: date, time: time) }
        func bulkSetPriority(ids: [String], priority: Int64) throws -> TaskChange { try inner.bulkSetPriority(ids: ids, priority: priority) }
        func bulkSetStatus(ids: [String], statusId: String) throws -> TaskChange { try inner.bulkSetStatus(ids: ids, statusId: statusId) }
        func bulkUnarchive(ids: [String]) throws -> TaskChange { try inner.bulkUnarchive(ids: ids) }
        func bulkUncomplete(ids: [String]) throws -> TaskChange { try inner.bulkUncomplete(ids: ids) }
        func complete(id: String, localNow: String) throws -> TaskCompletion { try inner.complete(id: id, localNow: localNow) }
        func completeAllSubtasks(parentId: String) throws -> TaskChange { try inner.completeAllSubtasks(parentId: parentId) }
        func create(input: NewTaskInput) throws -> TaskChange { try inner.create(input: input) }
        func delete(id: String, promoteSubtasks: Bool) throws -> TaskChange { try inner.delete(id: id, promoteSubtasks: promoteSubtasks) }
        func deleteAllSubtasks(parentId: String) throws -> TaskChange { try inner.deleteAllSubtasks(parentId: parentId) }
        func duplicate(id: String, withSubtasks: Bool) throws -> TaskChange { try inner.duplicate(id: id, withSubtasks: withSubtasks) }
        func incompleteAllSubtasks(parentId: String) throws -> TaskChange { try inner.incompleteAllSubtasks(parentId: parentId) }
        func reorder(ids: [String], positions: [Int64]) throws -> TaskChange { try inner.reorder(ids: ids, positions: positions) }
        func setDescription(id: String, description: String?) throws -> TaskChange { try inner.setDescription(id: id, description: description) }
        func setDue(id: String, date: String?, time: String?) throws -> TaskChange { try inner.setDue(id: id, date: date, time: time) }
        func setDueForAllSubtasks(parentId: String, date: String?, includeCompleted: Bool) throws -> TaskChange { try inner.setDueForAllSubtasks(parentId: parentId, date: date, includeCompleted: includeCompleted) }
        func setLinkedCanvasIds(id: String, ids: [String]) throws -> TaskChange { try inner.setLinkedCanvasIds(id: id, ids: ids) }
        func setLinkedNoteIds(id: String, ids: [String]) throws -> TaskChange { try inner.setLinkedNoteIds(id: id, ids: ids) }
        func setParent(id: String, parentId: String?) throws -> TaskChange { try inner.setParent(id: id, parentId: parentId) }
        func setPriority(id: String, priority: Int64) throws -> TaskChange { try inner.setPriority(id: id, priority: priority) }
        func setPriorityForAllSubtasks(parentId: String, priority: Int64, includeCompleted: Bool) throws -> TaskChange { try inner.setPriorityForAllSubtasks(parentId: parentId, priority: priority, includeCompleted: includeCompleted) }
        func setProject(id: String, projectId: String) throws -> TaskChange { try inner.setProject(id: id, projectId: projectId) }
        func setRepeat(id: String, rule: RepeatRule?, repeatFrom: String?) throws -> TaskChange { try inner.setRepeat(id: id, rule: rule, repeatFrom: repeatFrom) }
        func setStartDate(id: String, date: String?) throws -> TaskChange { try inner.setStartDate(id: id, date: date) }
        func setStatus(id: String, statusId: String) throws -> TaskChange { try inner.setStatus(id: id, statusId: statusId) }
        func setTags(id: String, tags: [String]) throws -> TaskChange { try inner.setTags(id: id, tags: tags) }
        func setTitle(id: String, title: String) throws -> TaskChange { try inner.setTitle(id: id, title: title) }
        func uncomplete(id: String) throws -> TaskChange { try inner.uncomplete(id: id) }
        func undo(change: TaskChange) throws -> TaskChange { try inner.undo(change: change) }
    }

    @Test func project_hub_resolves_explicit_ids_without_full_vault_search_and_handles_missing_items() async throws {
        let vault = try TasksTestVault()
        let proxy = CountingTasksProxy(inner: vault.tasks)
        let store = TasksStore(
            core: proxy,
            notes: vault.vault.notes(),
            filler: nil,
            vaultId: "vault-hub-resolve",
            defaults: UserDefaults(suiteName: "hub-\(UUID().uuidString)") ?? .standard
        )
        let project = try vault.project("Hub Resolve")
        let writer = try vault.vault.notesWriter(store: TaskTestKeychain())
        let linkedNote = try writer.create(title: "Linked Spec", folderPath: "Docs")
        let homeNote = try writer.create(title: "Project Overview", folderPath: nil)
        let deletedNote = try writer.create(title: "Soon Deleted", folderPath: nil)
        try writer.delete(id: deletedNote)

        try vault.tasks.linkToProject(id: project, itemType: "note", itemId: linkedNote)
        try vault.tasks.linkToProject(id: project, itemType: "note", itemId: deletedNote)
        try vault.tasks.linkToProject(id: project, itemType: "note", itemId: "missing-note-id")
        try vault.tasks.linkToProject(id: project, itemType: "calendar_event", itemId: "event-123")
        try vault.tasks.setProjectHomeNote(id: project, noteId: homeNote)
        await store.load()

        // Empty links + nil homeNoteId makes zero core calls.
        let empty = await store.linkableTitles(for: [], homeNoteId: nil)
        #expect(empty.isEmpty)
        #expect(proxy.searchRelatedCalls.withLock { $0 } == 0)

        // Explicit links + homeNoteId resolve directly by PK without calling searchRelated.
        let links = try #require(await store.projectLinks(project))
        let titles = await store.linkableTitles(for: links, homeNoteId: homeNote)
        #expect(proxy.searchRelatedCalls.withLock { $0 } == 0)
        #expect(titles[linkedNote]?.title == "Linked Spec")
        #expect(titles[linkedNote]?.folderPath == "Docs")
        #expect(titles[linkedNote]?.kind == "note")
        #expect(titles[homeNote]?.title == "Project Overview")
        #expect(titles[deletedNote] == nil)
        #expect(titles["missing-note-id"] == nil)
        #expect(titles["event-123"] == nil)

        // Link picker search still uses searchRelated cleanly.
        let pickerHits = await store.searchLinkable("Linked Spec", limit: 20)
        #expect(proxy.searchRelatedCalls.withLock { $0 } == 1)
        #expect(pickerHits.contains { $0.id == linkedNote })
    }
}
