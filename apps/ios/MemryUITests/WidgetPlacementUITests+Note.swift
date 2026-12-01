import XCTest

// #4929. The Note widget on the Home Screen against the seeded vault
// (`-MEMRY_WIDGET_FIXTURE YES`): a new tile asks for a note, the edit sheet
// lists the seeded bookmarks first (a `String` parameter's options are a menu
// with no search field on iOS 26.5, #4929), the chosen note waits for the app and then shows its title and the
// start of its text, a rename in the app reaches the tile, the tile opens the
// note from a terminated app, and deleting the note says so. #6212: text
// typed into Find narrows the Note options.
extension WidgetPlacementUITests {
    private static let chosen = "Fixture travel ideas"

    /// Text typed into Find narrows the Note options to the titles holding
    /// it, whatever its case. It finds a note `testNoteSmall` does not choose:
    /// a note a placed tile showed stays in `notes.json`, and that test needs
    /// its note not loaded yet.
    func testNoteFind() {
        let found = "Fixture recipes"
        board.clearHomeScreen()
        let tile = board.add("Note", family: "Small")
        board.openEditor(tile)
        board.type("RECIPE", into: "Find")
        board.showOptions("Note")
        XCTAssertTrue(board.showsOption(found), "the Note options have no \(found)")
        for name in ["Bookmarks", "Fixture roadmap", "Fixture reading list", Self.chosen] {
            XCTAssertFalse(
                board.springboard.descendants(matching: .any)[name].firstMatch.exists,
                "Find RECIPE still offers \(name)"
            )
        }
        attachScreen("note-small-find")
        board.pick(found, parameter: "Note")

        // Opening and leaving the app writes the placed note: the found one.
        app.launch()
        XCTAssertTrue(app.buttons["Notes"].firstMatch.waitForExistence(timeout: 60))
        XCUIDevice.shared.press(.home)
        board.showFirstPage()
        XCTAssertTrue(waitForText(tile, found), "the tile has no title: \(board.texts(in: tile))")
        attachScreen("note-small-found")
    }

    func testNoteSmall() {
        board.clearHomeScreen()
        let tile = board.add("Note", family: "Small")
        assertSize(board.content(of: tile).size, "small")
        XCTAssertTrue(waitForText(tile, "Choose a note"), "a new tile asks for nothing: \(board.texts(in: tile))")
        attachScreen("note-small-unchosen")

        board.openOptions(tile, parameter: "Note")
        for name in ["Bookmarks", "Fixture roadmap", "Fixture reading list", "Recent", Self.chosen] {
            XCTAssertTrue(board.showsOption(name), "the Note options have no \(name)")
        }
        let bookmark = board.springboard.buttons["Fixture reading list"].firstMatch
        let recent = board.springboard.buttons["Fixture recipes"].firstMatch
        XCTAssertLessThan(bookmark.frame.minY, recent.frame.minY, "the bookmarks are not listed first")
        attachScreen("note-small-options")
        board.pick(Self.chosen, parameter: "Note")
        XCTAssertTrue(waitForText(tile, "Open Memry to load this note"), "the chosen note does not wait for the app")
        attachScreen("note-small-waiting")

        // Opening and leaving the app writes the placed note.
        app.launch()
        XCTAssertTrue(app.buttons["Notes"].firstMatch.waitForExistence(timeout: 60))
        XCUIDevice.shared.press(.home)
        board.showFirstPage()
        XCTAssertTrue(waitForText(tile, Self.chosen), "the tile has no title: \(board.texts(in: tile))")
        let excerpt = board.texts(in: tile).first { $0.hasPrefix("\(Self.chosen) body:") } ?? ""
        XCTAssertTrue(excerpt.hasSuffix("..."), "the excerpt is not cut: \(excerpt)")
        XCTAssertFalse(excerpt.contains("stays in the vault"), "more than 100 characters left the vault: \(excerpt)")
        attachScreen("note-small-note")

        // A rename in the app reaches the tile once the app leaves.
        app.launch()
        noteRow().tap()
        let title = app.textFields["Title"].firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 30), "the note has no title field")
        title.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.5)).tap()
        title.typeText(" edited")
        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCUIDevice.shared.press(.home)
        board.showFirstPage()
        XCTAssertTrue(waitForText(tile, "\(Self.chosen) edited"), "the rename did not reach the tile")
        attachScreen("note-small-renamed")

        // The tile opens the note from a terminated app.
        app.terminate()
        board.tap(tile, at: CGVector(dx: 0.5, dy: 0.5))
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30), "the tile did not open the app")
        XCTAssertTrue(title.waitForExistence(timeout: 30), "the tile did not open a note")
        XCTAssertEqual(title.value as? String, "\(Self.chosen) edited", "the tile opened another note")
        attachScreen("note-small-opened")

        // Deleting the note says so on the tile.
        app.navigationBars.buttons.element(boundBy: 0).tap()
        let row = noteRow()
        row.swipeLeft()
        app.buttons["Delete"].firstMatch.tap()
        let confirm = app.sheets.buttons["Delete"].firstMatch
        if confirm.waitForExistence(timeout: 5) { confirm.tap() }
        XCTAssertTrue(row.waitForNonExistence(timeout: 30), "the note was not deleted")
        XCUIDevice.shared.press(.home)
        board.showFirstPage()
        XCTAssertTrue(waitForText(tile, "This note is no longer available"), "the tile: \(board.texts(in: tile))")
        attachScreen("note-small-missing")
    }

    /// The chosen note's row in its folder on the Notes tab.
    private func noteRow() -> XCUIElement {
        let notes = app.buttons["Notes"].firstMatch
        XCTAssertTrue(notes.waitForExistence(timeout: 60), "no Notes tab")
        // A tap on the selected tab returns to its root.
        notes.tap()
        let folder = app.staticTexts["Fixture Personal"].firstMatch
        XCTAssertTrue(folder.waitForExistence(timeout: 30), "no Fixture Personal folder")
        folder.tap()
        let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", Self.chosen)).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 30), "no \(Self.chosen) row")
        return row
    }
}
