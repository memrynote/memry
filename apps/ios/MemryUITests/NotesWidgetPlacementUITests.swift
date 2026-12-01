import XCTest

// #4928. The Notes widget on the Home Screen against the seeded vault
// (`-MEMRY_WIDGET_FIXTURE YES`): Recent rows open their notes, the edit sheet
// lists the folders and tags, a folder chosen there waits for the app and
// then lists what the folder screen lists, deleting the folder's notes in the
// app empties it, and Bookmarks list the seeded notes and journal day.
extension WidgetPlacementUITests {
    private static let projects = ["Fixture roadmap", "Fixture meeting notes", "Fixture launch checklist"]

    /// The tile's row links that name a seeded item, top to bottom, without
    /// the header (a seeded folder's name).
    private func rows(_ tile: XCUIElement) -> [String] {
        tile.links.allElementsBoundByIndex.dropFirst().map(\.label).filter { $0.hasPrefix("Fixture ") }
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
        let title = app.textFields["Title"].firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 30), "the note has no title field")
        XCTAssertEqual(title.value as? String, first, "the opened note is not \(first)")
        attachScreen("notes-medium-note")
        // Back to the list: the next launch reopens the screen it left.
        app.navigationBars.buttons.element(boundBy: 0).tap()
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
            deleteRow(title)
        }
        XCUIDevice.shared.press(.home)
        board.showFirstPage()
        XCTAssertTrue(waitForText(tile, "No notes yet."), "the emptied folder is not empty: \(board.texts(in: tile))")
        attachScreen("notes-medium-folder-empty")
    }

    /// The folder screen's note rows, top to bottom. A row with a tag holds
    /// a second button that starts with its title, so each title counts once.
    private func folderRows() -> [String] {
        let deadline = Date().addingTimeInterval(30)
        var found: [String] = []
        while Date() < deadline {
            let titles = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Fixture "))
                .allElementsBoundByIndex
                .filter(\.isHittable)
                .sorted { $0.frame.minY < $1.frame.minY }
                .compactMap { button in Self.projects.first { button.label.hasPrefix($0) } }
            found = titles.reduce(into: []) { seen, title in if !seen.contains(title) { seen.append(title) } }
            if found.count == Self.projects.count { break }
            Thread.sleep(forTimeInterval: 0.5)
        }
        return found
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
            app.descendants(matching: .any)["journal.day.page.\(Self.dayKey(Date()))"].firstMatch
                .waitForExistence(timeout: 30),
            "the journal day did not open"
        )
        attachScreen("notes-large-journal")
        app.terminate()

        board.showFirstPage()
        tapLink(tile, labelPrefix: "New Note")
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30), "+ did not open the app")
        // The new note's focused title: a query over every element times out
        // while the keyboard comes up.
        let title = app.textFields["Title"].firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 30), "no new note")
        XCTAssertEqual(title.value as? String ?? "", "", "+ opened a note with a title")
        attachScreen("notes-large-new-note")

        // No new note stays behind: the next launch would reopen it, and
        // Recent in testNotesMedium lists the seeded notes alone.
        app.navigationBars.buttons.element(boundBy: 0).tap()
        deleteRow("Untitled")
        app.terminate()
    }

    /// Deletes the first listed note whose row starts with `title`.
    private func deleteRow(_ title: String) {
        let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", title)).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 30), "no \(title) row")
        row.swipeLeft()
        app.buttons["Delete"].firstMatch.tap()
        let confirm = app.sheets.buttons["Delete"].firstMatch
        if confirm.waitForExistence(timeout: 5) { confirm.tap() }
        XCTAssertTrue(row.waitForNonExistence(timeout: 30), "\(title) was not deleted")
    }
}
