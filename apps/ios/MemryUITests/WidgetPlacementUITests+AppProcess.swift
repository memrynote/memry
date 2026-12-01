import XCTest

// #4935. A widget checkbox tapped with the app terminated runs its intent in
// the app, launched in the background, on iOS 26.5 and 27 alike: before the
// user opens the app, the outbox is empty and `tasks.json` holds what the
// vault wrote, a repeating task's next occurrence included (the widget's own
// patch cannot draw one). The files are read from the simulator's app group
// container, which the runner reaches through the host's file system.
extension WidgetPlacementUITests {
    func testTasksCheckboxInApp() throws {
        let group = try XCTUnwrap(appGroupWidgets(), "no app group container for group.com.memrynote.app")
        let title = "Fixture water plants"
        board.clearHomeScreen()
        let tile = board.add("Tasks", family: "Large")
        XCTAssertTrue(waitForText(tile, title), "the tile lists no \(title): \(board.texts(in: tile))")
        let before = try XCTUnwrap(TasksFile(group), "no tasks.json before the tap")
        let id = try XCTUnwrap(before.open(title).first, "\(title) is not open in tasks.json")
        XCTAssertEqual(app.state, .notRunning)
        attachScreen("tasks-large-inapp-placed")

        tapButton(tile, label: "Complete \(title)")
        var after = TasksFile(group)
        let end = Date().addingTimeInterval(60)
        while Date() < end, !(outboxEmpty(group) && after?.isDone(id) == true && after?.open(title).isEmpty == false) {
            Thread.sleep(forTimeInterval: 1)
            after = TasksFile(group)
        }

        XCTAssertTrue(outboxEmpty(group), "the outbox still holds the tap: \(outboxNames(group))")
        XCTAssertEqual(after?.isDone(id), true, "tasks.json does not draw \(title) done")
        XCTAssertFalse(after?.open(title).isEmpty ?? true, "tasks.json has no next occurrence of \(title)")
        XCTAssertNotEqual(app.state, .runningForeground, "the app came forward")
        board.showFirstPage()
        attachScreen("tasks-large-inapp-tapped")

        app.launch()
        let tab = app.buttons["Tasks"].firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 60), "the vault did not open")
        tab.tap()
        XCTAssertTrue(app.descendants(matching: .any)["tasks.list"].waitForExistence(timeout: 30))
        let open = app.buttons.matching(NSPredicate(
            format: "identifier BEGINSWITH 'tasks.row.' AND label CONTAINS %@", title
        )).allElementsBoundByIndex.filter { $0.buttons["tasks.row.status"].label == "Complete" }
        XCTAssertLessThanOrEqual(open.count, 1, "both occurrences of \(title) are open")
        XCTAssertTrue(outboxEmpty(group), "the foreground found a tap to apply")
        XCTAssertEqual(TasksFile(group)?.isDone(id), true)
        attachScreen("tasks-large-inapp-app")
        app.terminate()
    }

    /// With the app in the background holding the vault, the shell's host
    /// applies the tap, and the Tasks page shows it when the app comes back,
    /// with no relaunch.
    func testTasksCheckboxInAppBackground() throws {
        let group = try XCTUnwrap(appGroupWidgets(), "no app group container for group.com.memrynote.app")
        let title = "Fixture urgent call"
        board.clearHomeScreen()
        let tile = board.add("Tasks", family: "Large")
        XCTAssertTrue(waitForText(tile, title), "the tile lists no \(title): \(board.texts(in: tile))")
        app.launch()
        let tab = app.buttons["Tasks"].firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 60), "the vault did not open")
        tab.tap()
        let row = app.buttons.matching(NSPredicate(
            format: "identifier BEGINSWITH 'tasks.row.' AND label CONTAINS %@", title
        )).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 30))
        XCTAssertEqual(row.buttons["tasks.row.status"].label, "Complete")
        XCUIDevice.shared.press(.home)
        board.showFirstPage()
        XCTAssertNotEqual(app.state, .runningForeground)

        tapButton(tile, label: "Complete \(title)")
        // The tile redraws once `perform()` recorded the tap; an empty
        // outbox after that means the app applied it, still in the background.
        let gone = tile.descendants(matching: .any)
            .matching(NSPredicate(format: "label BEGINSWITH %@", title)).firstMatch
        XCTAssertTrue(gone.waitForNonExistence(timeout: 30), "the tile still lists \(title)")
        let end = Date().addingTimeInterval(30)
        while Date() < end, !outboxEmpty(group) {
            Thread.sleep(forTimeInterval: 1)
        }
        XCTAssertTrue(outboxEmpty(group), "the outbox still holds the tap: \(outboxNames(group))")
        XCTAssertNotEqual(app.state, .runningForeground)
        attachScreen("tasks-large-inapp-background-tapped")

        app.activate()
        XCTAssertTrue(tab.waitForExistence(timeout: 30))
        let open = NSPredicate(format: "exists == false OR label != 'Complete'")
        let status = row.buttons["tasks.row.status"]
        XCTAssertEqual(
            XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: open, object: status)], timeout: 5), .completed,
            "the Tasks page still lists \(title) open"
        )
        attachScreen("tasks-large-inapp-background-app")
        app.terminate()
    }

    /// `<group>/widgets` in this simulator's data folder, found by the group
    /// id in each shared container's metadata.
    private func appGroupWidgets() -> URL? {
        let home = NSHomeDirectory()
        guard let range = home.range(of: "/data/Containers/") else { return nil }
        let groups = URL(fileURLWithPath: String(home[..<range.lowerBound]) + "/data/Containers/Shared/AppGroup")
        let folders = (try? FileManager.default.contentsOfDirectory(at: groups, includingPropertiesForKeys: nil)) ?? []
        return folders.first { folder in
            let meta = folder.appendingPathComponent(".com.apple.mobile_container_manager.metadata.plist")
            return NSDictionary(contentsOf: meta)?["MCMMetadataIdentifier"] as? String == "group.com.memrynote.app"
        }?.appendingPathComponent("widgets")
    }

    private func outboxNames(_ group: URL) -> [String] {
        let names = try? FileManager.default.contentsOfDirectory(atPath: group.appendingPathComponent("outbox").path)
        return (names ?? []).filter { $0.hasSuffix(".json") }
    }

    private func outboxEmpty(_ group: URL) -> Bool { outboxNames(group).isEmpty }
}

/// The rows of `tasks.json` this test reads: id to title and done.
private struct TasksFile {
    let tasks: [String: (title: String, isDone: Bool)]

    init?(_ group: URL) {
        guard let data = try? Data(contentsOf: group.appendingPathComponent("tasks.json")),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let rows = json["tasks"] as? [String: [String: Any]] else { return nil }
        tasks = rows.mapValues { (($0["title"] as? String) ?? "", ($0["isDone"] as? Bool) ?? false) }
    }

    func isDone(_ id: String) -> Bool? { tasks[id]?.isDone }

    func open(_ title: String) -> [String] {
        tasks.filter { $0.value.title == title && !$0.value.isDone }.map(\.key)
    }
}
