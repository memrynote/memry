import SwiftUI
import WidgetKit
import XCTest

@testable import Memry

// #4921. One PNG per widget kind, family, state and variant, drawn at the
// family sizes of the simulator the test runs on (`WidgetCanvas`). Run it
// through `node apps/ios/scripts/screenshot-matrix.mjs --plan Unit --class
// WidgetRenderTests '<simulator>'`, which keeps the PNGs, and inspect each one.
// Each later widget adds its own test here, one per kind.

@MainActor
final class WidgetRenderTests: XCTestCase {
    func testQuickActions() throws {
        let actions = QuickActionsConfigurationIntent().actions
        for family in [WidgetFamily.systemSmall, .systemMedium] {
            let view = QuickActionsView(family: family, actions: actions)
            try renderWidget(view, kind: WidgetKind.quickActions, family: family, state: "default")
        }
    }

    /// #4922. New Task, Today's Journal and Inbox dimmed with their modules off.
    func testQuickActionsModulesOff() throws {
        let off = WidgetMeta.Features(inbox: false, journal: false, tasks: false, calendar: true)
        let actions: [QuickAction] = [.newTask, .journalToday, .capture, .inbox]
        for family in [WidgetFamily.systemSmall, .systemMedium] {
            let view = QuickActionsView(family: family, actions: actions, features: off)
            try renderWidget(view, kind: WidgetKind.quickActions, family: family, state: "modules-off")
        }
        try renderWidget(
            QuickActionCircularView(action: .newTask, features: off),
            kind: WidgetKind.quickAction,
            family: .accessoryCircular,
            state: "new-task-off"
        )
    }

    /// #4922. The three message states every data widget shares.
    func testStateViews() throws {
        let messages: [(WidgetMessage, String)] = [
            (.openMemry, "no-snapshot"), (.update, "stale"), (.moduleOff(.tasks), "module-off")
        ]
        for (message, state) in messages {
            for family in [WidgetFamily.systemSmall, .systemMedium, .accessoryCircular] {
                let view = WidgetMessageView(family: family, message: message)
                try renderWidget(view, kind: "state", family: family, state: state)
            }
        }
    }

    /// #4922. The header data widgets put on their first line.
    func testHeader() throws {
        let view = VStack(alignment: .leading) {
            WidgetHeader(module: .tasks, count: 12)
            WidgetHeader(module: .calendar, title: "Up Next")
            Spacer()
        }
        try renderWidget(view, kind: "header", family: .systemMedium, state: "count")
    }

    /// #4923. The Tasks widget in every family and state.
    func testTasks() throws {
        typealias Pages = TasksWidgetRenderPages
        let families = Pages.families(try WidgetCanvas.current())
        let small = WidgetFamily.systemSmall, medium = WidgetFamily.systemMedium
        let lock: [WidgetFamily] = [.accessoryRectangular, .accessoryInline]
        let renders: [Pages.Render] = [
            Pages.Render("today", Pages.entry(.content(Pages.page())), families),
            Pages.Render(
                "tomorrow", Pages.entry(.content(Pages.page(.tomorrow, open: 3)), list: .tab(.tomorrow)), [medium]
            ),
            Pages.Render("caught-up", Pages.entry(.content(Pages.page(open: 0))), [small, medium, lock[0]]),
            Pages.Render(
                "tomorrow-done",
                Pages.entry(.content(Pages.page(.tomorrow, open: 0)), list: .tab(.tomorrow)),
                [medium, lock[0]]
            ),
            Pages.Render("empty", Pages.entry(.content(Pages.page(open: 0, done: 0))), [small, medium] + lock),
            Pages.Render("hidden", Pages.entry(.content(Pages.page(showContent: false))), families),
            Pages.Render("next7", Pages.entry(.content(Pages.page(.next7, open: 6)), list: .tab(.next7)), [medium]),
            Pages.Render(
                "next7-hidden",
                Pages.entry(.content(Pages.page(.next7, open: 4, showContent: false)), list: .tab(.next7)),
                [medium]
            ),
            Pages.Render("no-snapshot", Pages.entry(.noSnapshot), [medium] + lock),
            Pages.Render("stale", Pages.entry(.stale), [medium, .accessoryRectangular]),
            Pages.Render("module-off", Pages.entry(.moduleOff(.tasks)), [medium, .accessoryRectangular]),
            Pages.Render("sample", Pages.entry(.content(.sample(.today, today: Pages.today))), [medium]),
            // #4932: each circle without open subtasks is a checkbox.
            Pages.Render("checkboxes", Pages.entry(.content(Pages.checkboxes())), [medium, .systemLarge])
        ]
        for render in renders {
            for family in render.families {
                let view = TasksWidgetView(family: family, entry: render.entry)
                try renderWidget(view, kind: WidgetKind.tasks, family: family, state: render.state)
            }
        }
    }

