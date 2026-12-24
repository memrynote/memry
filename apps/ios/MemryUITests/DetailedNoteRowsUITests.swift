import XCTest

/// Run on a fresh private, tagged simulator. Never sign this fixture vault in.
@MainActor
final class DetailedNoteRowsUITests: XCTestCase {
    func testDetailedRowsShowMetadataAndOpenTheNote() throws {
        guard ProcessInfo.processInfo.environment["MEMRY_WIDGET_SIMULATOR"] == "1" else {
            throw XCTSkip("Detailed note rows use a private fixture simulator")
        }
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-MEMRY_WIDGET_FIXTURE", "YES", "-MEMRY_HIDE_TIPS", "YES"]
        app.launch()
        let landscape = ProcessInfo.processInfo.environment["MEMRY_NOTE_ROWS_LANDSCAPE"] == "1"
        XCUIDevice.shared.orientation = landscape ? .landscapeLeft : .portrait
        defer { if landscape { XCUIDevice.shared.orientation = .portrait } }

        let notes = app.buttons["Notes"].firstMatch
        if !notes.waitForExistence(timeout: 5) {
            let back = app.buttons["BackButton"].firstMatch
            if back.waitForExistence(timeout: 10) { back.tap() }
        }
        XCTAssertTrue(notes.waitForExistence(timeout: 30))
        notes.tap()
        let menu = app.buttons["notes.viewMenu"].firstMatch
        XCTAssertTrue(menu.waitForExistence(timeout: 10))
        let folder = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Fixture Projects")).firstMatch
        XCTAssertTrue(folder.waitForExistence(timeout: 10))
        folder.tap()

        func choose(_ style: String) {
            menu.tap()
            let option = app.buttons[style].firstMatch
            if !option.waitForExistence(timeout: 2) {
                let picker = app.popUpButtons["Show notes as"].firstMatch
                XCTAssertTrue(picker.waitForExistence(timeout: 5))
                picker.tap()
            }
            XCTAssertTrue(option.waitForExistence(timeout: 5))
            option.tap()
        }

        choose("Compact")
        let title = "Fixture roadmap"
        XCTAssertTrue(app.buttons[title].firstMatch.waitForExistence(timeout: 5))
        choose("Detailed")
        let row = app.buttons.matching(NSPredicate(
            format: "label BEGINSWITH %@ AND label CONTAINS %@ AND label CONTAINS %@",
            title + ",", "#planning", title + " body:"
        )).firstMatch
        if !row.waitForExistence(timeout: 8) { app.swipeUp() }
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        XCTAssertTrue(row.label.contains("#work"))
        XCTAssertTrue(row.label.contains("Launch notes and review."))
        XCTAssertFalse(row.label.contains("[["))
        let date = try XCTUnwrap(row.label.split(separator: ",", maxSplits: 2).dropFirst().first)
        XCTAssertTrue(date.contains(where: \.isNumber), "Expected a date before the tags")
        let dateOnly = app.buttons.matching(NSPredicate(
            format: "label BEGINSWITH %@ AND label ENDSWITH %@", "Fixture meeting notes,", "@15 Jul, 2099"
        )).firstMatch
        XCTAssertTrue(dateOnly.waitForExistence(timeout: 5), "The date-only body should render a date, not an empty preview")
        if !row.isHittable { app.swipeUp() }
        let screenshot = XCTAttachment(screenshot: app.screenshot())
        screenshot.name = "detailed-note-rows"
        screenshot.lifetime = .keepAlways
        add(screenshot)
        row.coordinate(withNormalizedOffset: CGVector(dx: 0.55, dy: 0.82)).tap()
        XCTAssertTrue(app.descendants(matching: .any)["note.read"].firstMatch.waitForExistence(timeout: 15))
    }
}
