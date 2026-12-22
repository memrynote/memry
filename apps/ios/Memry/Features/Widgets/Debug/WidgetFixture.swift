#if DEBUG
import Foundation
import MemryCore
import UIKit

// #4921. The seeded vault every widget proof reads. `-MEMRY_WIDGET_FIXTURE YES`
// on a fresh install does what a user does: it chooses the local vault on the
// start screen and, when that vault opens, fills it once through the core's own
// writes. Release builds compile none of this. Every title starts with
// `Fixture` so a test can match it, and dates are relative to the day of the
// first launch: a later launch adds nothing and moves nothing. A vault the
// fixture did not create is never written to.

enum WidgetFixture {
    /// The launch argument's key: `-MEMRY_WIDGET_FIXTURE YES`.
    static var isRequested: Bool { UserDefaults.standard.bool(forKey: "MEMRY_WIDGET_FIXTURE") }

    /// The vault the fixture created: the only one it ever fills.
    static let createdKey = "widgetFixture.createdVault"
    /// The vault the fixture filled, so a second launch adds nothing.
    static let seededKey = "widgetFixture.seededVault"

    /// `-MEMRY_WIDGET_FIXTURE_OFF "tasks content"`: the module switches
    /// (`AppFeature` raw values) and the content switch (`content`) a test
    /// turns off. Every fixture launch sets all of them, so a launch without
    /// the argument turns everything back on.
    static let offKey = "MEMRY_WIDGET_FIXTURE_OFF"

    /// Applies `offKey` to this device's settings.
    @MainActor
    static func applySwitches(defaults: UserDefaults = .standard, local: LocalSettings = .shared) {
        let off = Set((defaults.string(forKey: offKey) ?? "").split(separator: " ").map(String.init))
        for feature in AppFeature.allCases where SettingsFeatureGates.isShipped(feature) {
            local.set(feature, on: !off.contains(feature.rawValue))
        }
        local.widgetContent = !off.contains("content")
    }

    /// The start screen's "on this iPhone" choice, made for the test. Called
    /// only from the signed-out entry route, so a signed-in simulator never
    /// gets a local vault from the fixture.
    static func chooseLocalVault() {
        guard isRequested else { return }
        createVault(defaults: .standard)
    }

    /// Creates the local vault and records it as the fixture's own. A device
    /// that already has a local vault keeps it as it is: it may hold someone's
    /// notes, so the fixture neither fills it nor marks it as its own.
    static func createVault(defaults: UserDefaults) {
        let store = LocalVaultStore(defaults: defaults)
        guard store.id == nil else { return }
        defaults.set(true, forKey: "onboarding.welcomeSeen")
        defaults.set(store.create(), forKey: createdKey)
    }

    /// Whether the fixture fills `vaultId`: the vault it created, and once.
    static func fills(_ vaultId: String, defaults: UserDefaults) -> Bool {
        defaults.string(forKey: createdKey) == vaultId && defaults.string(forKey: seededKey) != vaultId
    }

    /// Fills `vault` when the fixture created it and has not filled it yet.
    /// The vault is marked filled before the writes, so a seed that fails part
    /// way is logged and never runs again: a later launch would add a second
    /// copy of what the first one wrote. A fresh install starts over.
    static func seedOnce(_ vault: Vault, store: any SecureStore, executor: CoreExecutor) async throws {
        let id = vault.id()
        guard fills(id, defaults: .standard) else { return }
        UserDefaults.standard.set(id, forKey: seededKey)
        let directory = InboxFiles.vaultDirectory(id)
        let seed = Seed(vault: vault, store: store, today: Date(), vaultDirectory: directory)
        do {
            try await executor.run { try seed.run() }
        } catch {
            Log.core.error("the widget fixture seed failed part way", .code(ErrorMapping.userFacing(error).code))
            throw error
        }
        Log.core.notice("seeded the widget fixture vault")
    }
}

/// Opens the local vault, then seeds it before any screen reads it.
struct WidgetFixtureOpener: VaultOpening {
    let inner: any VaultOpening
    let secureStore: any SecureStore
    let executor: CoreExecutor

    func open(_ vaultId: String) async throws -> Vault {
        let vault = try await inner.open(vaultId)
        await WidgetFixture.applySwitches()
        try await WidgetFixture.seedOnce(vault, store: secureStore, executor: executor)
        return vault
    }
}

