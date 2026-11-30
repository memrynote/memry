import XCTest

// #4928. The Notes widget on the Home Screen against the seeded vault
// (`-MEMRY_WIDGET_FIXTURE YES`): Recent rows open their notes, the edit sheet
// lists the folders and tags, a folder chosen there waits for the app and
// then lists what the folder screen lists, deleting the folder's notes in the
// app empties it, and Bookmarks list the seeded notes and journal day.
extension WidgetPlacementUITests {
    private static let projects = ["Fixture roadmap", "Fixture meeting notes", "Fixture launch checklist"]

    /// The tile's row links that name a seeded item, top to bottom.
    private func rows(_ tile: XCUIElement) -> [String] {
        tile.links.allElementsBoundByIndex.map(\.label).filter { $0.hasPrefix("Fixture ") }
    }

    func testNotesMedium() {
        board.clearHomeScreen()
        let tile = board.add("Notes", family: "Medium")
        assertSize(board.content(of: tile).size, "medium")
        XCTAssertTrue(tile.links["Recent"].firstMatch.waitForExistence(timeout: 30), "no Recent header link")
        let recent = rows(tile)
        XCTAssertEqual(recent.count, 4, "the tile's rows: \(recent)")
        attachScreen("notes-medium-recent")

        let first = recent[0]
        tapLink(tile, labelPrefix: first)
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30), "the row did not open the app")
        XCTAssertTrue(app.descendants(matching: .any)["note.read"].waitForExistence(timeout: 30), "no note opened")
        XCTAssertTrue(
            app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", first)).firstMatch
                .waitForExistence(timeout: 30),
            "the opened note is not \(first)"
        )
        attachScreen("notes-medium-note")
        app.terminate()

        board.showFirstPage()
        board.openOptions(tile, parameter: "Source")
        for name in ["Recent", "Bookmarks", "Folders", "Fixture Projects", "Fixture Personal", "Tags", "#fixture"] {
            XCTAssertTrue(board.showsOption(name), "the Source options have no \(name)")
        }
        attachScreen("notes-medium-options")
        board.pick("Fixture Projects", parameter: "Source")
        XCTAssertTrue(
            waitForText(tile, "Open Memry to load this folder"), "the new folder source does not wait for the app"
        )
        attachScreen("notes-medium-folder-waiting")

        // Opening and leaving the app writes the placed folder's list.
        app.launch()
        XCTAssertTrue(app.buttons["Notes"].firstMatch.waitForExistence(timeout: 60))
        XCUIDevice.shared.press(.home)
        board.showFirstPage()
        XCTAssertTrue(
            tile.links["Fixture Projects"].firstMatch.waitForExistence(timeout: 60), "no folder header link"
        )
        XCTAssertTrue(waitForText(tile, "Fixture "), "the folder lists nothing")
        let tileRows = rows(tile)
        XCTAssertEqual(Set(tileRows), Set(Self.projects), "the folder's rows: \(tileRows)")
        attachScreen("notes-medium-folder")

        // The folder screen lists the same notes in the same order.
        app.launch()
        app.buttons["Notes"].firstMatch.tap()
        let folder = app.staticTexts["Fixture Projects"].firstMatch
        XCTAssertTrue(folder.waitForExistence(timeout: 30))
        folder.tap()
        let screenRows = folderRows()
        XCTAssertEqual(screenRows, tileRows, "the folder screen lists \(screenRows)")
        attachScreen("notes-medium-folder-screen")

        // Deleting its last note in the app empties the tile once the app leaves.
        for title in screenRows {
            let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", title)).firstMatch
            XCTAssertTrue(row.waitForExistence(timeout: 30), "no \(title) row")
            row.swipeLeft()
            app.buttons["Delete"].firstMatch.tap()
            let confirm = app.sheets.buttons["Delete"].firstMatch
            if confirm.waitForExistence(timeout: 5) { confirm.tap() }
            XCTAssertTrue(row.waitForNonExistence(timeout: 30), "\(title) was not deleted")
        }
        XCUIDevice.shared.press(.home)
        board.showFirstPage()
        XCTAssertTrue(waitForText(tile, "No notes yet."), "the emptied folder is not empty: \(board.texts(in: tile))")
        attachScreen("notes-medium-folder-empty")
    }

    /// The folder screen's note rows, top to bottom.
    private func folderRows() -> [String] {
        let deadline = Date().addingTimeInterval(30)
        var found: [String] = []
        while Date() < deadline {
            found = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Fixture ")).allElementsBoundByIndex
                .filter(\.isHittable)
                .sorted { $0.frame.minY < $1.frame.minY }
                .map(\.label)
                .filter { label in Self.projects.contains { label.hasPrefix($0) } }
            if found.count == Self.projects.count { break }
            Thread.sleep(forTimeInterval: 0.5)
        }
        return found.map { label in Self.projects.first { label.hasPrefix($0) } ?? label }
    }

    func testNotesBookmarksLarge() {
        board.clearHomeScreen()
        let tile = board.add("Notes", family: "Large")
        assertSize(board.content(of: tile).size, "large")
        board.edit(tile, parameter: "Source", to: "Bookmarks")
        XCTAssertTrue(tile.links["Bookmarks"].firstMatch.waitForExistence(timeout: 30), "the tile is not Bookmarks")
        let links = tile.links.allElementsBoundByIndex.map(\.label)
        XCTAssertEqual(Array(links.filter { $0.hasPrefix("Fixture ") }), ["Fixture roadmap", "Fixture reading list"])
        let today = Date().formatted(date: .long, time: .omitted)
        XCTAssertTrue(links.contains(today), "no journal day bookmark \(today) in \(links)")
        attachScreen("notes-large-bookmarks")

        tapLink(tile, labelPrefix: today)
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30), "the day did not open the app")
        XCTAssertTrue(
            app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Fixture journal today")).firstMatch
                .waitForExistence(timeout: 30),
            "the journal day did not open"
        )
        attachScreen("notes-large-journal")
        app.terminate()

        board.showFirstPage()
        tapLink(tile, labelPrefix: "New Note")
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30), "+ did not open the app")
        XCTAssertTrue(app.descendants(matching: .any)["note.read"].waitForExistence(timeout: 30), "no new note")
        attachScreen("notes-large-new-note")
        app.terminate()
    }
}