    /// #4924. The Tasks widget set to a project or a saved filter: its rows,
    /// its done rows with `showCompleted`, the content switch off, and gone.
    func testTasksLists() throws {
        typealias Pages = TasksWidgetRenderPages
        let families = Pages.families(try WidgetCanvas.current())
        let medium = WidgetFamily.systemMedium, large = WidgetFamily.systemLarge
        let renders: [Pages.Render] = [
            Pages.Render("project", Pages.project(), families),
            Pages.Render("project-completed", Pages.project(showCompleted: true), [.systemSmall, medium, large]),
            Pages.Render("project-hidden", Pages.project(showContent: false), [medium, .accessoryRectangular]),
            Pages.Render("project-gone", Pages.project(isGone: true), families),
            Pages.Render("filter", Pages.project(filter: true), [medium, large]),
            Pages.Render("filter-gone", Pages.project(isGone: true, filter: true), [medium])
        ]
        for render in renders {
            for family in render.families {
                let view = TasksWidgetView(family: family, entry: render.entry)
                try renderWidget(view, kind: WidgetKind.tasks, family: family, state: render.state)
            }
        }
    }

    /// #4923. Task Progress: the ring, an empty Today and Tasks off.
    func testTaskProgress() throws {
        typealias Pages = TasksWidgetRenderPages
        let renders: [(String, TasksEntry)] = [
            ("content", Pages.entry(.content(Pages.page(open: 4, done: 3)))),
            ("empty", Pages.entry(.content(Pages.page(open: 0, done: 0)))),
            ("module-off", Pages.entry(.moduleOff(.tasks)))
        ]
        for (state, entry) in renders {
            for family in [WidgetFamily.accessoryCircular, .systemSmall] {
                let view = TaskProgressView(family: family, entry: entry)
                try renderWidget(view, kind: WidgetKind.taskProgress, family: family, state: state)
            }
        }
    }

    /// #4925. Up Next in every family and state.
    func testUpNext() throws {
        typealias Pages = UpNextRenderPages
        let families = TasksWidgetRenderPages.families(try WidgetCanvas.current())
        let lock: [WidgetFamily] = [.accessoryRectangular, .accessoryInline]
        let renders: [Pages.Render] = [
            Pages.Render("content", Pages.entry(.content(Pages.page())), families),
            Pages.Render("today-empty", Pages.entry(.content(Pages.page(todayLeft: false))), families),
            Pages.Render("all-day", Pages.entry(.content(Pages.allDayNext())), [.systemSmall, .systemMedium] + lock),
            Pages.Render(
                "empty", Pages.entry(.content(Pages.empty())), [.systemSmall, .systemMedium, .systemLarge] + lock
            ),
            Pages.Render("hidden", Pages.entry(.content(Pages.page(showContent: false))), families),
            Pages.Render("no-snapshot", Pages.entry(.noSnapshot), [.systemMedium] + lock),
            Pages.Render("stale", Pages.entry(.stale), [.systemMedium, .accessoryRectangular]),
            Pages.Render("module-off", Pages.entry(.moduleOff(.calendar)), [.systemMedium, .accessoryRectangular]),
            Pages.Render("sample", Pages.entry(.content(.sample(now: Pages.now))), [.systemSmall, .systemMedium])
        ]
        for render in renders {
            for family in render.families {
                let view = UpNextWidgetView(family: family, entry: render.entry)
                try renderWidget(view, kind: WidgetKind.upNext, family: family, state: render.state)
            }
        }
    }

