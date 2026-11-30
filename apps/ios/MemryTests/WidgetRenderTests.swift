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
