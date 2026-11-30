import SwiftUI
import UIKit
import XCTest

@testable import Memry

// #4938. One PNG per Live Activity region, state and variant, named
// `event-activity-<region>-<state>-<variant>`. Run it through
// `node apps/ios/scripts/screenshot-matrix.mjs --plan Unit --class
// EventActivityRenderTests --boot '<tagged simulator>'` and inspect each one.
// The simulator does not capture the Dynamic Island, so its regions are drawn
// here on the island's black, at the sizes the HIG gives for iPhone 17.
// The countdown and the bar read the clock as they draw; the fixtures are set
// around the time of the run and nothing asserts a time.

@MainActor
final class EventActivityRenderTests: XCTestCase {
    private func state(
        start minutes: Double, title: String = "Design review with Ana"
    ) -> EventActivityAttributes.ContentState {
        EventActivityAttributes.ContentState(
            title: title, startAt: Date().addingTimeInterval(minutes * 60),
            endAt: Date().addingTimeInterval((minutes + 60) * 60), colorHex: "#3d7eff"
        )
    }

    private struct Case {
        let name: String
        let state: EventActivityAttributes.ContentState
        var isStale = false
    }

    private var cases: [Case] {
        [
            Case(name: "upcoming", state: state(start: 12)),
            Case(name: "in-progress", state: state(start: -20)),
            Case(name: "ended", state: state(start: -70), isStale: true),
            Case(name: "content-hidden", state: state(start: 12, title: UpNextCopy.event))
        ]
    }

    private let variants: [WidgetRenderVariant] = [.light, .dark, .luminanceReduced, .largestType]

    func testLockScreen() throws {
        for item in cases {
            let (name, state, isStale) = (item.name, item.state, item.isStale)
            for variant in variants {
                let view = EventActivityLockScreenView(state: state, isStale: isStale)
                    .frame(width: 370)
                    .background(variant.scheme == .dark ? Color(white: 0.12) : Color(white: 0.94))
                    .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
                try render(view, region: "lock-screen", state: name, variant: variant)
            }
        }
    }

    func testDynamicIsland() throws {
        for item in cases {
            let (name, state, isStale) = (item.name, item.state, item.isStale)
            let compact = HStack {
                EventActivityIsland.Dot(state: state)
                Spacer(minLength: 126)
                EventActivityIsland.Trailing(state: state, isStale: isStale)
            }
            .padding(.horizontal, 14)
            .frame(width: 250, height: 37)
            try island(compact, region: "compact", state: name, shape: Capsule())
            try island(
                EventActivityIsland.Symbol(state: state).frame(width: 37, height: 37),
                region: "minimal", state: name, shape: Circle()
            )
            try island(
                EventActivityIsland.Expanded(state: state, isStale: isStale).padding(20).frame(width: 371),
                region: "expanded", state: name, shape: RoundedRectangle(cornerRadius: 44, style: .continuous)
            )
        }
    }

    private func island(_ view: some View, region: String, state: String, shape: some Shape) throws {
        for variant in [WidgetRenderVariant.dark, .largestType] {
            let framed = view.background(Color.black).clipShape(shape)
            try render(framed, region: region, state: state, variant: variant, scheme: .dark)
        }
    }

    private func render(
        _ view: some View, region: String, state: String, variant: WidgetRenderVariant,
        scheme: ColorScheme? = nil
    ) throws {
        let framed = view
            .fixedSize(horizontal: false, vertical: true)
            .environment(\.colorScheme, scheme ?? variant.scheme)
            .environment(\.isLuminanceReduced, variant == .luminanceReduced)
            .dynamicTypeSize(variant == .largestType ? .accessibility5 : .large)
        let renderer = ImageRenderer(content: framed)
        renderer.scale = 3
        let image = try XCTUnwrap(renderer.uiImage, "\(region) \(state) \(variant) did not render")
        let attachment = XCTAttachment(data: try XCTUnwrap(image.pngData()), uniformTypeIdentifier: "public.png")
        attachment.name = ["event-activity", region, state, variant.rawValue].joined(separator: "-")
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
