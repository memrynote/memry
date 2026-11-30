import SwiftUI
import UIKit
import WidgetKit
import XCTest

@testable import Memry

// #4921. The render half of the widget proof harness. `render` frames an entry
// view at its family's size on the simulator the test runs on, applies one
// variant and attaches a PNG named `<kind>-<family>-<state>-<variant>`, which
// `scripts/screenshot-matrix.mjs --plan Unit --class WidgetRenderTests` exports.
//
// Outside WidgetKit, `containerBackground` and the content margins do nothing,
// so the frame adds the background and the margin a placed widget gets. The
// system's tinting in accented and vibrant rendering is not drawn either: those
// renders prove the layout and the accent groups, not the final colours.

/// How one render differs from the light, full-colour default.
enum WidgetRenderVariant: String, CaseIterable {
    case light, dark, accented, vibrant
    case largestType = "largest-type"
    /// The gallery's placeholder: every text and image redacted.
    case redacted
    /// A locked device: only views marked `privacySensitive()` redacted.
    case privacy
    case luminanceReduced = "luminance-reduced"

    var scheme: ColorScheme {
        switch self {
        case .dark, .vibrant, .luminanceReduced: .dark
        case .light, .accented, .largestType, .redacted, .privacy: .light
        }
    }

    func mode(_ family: WidgetFamily) -> WidgetRenderingMode {
        switch self {
        case .accented: .accented
        case .vibrant: .vibrant
        // Always-On dims the Lock Screen, where accessory widgets are vibrant.
        case .luminanceReduced: WidgetCanvas.isAccessory(family) ? .vibrant : .fullColor
        case .light, .dark, .largestType, .redacted, .privacy: .fullColor
        }
    }

    var redactionReasons: RedactionReasons {
        switch self {
        case .redacted: .placeholder
        case .privacy: .privacy
        case .light, .dark, .accented, .vibrant, .largestType, .luminanceReduced: []
        }
    }
}

/// The family sizes of the screen the test runs on: the HIG's tables
/// (https://developer.apple.com/design/human-interface-guidelines/widgets).
/// The iPhone row's small, medium, large and circular sizes are copied from
/// `WidgetSizes` in `MemryUITests`, measured on placed tiles; nothing compares
/// the two tables, so change both together.
struct WidgetCanvas {
    let screen: String
    private let sizes: [WidgetFamily: CGSize]

    /// The canvas of this simulator's screen, or a skip naming the screen when
    /// the table has no row for it.
    static func current() throws -> WidgetCanvas {
        let bounds = UIScreen.main.bounds.size
        let portrait = CGSize(width: min(bounds.width, bounds.height), height: max(bounds.width, bounds.height))
        let key = "\(Int(portrait.width))x\(Int(portrait.height))"
        guard let sizes = table[key] else {
            throw XCTSkip("no widget sizes for a \(key) pt screen: add its row to WidgetCanvas")
        }
        return WidgetCanvas(screen: key, sizes: sizes)
    }

    func size(_ family: WidgetFamily) throws -> CGSize {
        guard let size = sizes[family] else {
            throw XCTSkip("\(Self.name(family)) has no size on a \(screen) pt screen")
        }
        return size
    }

    static func isAccessory(_ family: WidgetFamily) -> Bool {
        [.accessoryCircular, .accessoryRectangular, .accessoryInline].contains(family)
    }

    /// The family's token in an attachment name.
    static func name(_ family: WidgetFamily) -> String {
        switch family {
        case .systemSmall: "small"
        case .systemMedium: "medium"
        case .systemLarge: "large"
        case .systemExtraLarge: "extra-large"
        case .accessoryCircular: "circular"
        case .accessoryRectangular: "rectangular"
        case .accessoryInline: "inline"
        default: "unknown"
        }
    }

    /// The accessory rectangular and inline sizes are the HIG's, the same on
    /// every screen here, and no placed tile has checked them yet.
    private static func row(
        small: CGFloat, medium: CGFloat, large: CGFloat, extraLarge: CGSize? = nil, circular: CGFloat
    ) -> [WidgetFamily: CGSize] {
        var row: [WidgetFamily: CGSize] = [
            .systemSmall: CGSize(width: small, height: small),
            .systemMedium: CGSize(width: medium, height: small),
            .systemLarge: CGSize(width: medium, height: large),
            .accessoryCircular: CGSize(width: circular, height: circular),
            .accessoryRectangular: CGSize(width: 172, height: 76),
            .accessoryInline: CGSize(width: 257, height: 26)
        ]
        row[.systemExtraLarge] = extraLarge
        return row
    }