    /// #4926. The Month widget in both families and every state.
    func testMonth() throws {
        typealias Pages = MonthRenderPages
        let families: [WidgetFamily] = [.systemMedium, .systemLarge]
        let renders: [Pages.Render] = [
            Pages.Render("content", Pages.entry(.content(Pages.page())), families),
            Pages.Render("sunday", Pages.entry(.content(Pages.page(weekStartsOn: 0))), families),
            Pages.Render("six-rows", Pages.entry(.content(Pages.sixRows())), families),
            Pages.Render("today-empty", Pages.entry(.content(Pages.page(todayLeft: false))), families),
            Pages.Render("hidden", Pages.entry(.content(Pages.page(showContent: false))), families),
            Pages.Render("no-snapshot", Pages.entry(.noSnapshot), [.systemMedium]),
            Pages.Render("stale", Pages.entry(.stale), [.systemMedium]),
            Pages.Render("module-off", Pages.entry(.moduleOff(.calendar)), [.systemMedium]),
            Pages.Render("sample", Pages.entry(.content(.sample(now: UpNextRenderPages.now))), families)
        ]
        for render in renders {
            for family in render.families {
                let view = MonthWidgetView(family: family, entry: render.entry)
                try renderWidget(view, kind: WidgetKind.month, family: family, state: render.state)
            }
        }
    }

    /// #4927. The Journal widget in every family and state.
    func testJournal() throws {
        for render in JournalRenderPages.renders {
            for family in render.families {
                let view = JournalWidgetView(family: family, entry: render.entry)
                try renderWidget(view, kind: WidgetKind.journal, family: family, state: render.state)
            }
        }
    }

    /// #4930. The Inbox widget in every family and state.
    func testInbox() throws {
        for render in InboxWidgetRenderPages.renders {
            for family in render.families {
                let view = InboxWidgetView(family: family, entry: render.entry)
                try renderWidget(view, kind: WidgetKind.inbox, family: family, state: render.state)
            }
        }
    }

    /// #4931. The Today widget in every family, each module off in turn and
    /// every state.
    func testToday() throws {
        for render in TodayRenderPages.renders(try WidgetCanvas.current()) {
            for family in render.families {
                let view = TodayWidgetView(family: family, entry: render.entry)
                try renderWidget(view, kind: WidgetKind.today, family: family, state: render.state)
            }
        }
    }

    /// #4928. The Notes widget in every family and state.
    func testNotes() throws {
        for render in NotesWidgetRenderPages.renders {
            for family in render.families {
                let view = NotesWidgetView(family: family, entry: render.entry)
                try renderWidget(view, kind: WidgetKind.notes, family: family, state: render.state)
            }
        }
    }

    /// #4929. The Note widget in every family and state.
    func testNote() throws {
        for render in NoteWidgetRenderPages.renders {
            for family in render.families {
                let view = NoteWidgetView(family: family, entry: render.entry)
                try renderWidget(view, kind: WidgetKind.note, family: family, state: render.state)
            }
        }
    }

    func testQuickAction() throws {
        for action in QuickAction.allCases {
            let state = action.rawValue.replacing(/[A-Z]/) { "-" + $0.output.lowercased() }
            try renderWidget(
                QuickActionCircularView(action: action),
                kind: WidgetKind.quickAction,
                family: .accessoryCircular,
                state: state
            )
        }
    }
}
