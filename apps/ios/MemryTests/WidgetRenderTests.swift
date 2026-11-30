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
