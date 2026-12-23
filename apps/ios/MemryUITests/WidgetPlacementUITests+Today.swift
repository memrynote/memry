import XCTest

// #4931. The Today widget on the seeded vault (`WidgetFixture`): the large
// tile lists today's events as Up Next lists them and the Today list as the
// Tasks page lists it, and each section header, row and footer part opens
// its page or item; the header and a gap open the Today list. With Calendar
// off the tasks section fills the tile. On an iPad the extra large tile draws
// inside chronod's `getTimeline` budget.
// `WidgetPlacementUITests` is at its body length, so the Today tests live in
// this extension.

extension WidgetPlacementUITests {
    /// The fixture's event titles (`WidgetFixture.events`).
    private static let eventTitles: Set = [
        "Fixture offsite", "Fixture standup", "Fixture design review", "Fixture late call", "Fixture holiday",
        "Fixture dentist"
    ]

    func testTodayLarge() {
        board.clearHomeScreen()
        let tile = board.add("Today", family: "Large")
        assertSize(board.content(of: tile).size, "large")
        let found = waitForText(tile, "Fixture overdue report")
        attachScreen("today-large-placed")
        XCTAssertTrue(found, "no Today task: \(board.texts(in: tile))")
        let texts = board.texts(in: tile)
        let header = tile.links.matching(NSPredicate(format: "label BEGINSWITH %@", Self.headerDate)).firstMatch
        XCTAssertTrue(
            header.label.contains("tasks due today · ") && header.label.contains("event"),
            "no summary in the header link: \(tile.links.allElementsBoundByIndex.map(\.label))"
        )
        let rows = texts.filter { $0.hasPrefix("Fixture ") }.map(Self.title)
        let events = rows.filter(Self.eventTitles.contains)
        // Today's events not over, in Up Next's order, as many as fit.
        let upNextToday = Self.upNextFixture(now: Date())
            .filter { !["Fixture holiday", "Fixture dentist"].contains($0) }
        XCTAssertFalse(events.isEmpty, "no event row in \(texts)")
        XCTAssertEqual(events, Array(upNextToday.prefix(events.count)), "the events are not Up Next's today")
        let tileTasks = rows.filter { !Self.eventTitles.contains($0) }
        XCTAssertGreaterThanOrEqual(tileTasks.count, 2, "the tile's tasks: \(tileTasks)")

        tapLink(tile, labelPrefix: "Tasks")
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30), "the Tasks header did not open the app")
        let list = app.descendants(matching: .any)["tasks.list"]
        XCTAssertTrue(list.waitForExistence(timeout: 30))
        XCTAssertTrue(list.staticTexts["Fixture overdue report"].waitForExistence(timeout: 30))
        let appRows = list.staticTexts.allElementsBoundByIndex
            // Rows only: no subtask path line, no project chip.
            .filter { $0.label.hasPrefix("Fixture ") && !$0.label.contains("›") }
            .filter { !["Fixture Work", "Fixture Home"].contains($0.label) }
            .sorted { $0.frame.minY < $1.frame.minY }
            .map { Self.title($0.label) }
        XCTAssertEqual(Array(appRows.prefix(tileTasks.count)), tileTasks, "the tile's tasks are not the app's Today")
        XCTAssertFalse(appRows.contains("Fixture tomorrow errand"), "the header did not open Today")
        attachScreen("today-large-tasks")
        app.terminate()

        open(tile, "Calendar", opens: "calendar.", attachment: "calendar")
        open(tile, tileTasks[0], opens: "tasks.detail.meta", attachment: "task")
        open(tile, events[0], opens: "calendar.sheet.event", attachment: "event")
        XCTAssertEqual(app.descendants(matching: .any)["calendar.sheet.title"].value as? String, events[0])
        open(tile, "Inbox", opens: "inbox.list", attachment: "inbox")
        open(tile, "Journal", opens: "journal.day.page." + Self.dayKey(Date()), attachment: "journal")
        open(tile, Self.headerDate, opens: "tasks.list", attachment: "header")
        openFooterGap(tile)
        app.terminate()
    }

    /// iPad only: the extra large tile draws its sections side by side, and
    /// chronod logs no watchdog violation for it (checked from the host).
    func testTodayExtraLarge() throws {
        guard UIDevice.current.userInterfaceIdiom == .pad else {
            throw XCTSkip("Extra large is an iPad family: run on an iPad simulator.")
        }
        board.clearHomeScreen()
        let tile = board.add("Today", family: "Extra Large")
        let found = waitForText(tile, "Fixture overdue report")
        attachScreen("today-extra-large-placed")
        XCTAssertTrue(found, "no Today task: \(board.texts(in: tile))")
        let rows = board.texts(in: tile).filter { $0.hasPrefix("Fixture ") }.map(Self.title)
        XCTAssertFalse(rows.filter(Self.eventTitles.contains).isEmpty, "no event row in \(rows)")
    }

    /// The header link's label starts with the day it names.
    private static var headerDate: String {
        Date().formatted(.dateTime.weekday(.wide).month(.wide).day())
    }

    /// Taps the footer between the Inbox and Journal parts, a gap the tile's
    /// own link fills, and waits for the Today list.
    private func openFooterGap(_ tile: XCUIElement) {
        app.terminate()
        board.showFirstPage()
        let inbox = tile.links.matching(NSPredicate(format: "label BEGINSWITH %@", "Inbox")).firstMatch
        XCTAssertTrue(inbox.waitForExistence(timeout: 30), "no Inbox link in the tile")
        let area = board.content(of: tile)
        board.tap(tile, at: CGVector(dx: 0.5, dy: (inbox.frame.midY - area.minY) / area.height))
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30), "the footer's gap did not open the app")
        let list = app.descendants(matching: .any)["tasks.list"]
        XCTAssertTrue(list.waitForExistence(timeout: 30), "the footer's gap did not open the Today list")
        attachScreen("today-large-gap")
    }

    /// With Calendar off the medium tile draws no events section, the tasks
    /// section takes the tile, and the summary has no events part. The next
    /// fixture launch turns Calendar back on.
    func testTodayCalendarOff() {
        app.launchArguments += ["-MEMRY_WIDGET_FIXTURE_OFF", "calendar"]
        app.launch()
        XCTAssertTrue(app.buttons["Tasks"].firstMatch.waitForExistence(timeout: 60), "the fixture vault did not open")
        XCUIDevice.shared.press(.home)
        board.clearHomeScreen()
        let tile = board.add("Today", family: "Medium")
        assertSize(board.content(of: tile).size, "medium")
        XCTAssertTrue(waitForText(tile, "Fixture overdue report"), "no Today task: \(board.texts(in: tile))")
        let texts = board.texts(in: tile)
        XCTAssertTrue(texts.contains { $0.hasSuffix("tasks due today") }, "the summary: \(texts)")
        XCTAssertFalse(texts.contains { $0.contains("event") }, "an events part with Calendar off: \(texts)")
        XCTAssertFalse(tile.links["Calendar"].exists, "a Calendar section with Calendar off")
        XCTAssertFalse(texts.contains(where: Self.eventTitles.contains), "an event row with Calendar off: \(texts)")
        attachScreen("today-medium-calendar-off")
    }

    /// From a terminated app, taps the tile's link whose label starts with
    /// `label` and waits for an element whose identifier starts with `opens`.
    private func open(_ tile: XCUIElement, _ label: String, opens prefix: String, attachment: String) {
        app.terminate()
        board.showFirstPage()
        tapLink(tile, labelPrefix: label)
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30), "\(label) did not open the app")
        let opened = app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH %@", prefix)).firstMatch
        XCTAssertTrue(opened.waitForExistence(timeout: 30), "\(label) did not open \(prefix)")
        attachScreen("today-large-" + attachment)
    }
}
