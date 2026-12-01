import Foundation
import WidgetKit

@testable import Memry

// #4931. The pages `WidgetRenderTests` draws the Today widget from: the Up
// Next, Tasks, Inbox and Journal render pages composed, each module off in
// turn, every module off, a stale part, an empty day and the content switch
// off.

enum TodayRenderPages {
    enum Part: CaseIterable {
        case events, tasks, inbox, journal
    }

    static func page(
        off: Set<Part> = [], stale: Set<Part> = [], showContent: Bool = true, empty: Bool = false
    ) -> TodayPage {
        func part<Value>(_ part: Part, _ value: @autoclosure () -> Value) -> TodayPart<Value> {
            off.contains(part) ? .off : stale.contains(part) ? .update : .content(value())
        }
        let tasks = empty
            ? TasksWidgetRenderPages.page(open: 0, done: 2, showContent: showContent)
            : TasksWidgetRenderPages.page(showContent: showContent)
        let events = empty
            ? UpNextRenderPages.page(showContent: showContent, todayLeft: false)
            : UpNextRenderPages.page(showContent: showContent)
        return TodayPage(
            today: TasksWidgetRenderPages.today, vaultId: "vault-1",
            tasks: part(.tasks, tasks),
            events: part(.events, events),
            inbox: part(.inbox, InboxWidgetRenderPages.page(showContent: showContent)),
            journal: part(.journal, JournalRenderPages.page(showContent: showContent))
        )
    }

    /// One render: a state's name, its entry and the families it is drawn in.
    struct Render {
        let state: String
        let entry: TodayEntry
        let families: [WidgetFamily]

        init(_ state: String, _ page: TodayPage?, _ families: [WidgetFamily]) {
            (self.state, self.families) = (state, families)
            entry = TodayEntry(date: UpNextRenderPages.now, page: page, relevance: nil)
        }
    }

    static func renders(_ canvas: WidgetCanvas) -> [Render] {
        let wide: [WidgetFamily] = (try? canvas.size(.systemExtraLarge)) != nil ? [.systemExtraLarge] : []
        let all = [WidgetFamily.systemMedium, .systemLarge] + wide
        let footer = [WidgetFamily.systemLarge] + wide
        return [
            Render("content", page(), all),
            Render("hidden", page(showContent: false), all),
            Render("empty", page(empty: true), all),
            Render("calendar-off", page(off: [.events]), all),
            Render("tasks-off", page(off: [.tasks]), all),
            Render("inbox-off", page(off: [.inbox]), footer),
            Render("journal-off", page(off: [.journal]), footer),
            Render("sections-off", page(off: [.events, .tasks]), all),
            Render("all-off", page(off: Set(Part.allCases)), all),
            Render("stale-tasks", page(stale: [.tasks]), all),
            Render("stale-events", page(stale: [.events]), all),
            Render("stale-footer", page(stale: [.inbox, .journal]), footer),
            Render("no-snapshot", nil, [.systemMedium]),
            Render("sample", .sample(now: UpNextRenderPages.now), all)
        ]
    }
}
