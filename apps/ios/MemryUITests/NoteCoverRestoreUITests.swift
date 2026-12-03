import XCTest

// #6674: a cold launch restored into a note with a cover draws the title
// below the cover band on the first frame, at the top and at a restored
// offset.
//
// **Precondition:** the simulator is signed in to the staging test account
// with vault `Personal` synced, as `NotesUITests` needs; it opens the seeded
// note "Grandma's strawberry shortcake", which has an image cover. A test
// that cannot find it skips, and a skip is not a pass.
@MainActor
final class NoteCoverRestoreUITests: XCTestCase {
    private let app = XCUIApplication()
    private let noteTitle = "Grandma's strawberry shortcake"

    override func setUp() async throws {
        continueAfterFailure = false
    }

    func testTheTitleStartsBelowTheCoverAfterAColdLaunchAtTheTop() throws {
        try openCoverNote()
        try relaunchAndCheck()
    }

    func testTheTitleStartsBelowTheCoverAfterAColdLaunchMidPage() throws {
        try openCoverNote()
        let page = app.scrollViews["note.read"]
        // Far enough to leave an offset to restore, near enough that the
        // title and the band's lower edge stay on screen.
        page.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.7))
            .press(forDuration: 0.1, thenDragTo: page.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.6)))
        try relaunchAndCheck()
    }

    private var title: XCUIElement { app.textFields.matching(NSPredicate(format: "value == %@", noteTitle)).firstMatch }
    private var cover: XCUIElement {
        app.otherElements.matching(NSPredicate(format: "label BEGINSWITH 'Cover'")).firstMatch
    }

    private func openCoverNote() throws {
        app.launchArguments = ["-MEMRY_HIDE_TIPS", "YES"]
        app.launch()
        let search = app.buttons["search.open"].firstMatch
        let back = app.buttons["BackButton"]
        let signIn = app.descendants(matching: .any).matching(NSPredicate(
            format: "label IN {'Sign in to Memry', 'Already have an account? Sign in'}"
        )).firstMatch
        let deadline = Date().addingTimeInterval(60)
        while Date() < deadline, !(search.exists && search.isHittable) {
            if signIn.exists { throw XCTSkip("Signed out: sign in to the staging test account first.") }
            // A launch restores the last page; back out of it to the list.
            if back.exists, back.isHittable { back.tap() }
            if app.buttons["Notes"].firstMatch.isHittable { app.buttons["Notes"].firstMatch.tap() }
            Thread.sleep(forTimeInterval: 0.5)
        }
        search.tap()
        app.typeText("strawberry")
        let row = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", noteTitle)).firstMatch
        guard row.waitForExistence(timeout: 15) else { throw XCTSkip("Vault Personal has no \(noteTitle).") }
        row.tap()
        XCTAssertTrue(cover.waitForExistence(timeout: 15), "the note has no cover")
        XCTAssertTrue(title.waitForExistence(timeout: 15))
    }

    /// Backgrounds the app, kills it, and launches it into the restored
    /// note. The scroll offset is written as the scene leaves the
    /// foreground, so the kill comes after it, as a swipe-away does.
    private func relaunchAndCheck() throws {
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(app.wait(for: .runningBackground, timeout: 10))
        app.terminate()
        app.launch()
        XCTAssertTrue(title.waitForExistence(timeout: 30), "the launch did not restore the note")
        XCTAssertTrue(cover.waitForExistence(timeout: 15), "the restored note has no cover")
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.lifetime = .keepAlways
        add(shot)
        XCTAssertGreaterThanOrEqual(
            title.frame.minY, cover.frame.maxY - 1,
            "the title starts above the cover's lower edge: title \(title.frame), cover \(cover.frame)"
        )
    }
}
