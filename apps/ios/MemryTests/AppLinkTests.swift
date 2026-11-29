import Foundation
import MemryCore
import Testing

@testable import Memry

// #4919: `memry://` parser/builder grammar, guarded routing, TasksRouter tab
// and saved-filter requests, and DeepLinkTelemetry host mapping.

@Suite("AppLink parser and builder")
struct AppLinkParsingTests {
    private struct Case {
        let raw: String
        let expected: AppLink
        let built: String
        init(_ raw: String, _ destination: AppLink.Destination, _ built: String? = nil) {
            self.raw = raw
            self.expected = AppLink(destination: destination)
            self.built = built ?? raw
        }
    }

    private static let supportedCases: [Case] = [
        Case("memry://task/t-1", .task(id: "t-1")),
        Case("memry://project/p-1", .project(id: "p-1")),
        Case("memry://note/n-1", .note(id: "n-1")),
        Case("memry://journal/2026-09-24", .journalDay(date: "2026-09-24")),
        Case("memry://journal/today", .journalToday),
        Case("memry://journal", .journalToday, "memry://journal/today"),
        Case("memry://inbox/i-1", .inboxItem(id: "i-1")),
        Case("memry://inbox", .inbox),
        Case("memry://calendar?date=2026-09-24&event=event:abc", .calendar(date: "2026-09-24", event: "event:abc")),
        Case(
            "memry://calendar/event/ev-42?date=2026-09-24",
            .calendar(date: "2026-09-24", event: "ev-42"),
            "memry://calendar?date=2026-09-24&event=ev-42"
        ),
        Case("memry://calendar", .calendar(date: nil, event: nil)),
        Case("memry://tasks", .tasks(.current)),
        Case("memry://tasks?tab=today", .tasks(.tab(.today))),
        Case("memry://tasks?tab=tomorrow", .tasks(.tab(.tomorrow))),
        Case("memry://tasks?tab=next7", .tasks(.tab(.next7))),
        Case("memry://tasks?tab=all", .tasks(.tab(.all))),
        Case("memry://tasks?filter=flt-1", .tasks(.filter(id: "flt-1"))),
        Case("memry://notes", .notes),
        Case("memry://search", .search),
        Case("memry://capture", .capture(kind: nil)),
        Case("memry://capture?kind=inbox", .capture(kind: .inbox)),
        Case("memry://capture?kind=task", .capture(kind: .task)),
        Case("memry://capture?kind=note", .capture(kind: .note)),
        Case("memry://capture?kind=journal", .capture(kind: .journal)),
        Case("memry://new/task", .newTask),
        Case("memry://new/note", .newNote)
    ]

    @Test func parses_and_round_trips_every_supported_link() throws {
        for entry in Self.supportedCases {
            let url = try #require(URL(string: entry.raw))
            let parsed = try #require(AppLink(url: url), "expected \(entry.raw) to parse")
            #expect(parsed == entry.expected, "mismatch for \(entry.raw)")
            #expect(parsed.url.absoluteString == entry.built, "built URL mismatch for \(entry.raw)")
            #expect(AppLink(url: parsed.url) == entry.expected, "round-trip failed for \(entry.raw)")
        }
    }

    @Test func percent_encodes_and_decodes_ids_with_reserved_characters() throws {
        let trickyId = "a/b?c#d%20e f+g&h=i"
        let link = AppLink(destination: .task(id: trickyId), vaultId: "v/1&2=3")
        #expect(AppLink(url: link.url) == link)

        let filterLink = AppLink(destination: .tasks(.filter(id: trickyId)), vaultId: "v-1")
        #expect(AppLink(url: filterLink.url) == filterLink)

        let calendarDesktop = try #require(URL(string: "memry://calendar/event/ev%2F1%20two?date=2026-09-24&vault=v1"))
        let parsed = try #require(AppLink(url: calendarDesktop))
        #expect(parsed == AppLink(destination: .calendar(date: "2026-09-24", event: "ev/1 two"), vaultId: "v1"))
        #expect(CalendarLink(url: parsed.url) == CalendarLink(date: "2026-09-24", event: "ev/1 two"))
    }