/// The writes, in the order a user would make them.
private struct Seed {
    let vault: Vault
    let store: any SecureStore
    let today: Date
    let vaultDirectory: URL?

    private var todayKey: String { TaskDates.key(today) }

    private func day(_ offset: Int) -> String { CalendarDates.addDays(todayKey, offset) }

    func run() throws {
        try tasks()
        try events()
        try journal()
        try notes()
        try inbox()
    }

    // MARK: Tasks

    /// Overdue, due today at four priorities (one done, one with open subtasks,
    /// one repeating), tomorrow and next week, in two projects, and a saved
    /// filter for the high priorities.
    private func tasks() throws {
        let tasks = try vault.tasks(store: store)
        let work = try tasks.createProject(draft: project("Fixture Work", color: "#e07888"))
        let home = try tasks.createProject(draft: project("Fixture Home"))
        let localNow = TaskDates.localInstant(today)

        func add(_ title: String, _ project: String, due: String, priority: Int64 = 0,
                 parent: String? = nil, repeat rule: RepeatRule? = nil) throws -> String {
            let input = NewTaskInput(
                title: title, projectId: project, statusId: nil, parentId: parent, priority: priority,
                description: nil, dueDate: due, dueTime: nil, startDate: nil, repeat: rule,
                repeatFrom: rule == nil ? nil : "due", tags: [], linkedNoteIds: [], linkedCanvasIds: [],
                sourceNoteId: nil, position: nil
            )
            guard let id = try tasks.create(input: input).created.first else { throw FixtureError.noId(title) }
            return id
        }

        _ = try add("Fixture overdue report", work, due: day(-2), priority: 3)
        _ = try add("Fixture urgent call", work, due: todayKey, priority: 4)
        _ = try add("Fixture review draft", home, due: todayKey, priority: 2)
        _ = try add("Fixture water plants", home, due: todayKey, priority: 1, repeat: Self.daily)
        let calendarTask = try add("Fixture stretch", home, due: day(1), repeat: Self.daily)
        _ = try tasks.setDue(id: calendarTask, date: day(1), time: "09:00")
        let done = try add("Fixture done today", home, due: todayKey)
        _ = try tasks.complete(id: done, localNow: localNow)
        let trip = try add("Fixture plan trip", work, due: todayKey, priority: 2)
        _ = try add("Fixture book flight", work, due: todayKey, parent: trip)
        _ = try add("Fixture pack bag", work, due: todayKey, parent: trip)
        _ = try add("Fixture tomorrow errand", home, due: day(1), priority: 1)
        _ = try add("Fixture next week review", work, due: day(7), priority: 2)

        var filters = TaskFilterSpec()
        filters.priorities = ["urgent", "high"]
        let config = SavedFilterConfig(filters: filters, sort: nil, starred: false).json
        _ = try tasks.createSavedFilter(name: "Fixture High Priority", configJson: config, expressionJson: nil)
    }

    private func project(_ name: String, color: String? = nil) -> ProjectDraft {
        ProjectDraft(name: name, description: nil, color: color, icon: nil, statuses: nil)
    }

    private static let daily = RepeatRule(
        frequency: "daily", interval: 1, daysOfWeek: nil, monthlyType: nil, dayOfMonth: nil,
        weekOfMonth: nil, dayOfWeekForMonth: nil, endType: "never", endDate: nil, endCount: nil,
        completedCount: 0, createdAt: nil
    )

    // MARK: Calendar

    /// Timed and all-day events today and tomorrow.
    private func events() throws {
        let calendar = try vault.calendar(store: store)
        func timed(_ title: String, _ key: String, hour: Int, minutes: Int) throws {
            let start = CalendarDates.start(of: key).addingTimeInterval(TimeInterval(hour * 3600))
            let end = start.addingTimeInterval(TimeInterval(minutes * 60))
            _ = try calendar.createEvent(draft: draft(title, start: start, end: end, allDay: false))
        }
        func allDay(_ title: String, _ key: String) throws {
            let start = CalendarDates.start(of: key)
            let end = CalendarDates.start(of: CalendarDates.addDays(key, 1))
            _ = try calendar.createEvent(draft: draft(title, start: start, end: end, allDay: true))
        }
        try timed("Fixture standup", todayKey, hour: 9, minutes: 30)
        try timed("Fixture design review", todayKey, hour: 15, minutes: 60)
        try allDay("Fixture offsite", todayKey)
        try timed("Fixture dentist", day(1), hour: 11, minutes: 45)
        try allDay("Fixture holiday", day(1))
    }

