import XCTest

// The app's shortcuts from outside it. The Home Screen icon's long-press menu
// opens each item's destination from a terminated app (the scene's connection
// options) and from the background (`windowScene(_:performActionFor:)`). The
// App Shortcuts run from the Shortcuts app, which lists the same registration
// Spotlight's top hit reads; the simulator's Spotlight shows no top-hit
// shortcuts for any app, so that row stays a device check.
//
// **Preconditions:** the app has run once and holds an open vault. A local
// vault ("Start on this iPhone") is enough. "New Note" creates a note, so
// prefer a tagged simulator with a local vault over a signed-in one.
@MainActor
final class AppShortcutsUITests: XCTestCase {
    private let app = XCUIApplication()
    private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")

    private let homeItems: [(title: String, destination: [String])] = [
        ("Quick Capture", ["capture.field"]),
        ("New Note", ["note.read"]),
        ("Today's Journal", ["journal.day"]),
        ("New Task", ["tasks.composer"])
    ]

    override func setUp() async throws {
        continueAfterFailure = false
    }

    func testEachHomeScreenItemOpensItsDestinationFromATerminatedApp() throws {
        try launchToVault()
        for (title, destination) in homeItems {
            app.terminate()
            pickFromIcon(title)
            XCTAssertTrue(app.wait(for: .runningForeground, timeout: 20), "\(title) did not open the app")
            XCTAssertTrue(waitForAny(destination, timeout: 25), "\(title) did not open \(destination)")
            attach("home-quick-action-\(title)")
        }
    }

    func testHomeScreenItemOpensItsDestinationFromTheBackground() throws {
        try launchToVault()
        XCUIDevice.shared.press(.home)
        let foreground = XCUIApplication.State.runningForeground.rawValue
        let left = XCTNSPredicateExpectation(predicate: NSPredicate(format: "state != %d", foreground), object: app)
        XCTAssertEqual(XCTWaiter().wait(for: [left], timeout: 10), .completed, "the app stayed in the foreground")
        pickFromIcon("Quick Capture")
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 20), "Quick Capture did not bring the app back")
        XCTAssertTrue(waitForAny(["capture.field"], timeout: 25), "Quick Capture did not open capture.field")
        attach("home-quick-action-background")
    }

    func testShortcutsAppRunsQuickCapture() throws {
        try launchToVault()
        app.terminate()
        let shortcuts = XCUIApplication(bundleIdentifier: "com.apple.shortcuts")
        shortcuts.launch()
        // A fresh simulator shows "What's New" over the last tab it opened.
        let welcome = shortcuts.buttons["Continue"].firstMatch
        if welcome.waitForExistence(timeout: 5) { welcome.tap() }
        let library = shortcuts.descendants(matching: .any)
            .matching(NSPredicate(format: "label == 'MemryNote'")).firstMatch
        if !library.waitForExistence(timeout: 5) { shortcuts.navigationBars.buttons.firstMatch.tap() }
        XCTAssertTrue(library.waitForExistence(timeout: 10), "the Shortcuts library lists no MemryNote")
        library.tap()
        let titles = ["Quick Capture", "New Note", "Today's Journal", "New Task", "Search", "Inbox"]
        for title in titles {
            let tile = shortcuts.otherElements[title].firstMatch
            XCTAssertTrue(tile.waitForExistence(timeout: 10), "Shortcuts lists no \(title)")
        }
        attach("shortcuts-app-memrynote")
        shortcuts.otherElements["Quick Capture"].firstMatch.tap()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 20), "Quick Capture did not open the app")
        XCTAssertTrue(waitForAny(["capture.field"], timeout: 25), "Quick Capture did not open capture.field")
        attach("shortcuts-app-quick-capture")
    }
}

private extension AppShortcutsUITests {
    func launchToVault() throws {
        app.launchArguments = ["-MEMRY_HIDE_TIPS", "YES"]
        app.launch()
        let onboarding = app.buttons["Get started"].firstMatch
        let deadline = Date().addingTimeInterval(60)
        while Date() < deadline {
            if onboarding.exists { throw XCTSkip("No vault: start one on this iPhone first.") }
            if app.tabBars.firstMatch.exists || app.buttons["Notes"].exists { return }
            sleep(1)
        }
        XCTFail("Vault shell did not open")
    }

    /// Long-presses the app's icon and taps `title` in its menu. The icon may
    /// sit on any Home Screen page, so it swipes until one shows it.
    func pickFromIcon(_ title: String) {
        XCUIDevice.shared.press(.home)
        XCUIDevice.shared.press(.home)
        let icon = springboard.icons.matching(NSPredicate(
            format: "identifier == 'MemryNote' AND NOT (value BEGINSWITH 'Widget')"
        )).firstMatch
        for _ in 0..<5 where !icon.isHittable { springboard.swipeLeft() }
        XCTAssertTrue(icon.isHittable, "the Home Screen shows no MemryNote icon")
        icon.press(forDuration: 1.2)
        let item = springboard.buttons[title].firstMatch
        XCTAssertTrue(item.waitForExistence(timeout: 10), "the icon's menu has no \(title)")
        if title == homeItems[0].title { attach("home-quick-action-menu") }
        item.tap()
    }

    func waitForAny(_ identifiers: [String], timeout: TimeInterval) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        repeat {
            if identifiers.contains(where: { app.descendants(matching: .any)[$0].firstMatch.exists }) { return true }
            RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        } while Date() < deadline
        return false
    }

    func attach(_ name: String) {
        // Lets the launch zoom and the sheet finish before the screenshot.
        sleep(2)
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
