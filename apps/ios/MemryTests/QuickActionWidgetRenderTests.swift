import SwiftUI
import Testing
import UIKit
import WidgetKit

@testable import Memry

// #4920. Draws the quick action widgets at iPhone 17 sizes in light, dark,
// accented and vibrant rendering, and at the largest text size. Outside WidgetKit, `containerBackground` and the content
// margins do nothing, so the frame below adds the canvas and the 16 pt margin
// itself. Set `MEMRY_WIDGET_RENDER_DIR` (as `TEST_RUNNER_MEMRY_WIDGET_RENDER_DIR`
// on `xcodebuild`) to keep the PNGs. Step 03 (#4921) replaces this with the
// shared render harness.

@MainActor
@Suite("Quick action widget renders")
struct QuickActionWidgetRenderTests {
    private enum Variant: String, CaseIterable {
        case light, dark, accented, vibrant, largestText

        var scheme: ColorScheme { self == .light || self == .largestText ? .light : .dark }
        var textSize: DynamicTypeSize { self == .largestText ? .accessibility5 : .large }

        var mode: WidgetRenderingMode {
            switch self {
            case .accented: .accented
            case .vibrant: .vibrant
            case .light, .dark, .largestText: .fullColor
            }
        }
    }

    private struct HomeFamily {
        let name: String
        let family: WidgetFamily
        let size: CGSize
    }

    private static let homeFamilies = [
        HomeFamily(name: "small", family: .systemSmall, size: CGSize(width: 170, height: 170)),
        HomeFamily(name: "medium", family: .systemMedium, size: CGSize(width: 364, height: 170))
    ]

    @Test("Quick Actions draws every tile in each family and rendering mode")
    func quickActions() throws {
        let actions = QuickActionsConfigurationIntent().actions
        for home in Self.homeFamilies {
            for variant in Variant.allCases {
                let view = QuickActionsView(family: home.family, actions: actions)
                    .padding(16)
                    .background(Tokens.Canvas.background.color)
                let name = "quick-actions-\(home.name)-\(variant.rawValue)"
                try render(view, size: home.size, variant: variant, name: name)
            }
        }
    }

    @Test("Quick Action draws every action on the Lock Screen")
    func quickAction() throws {
        for action in QuickAction.allCases {
            for variant in Variant.allCases {
                let view = QuickActionCircularView(action: action).background(Color.black.opacity(0.6))
                let name = "quick-action-circular-\(action.rawValue)-\(variant.rawValue)"
                try render(view, size: CGSize(width: 76, height: 76), variant: variant, name: name)
            }
        }
    }

    private func render(_ view: some View, size: CGSize, variant: Variant, name: String) throws {
        let isCircle = size.width == size.height && size.width < 100
        let framed = view
            .frame(width: size.width, height: size.height)
            .clipShape(RoundedRectangle(cornerRadius: isCircle ? size.width / 2 : 22))
            .environment(\.colorScheme, variant.scheme)
            .environment(\.widgetRenderingMode, variant.mode)
            .dynamicTypeSize(variant.textSize)
        let renderer = ImageRenderer(content: framed)
        renderer.scale = 3
        let image = try #require(renderer.uiImage)
        #expect(image.size == size)
        let png = try #require(image.pngData())
        if let directory = ProcessInfo.processInfo.environment["MEMRY_WIDGET_RENDER_DIR"] {
            let url = URL(fileURLWithPath: directory).appendingPathComponent("\(name).png")
            let folder = url.deletingLastPathComponent()
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try png.write(to: url)
        }
    }
}