    @Test func accepts_vault_and_ignores_fragments_label_and_unknown_query_items() throws {
        let noteURL = try #require(URL(string: "memry://note/n-9?label=Meeting%20Notes&vault=vault-a&extra=1#Heading"))
        let note = try #require(AppLink(url: noteURL))
        #expect(note == AppLink(destination: .note(id: "n-9"), vaultId: "vault-a"))

        let blockURL = try #require(URL(string: "memry://note/n-9#^b3"))
        #expect(AppLink(url: blockURL) == AppLink(destination: .note(id: "n-9")))

        let tasksURL = try #require(URL(string: "memry://tasks?tab=today&vault=vault-b&foo=bar"))
        #expect(AppLink(url: tasksURL) == AppLink(destination: .tasks(.tab(.today)), vaultId: "vault-b"))

        let badCalendarDate = try #require(URL(string: "memry://calendar?date=bad&event=ev1"))
        #expect(AppLink(url: badCalendarDate) == AppLink(destination: .calendar(date: nil, event: "ev1")))
    }

    @Test func rejects_urls_outside_the_table_and_oversized_inputs() throws {
        let rejected = [
            "https://memrynote.com/task/1",
            "memry://bogus/1",
            "memry://task",
            "memry://task/",
            "memry://task/a/b",
            "memry://project",
            "memry://note",
            "memry://journal/not-a-date",
            "memry://journal/2026-02-30",
            "memry://journal/2026-09-24/extra",
            "memry://inbox/a/b",
            "memry://calendar/other/1",
            "memry://calendar/event",
            "memry://calendar/event/",
            "memry://tasks/extra",
            "memry://tasks?tab=archived",
            "memry://tasks?tab=bogus",
            "memry://tasks?filter=",
            "memry://tasks?tab=today&filter=f1",
            "memry://notes/n1",
            "memry://search/q",
            "memry://capture?kind=bogus",
            "memry://capture/extra",
            "memry://new",
            "memry://new/project",
            "memry://new/task/extra",
            "memry://task/%FF"
        ]

        for raw in rejected {
            let url = try #require(URL(string: raw))
            #expect(AppLink(url: url) == nil, "expected \(raw) to be rejected")
        }

        let oversized = try #require(
            URL(string: "memry://task/" + String(repeating: "a", count: AppLink.maxURLLength))
        )
        #expect(AppLink(url: oversized) == nil, "oversized URL must be rejected before parsing")
    }
}

@MainActor
@Suite("AppLink routing and guards")
struct AppLinkRoutingTests {
    private struct Fixture {
        let shell: AppLinkShell
        let tasks: TasksRouter
        let journal: JournalRouter
        let notes: NotesLinks
        let inbox: InboxRouter
        let calendar: CalendarLinks
    }

    private func makeFixture(
        openVault: String = "vault-1",
        shown: Set<VaultTab> = [.home, .notes, .inbox, .tasks, .journal, .calendar, .more],
        today: @escaping () -> String = { "2099-06-15" },
        canCapture: Bool = true,
        canCreateNote: Bool = true,
        onSearch: @escaping () -> Void = {},
        onCapture: @escaping (CaptureKind?) -> Void = { _ in },
        onNewNote: @escaping () -> Void = {},
        onPrepare: @escaping (AppLink.Destination) -> Void = { _ in }
    ) -> Fixture {
        let tasks = TasksRouter()
        let journal = JournalRouter(today: today())
        let notes = NotesLinks()
        let inbox = InboxRouter()
        let calendar = CalendarLinks()
        let shell = AppLinkShell(
            openVault: openVault,
            isShown: { shown.contains($0) },
            today: today,
            tasks: tasks,
            journal: journal,
            notes: notes,
            inbox: inbox,
            calendar: calendar,
            canCapture: canCapture,
            canCreateNote: canCreateNote,
            openSearch: onSearch,
            openCapture: onCapture,
            newNote: onNewNote,
            prepareForNavigation: onPrepare
        )
        return Fixture(shell: shell, tasks: tasks, journal: journal, notes: notes, inbox: inbox, calendar: calendar)
    }