    private func draft(_ title: String, start: Date, end: Date, allDay: Bool) -> CalendarEventDraft {
        CalendarEventDraft(
            title: title, description: nil, location: nil, startAt: CalendarDates.iso(start),
            endAt: CalendarDates.iso(end), timezone: TimeZone.current.identifier, isAllDay: allDay,
            targetCalendarId: nil, color: nil
        )
    }

    // MARK: Journal

    private func journal() throws {
        let journal = try vault.journal(store: store)
        let days = [(-1, "Fixture journal yesterday: a quiet day."), (0, "Fixture journal today: widgets.")]
        for (offset, text) in days {
            let edit = BlockEdit.insertParagraph(afterBlockId: nil, text: text, newBlockId: Self.newBlockId())
            _ = try journal.editDay(date: day(offset), edit: edit)
        }
    }

    // MARK: Notes

    /// Six notes in two folders, two of them favorites.
    private func notes() throws {
        let writer = try vault.notesWriter(store: store)
        let folders = ["Fixture Projects", "Fixture Personal"]
        let titles = [
            ["Fixture roadmap", "Fixture meeting notes", "Fixture launch checklist"],
            ["Fixture reading list", "Fixture recipes", "Fixture travel ideas"]
        ]
        let favorites: Set = ["Fixture roadmap", "Fixture reading list"]
        for (folder, titles) in zip(folders, titles) {
            try writer.createFolder(path: folder, icon: nil)
            for title in titles {
                let id = try writer.create(title: title, folderPath: folder)
                let body = title == "Fixture roadmap"
                    ? "\(title) body: [[Fixture launch checklist|Launch notes]] and review."
                    : "\(title) body: the first lines a widget shows."
                let blockId = Self.newBlockId()
                let dateOnly = title == "Fixture meeting notes"
                let edit = BlockEdit.insertParagraph(afterBlockId: nil, text: dateOnly ? "@" : body, newBlockId: blockId)
                _ = try writer.editBlock(noteId: id, edit: edit)
                if dateOnly {
                    _ = try writer.editBlock(noteId: id, edit: .insertInline(
                        blockId: blockId, start: 0, end: 1, kind: "dateMention", text: "",
                        attrs: ["dateISO": "2099-07-15T12:00:00.000Z", "dateFormat": "full", "hasTime": "false"]
                    ))
                }
                if title == "Fixture roadmap" {
                    try writer.setTags(id: id, tags: ["planning", "work"])
                }
                if favorites.contains(title) { _ = try writer.toggleBookmark(itemType: "note", itemId: id) }
            }
        }
    }

    // MARK: Inbox

    /// A text, a link and an image capture.
    private func inbox() throws {
        let inbox = try vault.inbox(store: store)
        _ = try inbox.captureText(
            content: "Fixture inbox text: call the plumber.", title: "Fixture inbox text",
            captureSource: nil, force: true
        )
        let link = try inbox.captureLink(url: "https://example.com/fixture", captureSource: nil, force: true).item
        _ = try inbox.completeLink(
            id: link.id, title: "Fixture inbox link", description: nil,
            metadataJson: #"{"url":"https://example.com/fixture","fetchStatus":"complete"}"#
        )
        try image(inbox)
    }

    /// Stored where `InboxStore.captureFile` stores one, then captured.
    private func image(_ inbox: Inbox) throws {
        guard let vaultDirectory else { throw FixtureError.noVaultDirectory }
        let id = inbox.newId()
        let size = CGSize(width: 64, height: 64)
        let png = UIGraphicsImageRenderer(size: size).pngData { context in
            UIColor.systemTeal.setFill()
            context.fill(CGRect(origin: .zero, size: size))
        }
        let relative = "attachments/inbox/\(id)/fixture-photo.png"
        let url = vaultDirectory.appendingPathComponent(relative)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try png.write(to: url, options: .atomic)
        let metadata = #"{"mimeType":"image/png","width":64,"height":64,"format":"png","hasExif":false}"#
        _ = try inbox.captureFile(
            id: id, mimeType: "image/png", filename: "Fixture photo.png", size: UInt64(png.count),
            attachmentPath: relative, thumbnailPath: nil, metadataJson: metadata, captureSource: nil
        )
    }

    private static func newBlockId() -> String { UUID().uuidString.lowercased() }
}

private enum FixtureError: Error {
    case noId(String)
    case noVaultDirectory
}
#endif
