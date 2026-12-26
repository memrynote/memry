import XCTest

@MainActor
final class CalendarReminderUITests: XCTestCase {
    func testAddAndRemoveAnEventReminder() throws {
        guard ProcessInfo.processInfo.environment["MEMRY_WIDGET_SIMULATOR"] == "1" else {
            throw XCTSkip("Calendar fixtures need a private tagged simulator")
        }
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-MEMRY_WIDGET_FIXTURE", "YES", "-MEMRY_HIDE_TIPS", "YES"]
        app.launch()
        let menu = app.buttons["Menu"].firstMatch
        XCTAssertTrue(menu.waitForExistence(timeout: 30))
        menu.tap()
        app.buttons["menu.calendar"].tap()
        let denyConsent = app.alerts.buttons["Don’t allow"].firstMatch
        if denyConsent.waitForExistence(timeout: 2) { denyConsent.tap() }

        let addEvent = app.buttons["calendar.add"].firstMatch
        XCTAssertTrue(addEvent.waitForExistence(timeout: 10))
        addEvent.tap()
        let keyboardTutorial = app.buttons["Continue"].firstMatch
        if keyboardTutorial.waitForExistence(timeout: 3), keyboardTutorial.isHittable {
            keyboardTutorial.tap()
        }
        let addReminder = app.buttons["calendar.editor.reminder.add"].firstMatch
        for _ in 0 ..< 4 where !addReminder.isHittable { app.swipeUp() }
        XCTAssertTrue(addReminder.isHittable)
        addReminder.tap()
        app.buttons["15 min before"].firstMatch.tap()
        let decline = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.buttons["Don’t Allow"].firstMatch
        if decline.waitForExistence(timeout: 3) { decline.tap() }
        let remove = app.buttons["calendar.editor.reminder.remove.15"].firstMatch
        XCTAssertTrue(remove.waitForExistence(timeout: 5))
        for _ in 0 ..< 4 where !remove.isHittable { app.swipeUp() }
        XCTAssertTrue(remove.isHittable)
        let screenshot = XCTAttachment(screenshot: app.screenshot())
        screenshot.name = "event-reminder-editor"
        screenshot.lifetime = .keepAlways
        add(screenshot)
        remove.tap()
        XCTAssertFalse(remove.exists)
        XCTAssertTrue(addReminder.isHittable)
    }
}
