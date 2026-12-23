import XCTest

// #4932. A Tasks widget's checkbox on a placed tile, with the app terminated:
// the tap redraws the tile at once, and the app applies it to the vault once
// (in the background since #4935, `+AppProcess`). A task with open subtasks, and every task with
// Checkboxes off, opens in the app instead.
extension WidgetPlacementUITests {
    func testTasksCheckbox() {
        board.clearHomeScreen()
        let tile = board.add("Tasks", family: "Medium")
        XCTAssertTrue(waitForText(tile, "Fixture "), "the tile lists no task: \(board.texts(in: tile))")
        // The last open row: under Today, so it counts in "N of M done today".
        let task = checkboxes(tile).last ?? "none"
        let before = progress(tile)
        attachScreen("tasks-medium-checkbox-placed")

        tapButton(tile, label: "Complete \(task)")
        let gone = tile.descendants(matching: .any)
            .matching(NSPredicate(format: "label BEGINSWITH %@", task)).firstMatch
        XCTAssertTrue(gone.waitForNonExistence(timeout: 30), "the tile still lists \(task)")
        let after = progress(tile)
        XCTAssertEqual(after.done, before.done + 1, "the footer read \(before) and then \(after)")
        XCTAssertEqual(after.total, before.total)
        attachScreen("tasks-medium-checkbox-tapped")

        for launch in 1 ... 2 {
            app.launch()
            let tab = app.buttons["Tasks"].firstMatch
            XCTAssertTrue(tab.waitForExistence(timeout: 60), "launch \(launch): the vault did not open")
            tab.tap()
            let list = app.descendants(matching: .any)["tasks.list"]
            XCTAssertTrue(list.waitForExistence(timeout: 30))
            XCTAssertTrue(list.staticTexts["Fixture overdue report"].waitForExistence(timeout: 30))
            let rows = app.buttons.matching(NSPredicate(
                format: "identifier BEGINSWITH 'tasks.row.' AND label CONTAINS %@", task
            )).allElementsBoundByIndex
            XCTAssertLessThanOrEqual(rows.count, 1, "launch \(launch): \(rows.map(\.label))")
            for row in rows {
                let status = row.buttons["tasks.row.status"].label
                XCTAssertNotEqual(status, "Complete", "launch \(launch): \(task) is open")
            }
            attachScreen("tasks-medium-checkbox-app\(launch)")
            app.terminate()
        }

        // The file the app wrote from the vault: the task is done there. Its
        // count follows the page's rule, which leaves out an overdue task
        // completed today, so it is not compared with the patch's.
        board.showFirstPage()
        XCTAssertTrue(gone.waitForNonExistence(timeout: 30), "the app's snapshot lists \(task) open again")
        XCTAssertFalse(checkboxes(tile).contains(task), "the app's snapshot draws \(task) open")
        _ = progress(tile)
        attachScreen("tasks-medium-checkbox-rewritten")
    }

    /// A task with open subtasks has no checkbox: its circle opens the task.
    /// With Checkboxes off, no row has one.
    func testTasksCheckboxLinks() {
        board.clearHomeScreen()
        let tile = board.add("Tasks", family: "Large")
        XCTAssertTrue(waitForText(tile, "Fixture plan trip"), "no parent row: \(board.texts(in: tile))")
        let plain = checkboxes(tile)
        XCTAssertFalse(plain.contains("Fixture plan trip"), "the parent row has a checkbox")
        let task = plain.first ?? "none"
        tapLink(tile, labelPrefix: "Fixture plan trip")
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30), "the parent row did not open the app")
        XCTAssertTrue(app.descendants(matching: .any)["tasks.detail.meta"].waitForExistence(timeout: 30))
        attachScreen("tasks-large-checkbox-parent")
        app.terminate()

        board.showFirstPage()
        board.toggle(tile, parameter: "Checkboxes")
        XCTAssertTrue(
            tile.buttons["Complete \(task)"].waitForNonExistence(timeout: 30), "Checkboxes off kept one"
        )
        XCTAssertEqual(checkboxes(tile), [], "Checkboxes off kept some")
        attachScreen("tasks-large-checkbox-off")
        tapLink(tile, labelPrefix: task)
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30), "the row did not open the app")
        XCTAssertTrue(app.descendants(matching: .any)["tasks.detail.meta"].waitForExistence(timeout: 30))
        app.terminate()
    }

    /// The titles of the tile's rows that have a checkbox, top to bottom.
    /// Read from one snapshot of the tile, which SpringBoard may redraw
    /// while it is read.
    private func checkboxes(_ tile: XCUIElement) -> [String] {
        let prefix = "Complete "
        var found: [(y: CGFloat, title: String)] = []
        func walk(_ node: any XCUIElementSnapshot) {
            if node.elementType == .button, node.label.hasPrefix(prefix + "Fixture ") {
                found.append((node.frame.minY, String(node.label.dropFirst(prefix.count))))
            }
            node.children.forEach(walk)
        }
        if let tree = try? tile.snapshot() { walk(tree) }
        return found.sorted { $0.y < $1.y }.map(\.title)
    }

    /// The Today footer's "N of M done today".
    private func progress(_ tile: XCUIElement) -> (done: Int, total: Int) {
        let footer = tile.descendants(matching: .any)
            .matching(NSPredicate(format: "label ENDSWITH 'done today'")).firstMatch
        XCTAssertTrue(footer.waitForExistence(timeout: 30), "no progress footer: \(board.texts(in: tile))")
        let numbers = footer.label.split(separator: " ").compactMap { Int($0) }
        return (numbers.first ?? -1, numbers.dropFirst().first ?? -1)
    }

    /// Taps the tile's button named `label` where it is drawn.
    func tapButton(_ tile: XCUIElement, label: String) {
        let button = tile.buttons[label].firstMatch
        XCTAssertTrue(
            button.waitForExistence(timeout: 30),
            "no \(label) button in the tile: \(tile.buttons.allElementsBoundByIndex.map(\.label))"
        )
        let area = board.content(of: tile)
        board.tap(tile, at: CGVector(
            dx: (button.frame.midX - area.minX) / area.width, dy: (button.frame.midY - area.minY) / area.height
        ))
    }
}
