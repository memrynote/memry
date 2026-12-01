import XCTest

// #4921. The steps `WidgetPlacementUITests` and its extensions share.
extension WidgetPlacementUITests {
    /// Whether the tile draws a label starting with `prefix` within 30 s.
    func waitForText(_ tile: XCUIElement, _ prefix: String) -> Bool {
        tile.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", prefix)).firstMatch
            .waitForExistence(timeout: 30)
    }

    /// A day's `yyyy-MM-dd` key, as `journal.day.page.<key>` names it.
    static func dayKey(_ date: Date) -> String {
        let formatter = DateFormatter()
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter.string(from: date)
    }

    /// Taps the tile's link whose label starts with `labelPrefix`.
    func tapLink(_ tile: XCUIElement, labelPrefix: String) {
        let link = tile.links.matching(NSPredicate(format: "label BEGINSWITH %@", labelPrefix)).firstMatch
        XCTAssertTrue(
            link.waitForExistence(timeout: 30),
            "no \(labelPrefix) link in the tile: \(tile.links.allElementsBoundByIndex.map(\.label))"
        )
        let area = board.content(of: tile)
        board.tap(tile, at: CGVector(
            dx: (link.frame.midX - area.minX) / area.width, dy: (link.frame.midY - area.minY) / area.height
        ))
    }

    /// Fails with the measured size when the table has no row for this
    /// screen, so the next run can add it.
    func assertSize(_ measured: CGSize, _ family: String) {
        guard let expected = WidgetSizes.current[family] else {
            XCTFail("no \(family) size for a \(WidgetSizes.screen) pt screen; the placed tile measures \(measured)")
            return
        }
        XCTAssertEqual(measured.width, expected.width, accuracy: 1, "\(family) width")
        XCTAssertEqual(measured.height, expected.height, accuracy: 1, "\(family) height")
    }

    func attachScreen(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}

/// The families' drawn sizes as placed on iOS 26.5, keyed by the portrait
/// screen in points. The iPhone row's small, medium, large and circular sizes are
/// copied into `WidgetCanvas` in `MemryTests`; nothing compares the two
/// tables, so change both together. The iPad rows differ on purpose:
/// `WidgetCanvas` holds the canvas iPadOS draws at, this the scaled tile.
enum WidgetSizes {
    static var screen: String {
        let bounds = XCUIApplication(bundleIdentifier: "com.apple.springboard").frame.size
        return "\(Int(min(bounds.width, bounds.height)))x\(Int(max(bounds.width, bounds.height)))"
    }

    static var current: [String: CGSize] {
        table[screen] ?? [:]
    }

    private static let table: [String: [String: CGSize]] = [
        "402x874": [
            "small": CGSize(width: 164.33, height: 164.33),
            "medium": CGSize(width: 349.67, height: 164.33),
            // #4923: a Tasks tile placed on iOS 26.5.
            "large": CGSize(width: 349.67, height: 365),
            "circular": CGSize(width: 72, height: 72)
        ],
        // iPad Air 13-inch (M4): iPadOS scales the 1024x1366 canvas down.
        "1024x1366": [
            "small": CGSize(width: 160, height: 160),
            "medium": CGSize(width: 356, height: 160),
            "circular": CGSize(width: 75.4, height: 75.4)
        ]
    ]
}