    @Test func routes_every_destination_to_its_owner() {
        var searchOpened = 0
        var capturedKinds: [CaptureKind?] = []
        var newNotes = 0
        let fixture = makeFixture(
            today: { "2099-06-15" },
            onSearch: { searchOpened += 1 },
            onCapture: { capturedKinds.append($0) },
            onNewNote: { newNotes += 1 }
        )

        #expect(AppLink(destination: .task(id: "t1")).open(in: fixture.shell) == nil)
        #expect(fixture.tasks.selectedTab == .tasks && fixture.tasks.path == [.task("t1")])

        #expect(AppLink(destination: .project(id: "p1")).open(in: fixture.shell) == nil)
        #expect(fixture.tasks.selectedTab == .tasks && fixture.tasks.path == [.project("p1")])

        #expect(AppLink(destination: .note(id: "n1")).open(in: fixture.shell) == nil)
        #expect(fixture.tasks.selectedTab == .notes && fixture.notes.take() == "n1")

        #expect(AppLink(destination: .notes).open(in: fixture.shell) == nil)
        #expect(fixture.tasks.selectedTab == .notes && fixture.notes.takePopToRoot())

        #expect(AppLink(destination: .journalDay(date: "2099-03-02")).open(in: fixture.shell) == nil)
        #expect(fixture.tasks.selectedTab == .journal && fixture.journal.shownDay == "2099-03-02")

        #expect(AppLink(destination: .inboxItem(id: "i1")).open(in: fixture.shell) == nil)
        #expect(fixture.tasks.selectedTab == .inbox && fixture.inbox.path == [.item("i1")])

        #expect(AppLink(destination: .inbox).open(in: fixture.shell) == nil)
        #expect(fixture.tasks.selectedTab == .inbox && fixture.inbox.path.isEmpty)

        #expect(AppLink(destination: .calendar(date: "2099-06-15", event: "ev1")).open(in: fixture.shell) == nil)
        #expect(fixture.calendar.take() == CalendarLink(date: "2099-06-15", event: "ev1"))

        #expect(AppLink(destination: .tasks(.tab(.tomorrow))).open(in: fixture.shell) == nil)
        #expect(fixture.tasks.selectedTab == .tasks && fixture.tasks.takeTabRequest() == .tomorrow)

        #expect(AppLink(destination: .tasks(.filter(id: "f1"))).open(in: fixture.shell) == nil)
        #expect(fixture.tasks.selectedTab == .tasks && fixture.tasks.takeSavedFilterRequest() == "f1")

        #expect(AppLink(destination: .tasks(.current)).open(in: fixture.shell) == nil)
        #expect(
            fixture.tasks.selectedTab == .tasks
                && fixture.tasks.takeTabRequest() == nil
                && fixture.tasks.takeSavedFilterRequest() == nil
        )

        #expect(AppLink(destination: .search).open(in: fixture.shell) == nil)
        #expect(searchOpened == 1)

        #expect(AppLink(destination: .capture(kind: .inbox)).open(in: fixture.shell) == nil)
        #expect(AppLink(destination: .capture(kind: nil)).open(in: fixture.shell) == nil)
        #expect(capturedKinds == [.inbox, nil])

        #expect(AppLink(destination: .newTask).open(in: fixture.shell) == nil)
        #expect(fixture.tasks.selectedTab == .tasks && fixture.tasks.takeComposerRequest())

