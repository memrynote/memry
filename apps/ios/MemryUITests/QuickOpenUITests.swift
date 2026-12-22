import XCTest

// Run on a fresh, signed-out tagged simulator. This uses the real local
// fixture vault, never the shared staging account.
@MainActor
final class QuickOpenUITests: XCTestCase {
    private let app = XCUIApplication()
    private var all: XCUIElementQuery { app.descendants(matching: .any) }
    private var field: XCUIElement { app.textFields["search.palette.field"] }
    private var historyNotes: XCUIElementQuery { app.buttons.matching(identifier: "search.recent.note") }

    override func setUp() async throws {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
    }

    func testFallbackSearchAndPersistentNoteAndDayHistory() throws {
        launchNotes()
        pull(0.06)
        XCTAssertFalse(field.waitForExistence(timeout: 2), "A short pull must not open Quick Open")
        pull(0.4)
        XCTAssertTrue(field.waitForExistence(timeout: 8), "A long pull from the Notes list must open Quick Open")
        let keyboardTip = app.buttons["Continue"].firstMatch
        if keyboardTip.isHittable { keyboardTip.tap() }
        XCTAssertTrue(historyNotes.firstMatch.waitForExistence(timeout: 10), "A fresh vault must show modified notes")
        XCTAssertTrue(historyNotes.firstMatch.label.contains("Fixture "))
        XCTAssertFalse(app.buttons["search.recent.journal"].firstMatch.exists)
        XCTAssertFalse(app.buttons["search.recent.clear"].exists)
        capture("fallback")

        field.typeText("Fixture roadmap")
        let hit = app.buttons.matching(identifier: "search.result.note").matching(
            NSPredicate(format: "label CONTAINS %@", "Fixture roadmap")
        ).firstMatch
        XCTAssertTrue(hit.waitForExistence(timeout: 30), "The pulled palette must accept text and find a real note")
        capture("search-result")
        hit.tap()
        XCTAssertTrue(field.waitForNonExistence(timeout: 5))
        XCTAssertTrue(all["note.read"].firstMatch.waitForExistence(timeout: 10))
        let findClose = app.buttons["find.close"].firstMatch
        if findClose.isHittable { findClose.tap() }
        XCTAssertTrue(app.textFields["Title"].firstMatch.waitForExistence(timeout: 10))

        app.open(URL(string: "memry://journal/today")!)
        XCTAssertTrue(all["journal.day.header"].firstMatch.waitForExistence(timeout: 15))
        pull(0.4)
        XCTAssertTrue(field.waitForExistence(timeout: 8), "A pull on a journal day must open the same palette")
        let journal = app.buttons["search.recent.journal"].firstMatch
        XCTAssertTrue(journal.waitForExistence(timeout: 10), "The visible, written day must be in local history")
        XCTAssertEqual(app.buttons.matching(identifier: "search.recent.journal").count, 1, "Prefetched days must not be recorded")
        XCTAssertTrue(historyNotes.firstMatch.label.contains("Fixture roadmap"))
        XCTAssertEqual(historyNotes.count, 1, "The open and its search reason must not duplicate the note")
        app.buttons["search.recent.clear"].tap()
        XCTAssertTrue(app.buttons["search.recent.clear"].waitForNonExistence(timeout: 5))
        XCTAssertTrue(historyNotes.firstMatch.label.contains("Fixture roadmap"), "Clearing searches must not clear local opens")
        capture("opened-note-and-day")

        app.terminate()
        launchNotes()
        app.open(URL(string: "memry://search")!)
        XCTAssertTrue(field.waitForExistence(timeout: 8))
        XCTAssertTrue(journal.waitForExistence(timeout: 10), "The open must survive a process restart")
        XCTAssertTrue(historyNotes.firstMatch.label.contains("Fixture roadmap"))
        journal.tap()
        XCTAssertTrue(field.waitForNonExistence(timeout: 5))
        XCTAssertTrue(all["journal.day.header"].firstMatch.waitForExistence(timeout: 10))
    }

