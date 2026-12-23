import XCTest

// #7371: with iPad's floating keyboard, a bar kept above the keys stays at the
// bottom of its column, and goes back above the keys once they dock.
//
// **Precondition:** an iPad simulator with a vault open (the staging test
// account, or the free vault on this device), its software keyboard showing
// (I/O › Keyboard › Connect Hardware Keyboard off). A run that lands on
// sign-in, on an iPhone or on a hardware keyboard skips; a skip is not a pass.
// Each test leaves the keys docked, also after a failure.
@MainActor
final class FloatingKeyboardUITests: XCTestCase {
    let app = XCUIApplication()

    override func setUp() async throws {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .landscapeLeft
    }

    override func tearDown() async throws {
        XCUIDevice.shared.orientation = .portrait
    }

    func testTheInboxComposerStaysAtTheBottomUnderFloatingKeys() throws {
        try open("Inbox")
        let add = app.buttons["inbox.addButton"].firstMatch
        XCTAssertTrue(add.waitForExistence(timeout: 20), "the Inbox + did not show")
        add.tap()
        let composer = element("inbox.composer")
        XCTAssertTrue(composer.waitForExistence(timeout: 10))
        try checkStaysDown(composer)
    }

    func testTheTasksComposerStaysAtTheBottomUnderFloatingKeys() throws {
        try open("Tasks")
        let add = app.buttons["tasks.addButton"].firstMatch
        XCTAssertTrue(add.waitForExistence(timeout: 20), "the Tasks + did not show")
        add.tap()
        let composer = element("tasks.composer")
        XCTAssertTrue(composer.waitForExistence(timeout: 10))
        try checkStaysDown(composer)
    }

    // MARK: Steps

    /// `bar` sits at the bottom of the window while the keys float, and
    /// above them once they dock.
    private func checkStaysDown(_ bar: XCUIElement) throws {
        let keys = app.keyboards.firstMatch
        guard keys.waitForExistence(timeout: 5) else {
            throw XCTSkip("No software keyboard: disconnect the hardware keyboard.")
        }
        addTeardownBlock { [self] in setKeys(floating: false) }
        let window = app.windows.firstMatch.frame

        setKeys(floating: true)
        attach("floating")
        XCTAssertGreaterThan(bar.frame.maxY, window.maxY - 60, "the bar rose with the keys floating: \(bar.frame)")

        setKeys(floating: false)
        attach("docked")
        XCTAssertLessThanOrEqual(bar.frame.maxY, keys.frame.minY + 1, "the bar is under the docked keys: \(bar.frame)")
    }

    /// Pinches the keys in to float them, until they do. Docks them by
    /// pinching out or by dragging their handle to the bottom edge, in turn:
    /// neither docks them every time.
    private func setKeys(floating: Bool) {
        let keys = app.keyboards.firstMatch
        guard keys.exists else { return }
        let width = app.windows.firstMatch.frame.width
        for attempt in 0 ..< 6 where (keys.frame.width < width) != floating {
            if floating {
                keys.pinch(withScale: 0.4, velocity: -1)
            } else if attempt.isMultiple(of: 2) {
                keys.pinch(withScale: 3, velocity: 1)
            } else {
                // The handle sits below the frame XCUITest reports for the keys.
                let handle = keys.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 1.12))
                let bottom = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 1))
                handle.press(forDuration: 0.3, thenDragTo: bottom)
            }
            _ = waitUntil { (keys.frame.width < width) == floating }
        }
        XCTAssertEqual(keys.frame.width < width, floating, "the keys did not \(floating ? "float" : "dock")")
        // The column lays out after the keys settle.
        Thread.sleep(forTimeInterval: 1)
    }

    private func open(_ page: String) throws {
        app.launchArguments = ["-MEMRY_HIDE_TIPS", "YES"]
        app.launch()
        let signIn = app.descendants(matching: .any).matching(NSPredicate(
            format: "label IN {'Sign in to Memry', 'Already have an account? Sign in'}"
        )).firstMatch
        let row = sidebarRow(page)
        let deadline = Date().addingTimeInterval(90)
        while Date() < deadline, !row.exists {
            if signIn.exists { throw XCTSkip("Signed out: open a vault on this simulator first.") }
            if app.buttons["Menu"].exists { throw XCTSkip("Compact width: run on an iPad simulator.") }
            Thread.sleep(forTimeInterval: 0.5)
        }
        XCTAssertTrue(row.exists, "the sidebar did not show")
        row.tap()
    }

    private func sidebarRow(_ title: String) -> XCUIElement {
        app.collectionViews.containing(.any, identifier: "magnifyingglass").firstMatch
            .cells.matching(NSPredicate(format: "label BEGINSWITH %@", title)).firstMatch
    }

    private func element(_ identifier: String) -> XCUIElement {
        app.descendants(matching: .any)[identifier].firstMatch
    }

    private func waitUntil(timeout: TimeInterval = 3, _ condition: () -> Bool) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if condition() { return true }
            Thread.sleep(forTimeInterval: 0.2)
        }
        return condition()
    }

    private func attach(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
