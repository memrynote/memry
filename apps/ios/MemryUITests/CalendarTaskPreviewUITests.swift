import XCTest

/// Opt in with `MEMRY_WIDGET_SIMULATOR=1` on a fresh, tagged, signed-out simulator.
@MainActor
final class CalendarTaskPreviewUITests: XCTestCase {
    private let app = XCUIApplication()
    private let title = "Fixture stretch"

    func testRecurringPreviewIsReadOnlyAcrossCalendarViews() throws {
        guard ProcessInfo.processInfo.environment["MEMRY_WIDGET_SIMULATOR"] == "1" else {
            throw XCTSkip("MEMRY_WIDGET_SIMULATOR=1 is not set; calendar fixtures run only on a tagged simulator")
        }
        continueAfterFailure = false
        app.launchArguments = ["-MEMRY_WIDGET_FIXTURE", "YES", "-MEMRY_HIDE_TIPS", "YES"]
        app.launch()
        let menu = app.buttons["Menu"].firstMatch
        XCTAssertTrue(menu.waitForExistence(timeout: 30))
        menu.tap()
        app.buttons["menu.calendar"].tap()
        let deny = app.alerts.buttons["Don’t allow"]
        if deny.waitForExistence(timeout: 2) { deny.tap() }

        let today = Date()
        let due = try XCTUnwrap(Calendar.current.date(byAdding: .day, value: 1, to: today))
        let next = try XCTUnwrap(Calendar.current.date(byAdding: .day, value: 2, to: today))
        app.buttons["calendar.titleMenu"].tap()
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Today,")).firstMatch.tap()
        pickView("Year")
        let year = element("calendar.year")
        if Calendar.current.component(.year, from: today) != Calendar.current.component(.year, from: next) {
            year.swipeLeft()
        }
        peek(next)
        let openDay = app.buttons["calendar.peek.openDay"]
        assertPassive(on: openDay, in: app, capture: "year-peek")
        openDay.tap()

        let grid = element("calendar.day.\(dayKey(next))")
        assertPassive(on: grid, in: grid, capture: "day-grid", drag: true)

        pickView("Month")
        let month = element("calendar.month")
        reveal(row(in: month, type: .staticText), in: month)
        assertPassive(on: month, in: month, capture: "month-agenda", drag: true)

        pickView("Year")
        if Calendar.current.component(.year, from: next) != Calendar.current.component(.year, from: due) {
            year.swipeRight()
        }
        peek(due)
        let realInPeek = row(in: app, type: .button)
        XCTAssertTrue(realInPeek.waitForExistence(timeout: 10))
        realInPeek.tap()
        let taskSheet = element("calendar.sheet.task")
        XCTAssertTrue(taskSheet.waitForExistence(timeout: 10))
        app.buttons["Close"].firstMatch.tap()

        pickView("Month")
        let realInAgenda = row(in: month, type: .button)
        reveal(realInAgenda, in: month)
        realInAgenda.press(forDuration: 0.8)
        XCTAssertTrue(app.buttons["Open"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Complete \(title)"].firstMatch.exists)
        app.buttons["Open"].firstMatch.tap()
        XCTAssertTrue(taskSheet.waitForExistence(timeout: 10))
        app.buttons["Close"].firstMatch.tap()

        pickView("Day")
        let realInGrid = row(in: element("calendar.day.\(dayKey(due))"), type: .button)
        XCTAssertTrue(realInGrid.waitForExistence(timeout: 10))
        let before = realInGrid.label
        dragDown(realInGrid)
        let moved = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label != %@", before), object: realInGrid)
        XCTAssertEqual(XCTWaiter.wait(for: [moved], timeout: 5), .completed)
        let undo = app.buttons["Undo"].firstMatch
        XCTAssertTrue(undo.waitForExistence(timeout: 5))
        undo.tap()
    }

    private func assertPassive(on surface: XCUIElement, in root: XCUIElement, capture: String, drag: Bool = false) {
        XCTAssertTrue(surface.waitForExistence(timeout: 10))
        let preview = row(in: root, type: .staticText)
        XCTAssertTrue(preview.waitForExistence(timeout: 10))
        XCTAssertTrue(preview.isHittable)
        XCTAssertFalse(row(in: root, type: .button).exists)
        let screenshot = XCTAttachment(screenshot: app.screenshot())
        screenshot.name = "calendar-preview-\(capture)"
        screenshot.lifetime = .keepAlways
        add(screenshot)

        let label = preview.label
        preview.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        XCTAssertTrue(surface.exists)
        XCTAssertFalse(element("calendar.sheet.task").exists)
        preview.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(forDuration: 0.8)
        XCTAssertFalse(app.buttons["Open"].firstMatch.isHittable)
        XCTAssertFalse(app.buttons.matching(identifier: "Complete \(title)").allElementsBoundByIndex.contains(where: \.isHittable))
        if drag { dragDown(preview) }
        XCTAssertTrue(surface.exists)
        XCTAssertEqual(preview.label, label)
        XCTAssertFalse(element("calendar.sheet.task").exists)
        XCTAssertFalse(element("calendar.composer").exists)
    }

    private func dragDown(_ row: XCUIElement) {
        let grip = row.coordinate(withNormalizedOffset: CGVector(dx: 0.6, dy: 0.5))
        grip.press(forDuration: 0.8, thenDragTo: grip.withOffset(CGVector(dx: 0, dy: 100)))
    }

    private func pickView(_ name: String) {
        app.buttons["calendar.titleMenu"].tap()
        app.buttons[name].firstMatch.tap()
    }

    private func peek(_ date: Date) {
        let year = element("calendar.year")
        let day = app.buttons["calendar.year.\(dayKey(date))"].firstMatch
        reveal(day, in: year)
        day.tap()
    }

    private func reveal(_ row: XCUIElement, in scroll: XCUIElement) {
        XCTAssertTrue(scroll.waitForExistence(timeout: 10))
        for _ in 0 ..< 5 where !row.isHittable { scroll.swipeUp() }
        XCTAssertTrue(row.isHittable)
    }

    private func element(_ id: String) -> XCUIElement { app.descendants(matching: .any)[id].firstMatch }

    private func row(in root: XCUIElement, type: XCUIElement.ElementType) -> XCUIElement {
        root.descendants(matching: type).matching(NSPredicate(format: "label BEGINSWITH %@", "Task, \(title),")).firstMatch
    }

    private func dayKey(_ date: Date) -> String {
        let fields = Calendar.current.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", fields.year ?? 0, fields.month ?? 0, fields.day ?? 0)
    }
}