    func testPullStartingBelowTheTopOnlyScrollsTheNote() throws {
        launchNotes()
        app.buttons["notes.addButton"].firstMatch.tap()
        let title = app.textFields["Title"].firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 10))
        let name = "Quick Open tall \(UUID().uuidString.prefix(8))"
        title.typeText("\(name)\n")
        let block = app.textViews.matching(NSPredicate(format: "identifier BEGINSWITH 'note.block.'")).firstMatch
        XCTAssertTrue(block.waitForExistence(timeout: 10))
        app.typeText(String(repeating: "Line\n", count: 40))

        // Reopen without the editor's keyboard and caret scroll adjustments.
        app.buttons["BackButton"].firstMatch.tap()
        app.open(URL(string: "memry://search")!)
        let recent = historyNotes.matching(NSPredicate(format: "label CONTAINS %@", name)).firstMatch
        XCTAssertTrue(recent.waitForExistence(timeout: 10))
        recent.tap()
        XCTAssertTrue(field.waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5))
        for _ in 0..<8 {
            if title.isHittable { break }
            drag(from: 0.29, to: 0.75)
            XCTAssertFalse(field.exists, "A pull from below the top must not open Quick Open")
        }
        XCTAssertTrue(title.wait(for: \.isHittable, toEqual: true, timeout: 5), "The initial drags must return the editor to the title")
        drag(from: 0.29, to: 0.42)
        let topY = title.frame.midY
        drag(from: 0.51, to: 0.34)
        XCTAssertLessThan(title.frame.midY, topY - 20, "The note must move below the top before the downward gesture")

        pull(0.55)
        XCTAssertFalse(field.waitForExistence(timeout: 2), "A drag starting below the top must only scroll")
        XCTAssertTrue(title.wait(for: \.isHittable, toEqual: true, timeout: 5), "The drag must have reached the top")
        XCTAssertEqual(title.frame.midY, topY, accuracy: 14)
        pull(0.4)
        XCTAssertTrue(field.waitForExistence(timeout: 8), "A new pull starting at the top must open Quick Open")
        capture("top-guard")
    }

    func testUnavailableIndexKeepsModifiedNotesOnEmptyQuery() throws {
        try openWithUnavailableIndex()
        app.buttons["search.clear"].tap()
        XCTAssertTrue(historyNotes.firstMatch.waitForExistence(timeout: 8), "A fresh fixture must still show modified notes")
        XCTAssertTrue(historyNotes.firstMatch.label.contains("Fixture "))
        XCTAssertGreaterThan(historyNotes.count, 1, "A fixture with no recorded opens falls back to several modified notes")
        capture("unavailable-index-fallback")
    }

    func testUnavailableIndexReturnOnlyOpensAnActionableRow() throws {
        try openWithUnavailableIndex()
        field.typeText("\n")
        XCTAssertFalse(field.waitForNonExistence(timeout: 2), "Return must not route through hidden history")

        app.buttons["search.clear"].tap()
        let row = historyNotes.firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 8))
        let label = row.label
        capture("unavailable-index-local-open")
        field.typeText("\n")
        XCTAssertTrue(field.waitForNonExistence(timeout: 5), "Return must open the visible recent")
        let title = app.textFields["Title"].firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 10))
        let opened = try XCTUnwrap(title.value as? String)
        XCTAssertFalse(opened.isEmpty)
        XCTAssertTrue(label.contains(opened), "The opened note must match the displayed row")
    }

    /// The host makes the tagged fixture's real index.db path unopenable.
    private func openWithUnavailableIndex() throws {
        try XCTSkipUnless(ProcessInfo.processInfo.environment["MEMRY_TEST_INDEX_UNAVAILABLE"] == "1")
        launchNotes()
        app.open(URL(string: "memry://search")!)
        XCTAssertTrue(field.waitForExistence(timeout: 8))
        let tip = app.buttons["Continue"].firstMatch
        if tip.isHittable { tip.tap() }
        field.typeText("Fixture roadmap")
        XCTAssertTrue(app.staticTexts["Search is not available"].firstMatch.waitForExistence(timeout: 10),
                      "The real index must fail to open while the fixture vault remains readable")
    }

    private func launchNotes() {
        app.launchArguments = ["-MEMRY_HIDE_TIPS", "YES", "-MEMRY_WIDGET_FIXTURE", "YES"]
        app.launch()
        app.open(URL(string: "memry://notes")!)
        XCTAssertTrue(all["notes.list"].firstMatch.waitForExistence(timeout: 60), "The local fixture vault must open")
    }

    private func pull(_ fraction: CGFloat) {
        drag(from: 0.29, to: 0.29 + fraction)
    }

    private func drag(from: CGFloat, to: CGFloat) {
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.50, dy: from))
        start.press(
            forDuration: 0.1,
            thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.50, dy: to)),
            withVelocity: .slow,
            thenHoldForDuration: 0.3
        )
    }

    private func capture(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