    /// Keyed by the portrait screen in points. The iPad rows are the canvas
    /// sizes: iPadOS draws at these sizes and scales the tile down.
    private static let table: [String: [WidgetFamily: CGSize]] = [
        // iPhone 17. The HIG has no row for 402x874. Small, medium, large
        // and circular are tiles placed on iOS 26.5, in whole pixels at 3x
        // (large measured by #4923's Tasks tile: 349.67x365).
        "402x874": row(small: 493.0 / 3, medium: 1049.0 / 3, large: 365, circular: 72),
        // iPad Air 13-inch (M4). The HIG's 1024x1366 canvas row; iPadOS 26.5
        // shows the placed tiles at 0.94 of it (small 160, medium 356x160).
        "1024x1366": row(
            small: 170, medium: 378.5, large: 378.5, extraLarge: CGSize(width: 795, height: 378.5), circular: 76
        ),
        // iPad mini (A17 Pro). The HIG's 744x1133 canvas row.
        "744x1133": row(
            small: 141, medium: 305.5, large: 305.5, extraLarge: CGSize(width: 634.5, height: 305.5), circular: 76
        )
    ]
}

extension XCTestCase {
    /// Renders `view` once per variant and attaches each PNG.
    ///
    /// - Parameters:
    ///   - kind: the widget's kind string; its `memry.` prefix is dropped.
    ///   - state: lower-case words joined by dashes, such as `content` or `empty`.
    @MainActor
    func renderWidget(
        _ view: some View,
        kind: String,
        family: WidgetFamily,
        state: String,
        variants: [WidgetRenderVariant] = WidgetRenderVariant.allCases
    ) throws {
        let size = try WidgetCanvas.current().size(family)
        let accessory = WidgetCanvas.isAccessory(family)
        for variant in variants {
            let framed = view
                .padding(accessory ? 0 : 16)
                .frame(width: size.width, height: size.height)
                .background { widgetBackground(variant, family: family) }
                .clipShape(widgetShape(family))
                .environment(\.colorScheme, variant.scheme)
                .environment(\.widgetRenderingMode, variant.mode(family))
                .environment(\.isLuminanceReduced, variant == .luminanceReduced)
                .environment(\.redactionReasons, variant.redactionReasons)
                .dynamicTypeSize(variant == .largestType ? .accessibility5 : .large)
            let renderer = ImageRenderer(content: framed)
            renderer.scale = 3
            let image = try XCTUnwrap(renderer.uiImage, "\(kind) \(state) \(variant) did not render")
            // At 3x a half-point canvas (iPad medium, 378.5) rounds to a whole pixel.
            XCTAssertEqual(image.size.width, size.width, accuracy: 1 / renderer.scale)
            XCTAssertEqual(image.size.height, size.height, accuracy: 1 / renderer.scale)
            let kindName = kind.replacingOccurrences(of: "memry.", with: "")
            let name = [kindName, WidgetCanvas.name(family), state, variant.rawValue].joined(separator: "-")
            let attachment = XCTAttachment(data: try XCTUnwrap(image.pngData()), uniformTypeIdentifier: "public.png")
            attachment.name = name
            attachment.lifetime = .keepAlways
            add(attachment)
        }
    }

    /// What sits behind the widget: the app's canvas on a full-colour Home
    /// Screen, a tint for the accented Home Screen, the dimmed wallpaper of the
    /// Lock Screen for accessory and vibrant renders.
    @ViewBuilder
    private func widgetBackground(_ variant: WidgetRenderVariant, family: WidgetFamily) -> some View {
        if WidgetCanvas.isAccessory(family) || variant.mode(family) == .vibrant {
            Color.black.opacity(0.6)
        } else if variant == .accented {
            Color(white: 0.3)
        } else {
            Tokens.Canvas.background.color
        }
    }

    private func widgetShape(_ family: WidgetFamily) -> AnyShape {
        switch family {
        case .accessoryCircular: AnyShape(Circle())
        case .accessoryRectangular, .accessoryInline: AnyShape(RoundedRectangle(cornerRadius: 8))
        default: AnyShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
        }
    }
}