        #expect(AppLink(destination: .newNote).open(in: fixture.shell) == nil)
        #expect(newNotes == 1)
    }

    @Test func journal_today_resolves_freshly_on_two_different_days() {
        var currentDay = "2099-06-15"
        let fixture = makeFixture(today: { currentDay })
        let link = AppLink(destination: .journalToday)

        #expect(link.open(in: fixture.shell) == nil)
        #expect(fixture.tasks.selectedTab == .journal)
        #expect(fixture.journal.shownDay == "2099-06-15")

        currentDay = "2099-06-16"
        #expect(link.open(in: fixture.shell) == nil)
        #expect(fixture.journal.shownDay == "2099-06-16")
    }

    @Test func another_vault_returns_missing_and_changes_nothing() {
        var prepared = 0
        let fixture = makeFixture(openVault: "vault-1", onPrepare: { _ in prepared += 1 })
        fixture.tasks.selectedTab = .home

        let checks: [(AppLink.Destination, HandoffMissing)] = [
            (.task(id: "t1"), .otherVault(.task)),
            (.note(id: "n1"), .otherVault(.note)),
            (.journalDay(date: "2099-06-15"), .otherVault(.journal)),
            (.journalToday, .otherVault(.journal)),
            (.project(id: "p1"), .otherVaultDestination(.project)),
            (.inboxItem(id: "i1"), .otherVaultDestination(.inbox)),
            (.calendar(date: "2099-06-15", event: "e1"), .otherVaultDestination(.calendar)),
            (.calendar(date: "2099-06-15", event: nil), .otherVaultDestination(.vault)),
            (.tasks(.tab(.today)), .otherVaultDestination(.vault)),
            (.search, .otherVaultDestination(.vault)),
            (.newNote, .otherVaultDestination(.vault))
        ]

        for (destination, expected) in checks {
            let link = AppLink(destination: destination, vaultId: "vault-2")
            #expect(link.open(in: fixture.shell) == expected)
        }
        #expect(fixture.tasks.selectedTab == .home)
        #expect(fixture.tasks.path.isEmpty)
        #expect(fixture.journal.path.isEmpty)
        #expect(fixture.notes.pending == nil)
        #expect(fixture.inbox.path.isEmpty)
        #expect(fixture.calendar.pending == nil)
        #expect(prepared == 0)
    }

    @Test func module_off_and_unavailable_writer_return_missing_and_change_nothing() {
        var prepared = 0
        let fixture = makeFixture(
            shown: [.home, .notes, .more],
            canCapture: false,
            canCreateNote: false,
            onPrepare: { _ in prepared += 1 }
        )
        fixture.tasks.selectedTab = .home

        #expect(AppLink(destination: .task(id: "t1")).open(in: fixture.shell) == .pageOff(.tasks))
        #expect(AppLink(destination: .project(id: "p1")).open(in: fixture.shell) == .pageOff(.tasks))
        #expect(AppLink(destination: .tasks(.tab(.today))).open(in: fixture.shell) == .pageOff(.tasks))
        #expect(AppLink(destination: .newTask).open(in: fixture.shell) == .pageOff(.tasks))
        #expect(AppLink(destination: .journalToday).open(in: fixture.shell) == .pageOff(.journal))
        #expect(AppLink(destination: .inbox).open(in: fixture.shell) == .pageOff(.inbox))
        #expect(AppLink(destination: .inboxItem(id: "i1")).open(in: fixture.shell) == .pageOff(.inbox))
        #expect(AppLink(destination: .calendar(date: nil, event: nil)).open(in: fixture.shell) == .pageOff(.calendar))
        #expect(AppLink(destination: .capture(kind: .inbox)).open(in: fixture.shell) == .pageOff(.inbox))
        #expect(AppLink(destination: .capture(kind: .task)).open(in: fixture.shell) == .pageOff(.tasks))
        #expect(AppLink(destination: .capture(kind: .journal)).open(in: fixture.shell) == .pageOff(.journal))
        #expect(AppLink(destination: .capture(kind: .note)).open(in: fixture.shell) == .writeUnavailable(.capture))
        #expect(AppLink(destination: .capture(kind: nil)).open(in: fixture.shell) == .writeUnavailable(.capture))
        #expect(AppLink(destination: .newNote).open(in: fixture.shell) == .writeUnavailable(.newNote))

        #expect(fixture.tasks.selectedTab == .home)
        #expect(prepared == 0)
    }

    @Test func tasks_router_requests_clear_on_tab_leave_and_tasks_store_clears_project_scope() async throws {
        let router = TasksRouter()
        router.openTab(.today)
        #expect(router.requestedTab == .today)
        router.selectedTab = .notes
        #expect(router.takeTabRequest() == nil)

        router.openSavedFilter("f-1")
        #expect(router.requestedSavedFilterId == "f-1")
        router.selectedTab = .notes
        #expect(router.takeSavedFilterRequest() == nil)

        let vault = try TasksTestVault()
        let projectId = try vault.project("Work")
        await vault.store.load()
        var config = SavedFilterConfig()
        config.filters.priorities = ["urgent"]
        let configJson = config.json
        let filterId = try #require(await vault.store.run {
            try $0.createSavedFilter(name: "Urgent", configJson: configJson, expressionJson: nil)
        })

        await vault.store.selectProject(projectId)
        #expect(vault.store.state.projectId == projectId)

        await vault.store.openSavedFilterLink(filterId)
        #expect(vault.store.state.tab == .all)
        #expect(vault.store.state.projectId == nil)
        #expect(vault.store.activeSavedFilterId == filterId)
        #expect(vault.store.state.filters.priorities == ["urgent"])

        await vault.store.openSavedFilterLink(filterId)
        #expect(vault.store.activeSavedFilterId == filterId)

        await vault.store.selectProject(projectId)
        await vault.store.openTabLink(.tomorrow)
        #expect(vault.store.state.tab == .tomorrow)
        #expect(vault.store.state.projectId == nil)
        #expect(vault.store.activeSavedFilterId == nil)
        #expect(vault.store.state.filters == TaskFilterSpec())

        // Re-apply the saved filter, then simulate an app restart where
        // in-memory `scratch` (`activeSavedFilterId`) is empty while
        // `state.filters` was restored from persisted `TasksViewState`.
        await vault.store.openSavedFilterLink(filterId)
        #expect(vault.store.state.filters.priorities == ["urgent"])
        vault.store.forgetSavedFilter()
        #expect(vault.store.activeSavedFilterId == nil)
        await vault.store.openTabLink(.today)
        #expect(vault.store.state.tab == .today)
        #expect(vault.store.state.projectId == nil)
        #expect(vault.store.state.filters == TaskFilterSpec())
    }
}

