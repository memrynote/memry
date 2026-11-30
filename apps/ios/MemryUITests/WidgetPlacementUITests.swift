import XCTest

// #4921. Places each widget on the simulator's Home Screen and Lock Screen,
// reads the tile against the seeded vault (`-MEMRY_WIDGET_FIXTURE YES`), edits
// its configuration and taps through to the app from a terminated process.
//
// It runs only from `TestPlans/Widgets.xctestplan` with
// `MEMRY_WIDGET_SIMULATOR=1`, which `scripts/screenshot-matrix.mjs --plan UI
// --class WidgetPlacementUITests '<tagged simulator>'` passes: a placed widget
// stays on the simulator, so the `UI` plan skips this class and no shared
// simulator ever runs it. Each test clears the app's widgets first, so a Home
// Screen that already holds them is the normal start.
@MainActor
final class WidgetPlacementUITests: XCTestCase {
    private let app = XCUIApplication()
    private let board = WidgetBoard()

    override func setUp() async throws {
        guard ProcessInfo.processInfo.environment["MEMRY_WIDGET_SIMULATOR"] == "1" else {
            throw XCTSkip("MEMRY_WIDGET_SIMULATOR=1 is not set; widget placement runs only on a tagged simulator")
        }
        continueAfterFailure = false
        executionTimeAllowance = 900
        // The gallery lists the app only after it ran once, and every tap
        // below lands in the seeded vault. A seeded task in Tasks proves the
        // fixture still wraps the local vault's opener in `AuthStartup`.
        app.launchArguments = ["-MEMRY_WIDGET_FIXTURE", "YES", "-MEMRY_HIDE_TIPS", "YES"]
        app.launch()
        let tasks = app.buttons["Tasks"].firstMatch
        XCTAssertTrue(tasks.waitForExistence(timeout: 60), "the fixture vault did not open")
        tasks.tap()
        XCTAssertTrue(
            app.staticTexts["Fixture urgent call"].firstMatch.waitForExistence(timeout: 30),
            "the fixture vault opened without its seeded tasks"
        )
        app.terminate()
    }

    func testQuickActionsSmall() {
        quickActions(family: "Small", name: "small")
    }

    func testQuickActionsMedium() {
        quickActions(family: "Medium", name: "medium")
    }

    /// The tile has its family's frame, its first action opens the New Task
    /// composer, and after editing the first action it opens today's journal.
    private func quickActions(family: String, name: String) {
        board.clearHomeScreen()
        let tile = board.add("Quick Actions", family: family)
        assertSize(board.content(of: tile).size, name)
        if name == "medium" {
            XCTAssertEqual(board.texts(in: tile), ["New Task", "New Note", "Quick Capture", "Search"])
        }
        attachScreen("quick-actions-\(name)-placed")

        board.tap(tile, at: Self.firstTile)
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30), "the tile did not open the app")
        XCTAssertTrue(app.descendants(matching: .any)["tasks.composer"].waitForExistence(timeout: 30))
        attachScreen("quick-actions-\(name)-new-task")
        app.terminate()

        board.showFirstPage()
        board.edit(tile, parameter: "First", to: "Today's Journal")
        if name == "medium" {
            XCTAssertEqual(board.texts(in: tile).first, "Today's Journal")
        }
        attachScreen("quick-actions-\(name)-edited")
        board.tap(tile, at: Self.firstTile)
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30), "the edited tile did not open the app")
        XCTAssertTrue(app.descendants(matching: .any)["journal.day"].waitForExistence(timeout: 30))
        attachScreen("quick-actions-\(name)-journal")
        app.terminate()
    }

    /// #4922. With Tasks off, the app writes `meta.json` when it leaves the
    /// foreground, and the placed tile dims New Task and says why. The next
    /// fixture launch turns Tasks back on.
    func testQuickActionsTasksOff() {
        app.launchArguments += ["-MEMRY_WIDGET_FIXTURE_OFF", "tasks"]
        app.launch()
        XCTAssertTrue(app.buttons["Journal"].firstMatch.waitForExistence(timeout: 60), "the fixture vault did not open")
        XCUIDevice.shared.press(.home)
        board.clearHomeScreen()
        let tile = board.add("Quick Actions", family: "Medium")
        let newTask = tile.links["New Task"].firstMatch
        XCTAssertTrue(newTask.waitForExistence(timeout: 30))
        XCTAssertEqual(newTask.value as? String, "Tasks is turned off")
        XCTAssertEqual(tile.links["New Note"].firstMatch.value as? String ?? "", "")
        attachScreen("quick-actions-medium-tasks-off")
    }

    /// The circular widget sits under the clock and opens Quick Capture, its
    /// default action.
    func testQuickActionLockScreen() {
        board.clearLockScreen()
        let tile = board.addToLockScreen("Quick Action", kind: "memry.quick-action")
        assertSize(tile.frame.size, "circular")
        attachScreen("quick-action-circular-placed")
        tile.tap()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30), "the Lock Screen widget did not open the app")
        XCTAssertTrue(app.descendants(matching: .any)["capture.field"].waitForExistence(timeout: 30))
        attachScreen("quick-action-circular-capture")
        app.terminate()
    }

    /// The first of four tiles: top-leading in the small grid, leading in the
    /// medium row.
    private static let firstTile = CGVector(dx: 0.15, dy: 0.25)

    /// Fails with the measured size when the table has no row for this
    /// screen, so the next run can add it.
    private func assertSize(_ measured: CGSize, _ family: String) {
        guard let expected = WidgetSizes.current[family] else {
            XCTFail("no \(family) size for a \(WidgetSizes.screen) pt screen; the placed tile measures \(measured)")
            return
        }
        XCTAssertEqual(measured.width, expected.width, accuracy: 1, "\(family) width")
        XCTAssertEqual(measured.height, expected.height, accuracy: 1, "\(family) height")
    }

    private func attachScreen(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}

/// The families' drawn sizes as placed on iOS 26.5, keyed by the portrait
/// screen in points. The iPhone row's small, medium and circular sizes are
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
