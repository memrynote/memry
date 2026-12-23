import XCTest

// Run on a fresh, signed-out fixture simulator.
@MainActor
final class QuickOpenUITests: XCTestCase {
    let app = XCUIApplication()

    override func setUp() async throws {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
    }

    func testPullingTheNotesListDownOpensQuickOpen() throws {
        try openTab("Notes")
        let palette = app.descendants(matching: .any)["search.palette"]

        pull(by: 0.06)
        XCTAssertFalse(palette.waitForExistence(timeout: 2), "a short pull opened Quick Open")

        pull(by: 0.4)
        XCTAssertTrue(palette.waitForExistence(timeout: 5), "the pull did not open Quick Open")
        let field = app.textFields["search.palette.field"]
        XCTAssertTrue(field.exists)
        let recents = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'quickOpen.recent.'"))
        XCTAssertTrue(recents.firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(recents.firstMatch.isSelected)
        let clear = app.buttons["search.clear"]
        XCTAssertFalse(clear.exists)
        field.typeText("fixture")
        let hit = app.buttons["search.result.note"].firstMatch
        XCTAssertTrue(hit.waitForExistence(timeout: 10))
        XCTAssertFalse(hit.isSelected)
        field.typeText("zzzznotfound")
        XCTAssertTrue(app.staticTexts["Check the spelling or try another word."].waitForExistence(timeout: 5))
        clear.tap()
        XCTAssertTrue(recents.firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(clear.exists)
        app.buttons["search.close"].tap()
        XCTAssertTrue(palette.waitForNonExistence(timeout: 5))
    }

    func testRotationKeepsTheQueryAndResultsAboveTheKeyboard() throws {
        launchFixture()
        app.primeCommandKeys()
        app.typeKey("k", modifierFlags: .command)
        let field = app.textFields["search.palette.field"]
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        field.typeText("fixture")
        let hit = app.buttons["search.result.note"].firstMatch
        XCTAssertTrue(hit.waitForExistence(timeout: 10))
        defer { XCUIDevice.shared.orientation = .portrait }
        for orientation in [UIDeviceOrientation.portrait, .landscapeLeft] {
            XCUIDevice.shared.orientation = orientation
            let window = app.windows.firstMatch
            let rotated = NSPredicate { _, _ in
                let frame = window.frame
                return orientation.isLandscape ? frame.width > frame.height : frame.height > frame.width
            }
            let wait = XCTNSPredicateExpectation(predicate: rotated, object: nil)
            XCTAssertEqual(XCTWaiter().wait(for: [wait], timeout: 10), .completed)
            XCTAssertEqual(field.value as? String, "fixture")
            XCTAssertTrue(hit.isHittable)
            let keyboard = app.keyboards.firstMatch
            if keyboard.exists {
                XCTAssertLessThanOrEqual(app.scrollViews["search.results"].firstMatch.frame.maxY, keyboard.frame.minY + 1)
            }
            let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
            shot.name = orientation.isLandscape ? "results-landscape" : "results-portrait"
            shot.lifetime = .keepAlways
            add(shot)
        }
    }

    func testPullInOpenNoteAndFocusedEditor() throws {
        try openTab("Notes")
        pull(by: 0.4)
        let field = app.textFields["search.palette.field"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.typeText("Fixture roadmap")
        let hit = app.buttons["search.result.note"].firstMatch
        XCTAssertTrue(hit.waitForExistence(timeout: 10))
        hit.tap()
        let block = app.textViews.matching(NSPredicate(format: "identifier BEGINSWITH 'note.block.'")).firstMatch
        XCTAssertTrue(block.waitForExistence(timeout: 10))
        app.buttons["find.close"].firstMatch.tap()
        checkPull("note")
        block.tap()
        XCTAssertTrue(NSPredicate(format: "hasKeyboardFocus == true").evaluate(with: block))
        checkPull("editor", from: block.frame.midY / app.frame.height)
    }

    func testPullInLongNoteScrollsUntilTheTop() throws {
        try openTab("Notes")
        app.buttons["notes.addButton"].firstMatch.tap()
        let title = app.textFields["Title"].firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 10))
        title.typeText("Tall page\n")
        let blocks = app.textViews.matching(NSPredicate(format: "identifier BEGINSWITH 'note.block.'"))
        XCTAssertTrue(blocks.firstMatch.waitForExistence(timeout: 10))
        app.typeText(String(repeating: "Line\n", count: 40))
        app.swipeUp()
        XCTAssertFalse(title.isHittable)
        capture("long-note-scrolled")
        pull(by: 0.4)
        XCTAssertFalse(app.textFields["search.palette.field"].waitForExistence(timeout: 2))
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.14, dy: 0.04)).tap()
        XCTAssertTrue(title.wait(for: \.isHittable, toEqual: true, timeout: 5))
        checkPull("long-note")
    }

    func testPullInTaskDetail() throws {
        try openTab("Tasks")
        openRow("tasks.row.", detail: "tasks.detail")
        checkPull("task", from: 0.2)
    }

    func testPullInInboxDetail() throws {
        try openTab("Inbox")
        openRow("inbox.row.", detail: "inbox.detail.title")
        checkPull("inbox")
    }

    private func openRow(_ prefix: String, detail: String) {
        let elements = app.descendants(matching: .any)
        if elements[detail].firstMatch.exists { app.buttons["BackButton"].firstMatch.tap() }
        let row = elements.matching(NSPredicate(format: "identifier BEGINSWITH %@", prefix)).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        XCTAssertTrue(elements[detail].firstMatch.waitForExistence(timeout: 10))
    }

    func testPullInJournalDay() throws {
        try openTab("Journal")
        let header = app.descendants(matching: .any)["journal.day.header"].firstMatch
        if !header.waitForExistence(timeout: 3) {
            let today = Calendar.current.dateComponents([.year, .month, .day], from: Date())
            let month = app.buttons["journal.year.month.\(today.month!)"].firstMatch
            if month.exists { month.tap() }
            let key = String(format: "%04d-%02d-%02d", today.year!, today.month!, today.day!)
            let cell = app.buttons["journal.month.day.\(key)"].firstMatch
            XCTAssertTrue(cell.waitForExistence(timeout: 5))
            cell.tap()
        }
        XCTAssertTrue(header.waitForExistence(timeout: 10))
        checkPull("journal")
    }

    func testPullFromCalendarStripAboveScrolledHours() throws {
        try openTab("Menu")
        app.buttons["menu.calendar"].firstMatch.tap()
        let day = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'calendar.day.'")).firstMatch
        XCTAssertTrue(day.waitForExistence(timeout: 10))
        app.swipeUp()
        checkPull("calendar", from: 0.18)
        checkPull("week-strip", from: 0.26)
        checkPull("all-day", from: 0.35)
    }

    private func checkPull(_ name: String, from start: CGFloat = 0.3) {
        capture(name)
        pull(by: 0.4, from: start)
        let field = app.textFields["search.palette.field"]
        XCTAssertTrue(field.waitForExistence(timeout: 5), name)
        field.typeText("fixture")
        XCTAssertEqual(field.value as? String, "fixture")
        capture(name + "-search")
        app.buttons["search.close"].tap()
        XCTAssertTrue(field.waitForNonExistence(timeout: 5))
    }

    private func capture(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    private func pull(by fraction: CGFloat, from y: CGFloat = 0.3) {
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: y))
        start.press(
            forDuration: 0.1,
            thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: y + fraction)),
            withVelocity: .slow,
            thenHoldForDuration: 0.3
        )
    }

    private func launchFixture() {
        app.launchArguments = ["-MEMRY_HIDE_TIPS", "YES", "-MEMRY_WIDGET_FIXTURE", "YES"]
        app.launch()
    }

    private func openTab(_ title: String) throws {
        launchFixture()
        let tab = app.buttons[title].firstMatch
        let signIn = app.descendants(matching: .any).matching(NSPredicate(
            format: "label IN {'Sign in to Memry', 'Already have an account? Sign in'}"
        )).firstMatch
        // A restored note page hides the tab bar: back out of it.
        let back = app.buttons["BackButton"]
        let deadline = Date().addingTimeInterval(60)
        while Date() < deadline, !(tab.exists && tab.isHittable) {
            if signIn.exists { return XCTFail("The local fixture did not open.") }
            if back.exists, back.isHittable { back.tap() }
            Thread.sleep(forTimeInterval: 0.5)
        }
        tab.tap()
    }
}