@Suite("DeepLinkTelemetry")
struct DeepLinkTelemetryTests {
    @Test func reports_only_the_host_and_never_ids_or_urls() throws {
        let expected: [(String, String)] = [
            ("memry://task/secret-task-id?vault=v1", "task"),
            ("memry://project/secret-project-id", "project"),
            ("memry://note/secret-note-id?label=Private#Heading", "note"),
            ("memry://notes", "notes"),
            ("memry://journal/2026-09-24", "journal"),
            ("memry://journal/today", "journal"),
            ("memry://inbox/secret-inbox-id", "inbox"),
            ("memry://inbox", "inbox"),
            ("memry://calendar?date=2026-09-24&event=secret-ev", "calendar"),
            ("memry://calendar/event/secret-ev?date=2026-09-24", "calendar"),
            ("memry://tasks?tab=today", "tasks"),
            ("memry://tasks?filter=secret-filter", "tasks"),
            ("memry://search", "search"),
            ("memry://capture?kind=inbox", "capture"),
            ("memry://new/task", "new"),
            ("memry://new/note", "new"),
            ("memry://open", "open"),
            ("memry://pair", "pair"),
            ("memry://oauth/callback", "oauth"),
            ("memry://billing/start", "billing_start"),
            ("memry://billing/complete", "billing_complete"),
            ("memry://bogus/secret", "unknown")
        ]

        for (raw, target) in expected {
            let url = try #require(URL(string: raw))
            #expect(DeepLinkTelemetry.target(url) == target, "mismatch for \(raw)")
        }
    }
}
