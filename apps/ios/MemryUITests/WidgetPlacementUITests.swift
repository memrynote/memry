import XCTest

// #4921. Places each widget on the simulator's Home Screen and Lock Screen,
// reads the tile against the seeded vault (`-MEMRY_WIDGET_FIXTURE YES`), edits
// its configuration and taps through to the app from a terminated process.
//
// It runs only from `TestPlans/Widgets.xctestplan` with
// `MEMRY_WIDGET_SIMULATOR=1`, which `scripts/screenshot-matrix.mjs --plan UI
// --class WidgetPlacementUITests '<tagged simulator>'` passes: a placed widget
// stays on the simulator, so the `UI` plan skips this class and no shared
// simulator ever runs it. Each test clears the app's widgets first, so a Home
// Screen that already holds them is the normal start.
@MainActor
final class WidgetPlacementUITests: XCTestCase {
    private let app = XCUIApplication()
    private let board = WidgetBoard()

    override func setUp() async throws {
        guard ProcessInfo.processInfo.environment["MEMRY_WIDGET_SIMULATOR"] == "1" else {
            throw XCTSkip("MEMRY_WIDGET_SIMULATOR=1 is not set; widget placement runs only on a tagged simulator")
        }
        continueAfterFailure = false
        executionTimeAllowance = 900
        // The gallery lists the app only after it ran once, and every tap
        // below lands in the seeded vault. A seeded task in Tasks proves the
        // fixture still wraps the local vault's opener in `AuthStartup`.
        app.launchArguments = ["-MEMRY_WIDGET_FIXTURE", "YES", "-MEMRY_HIDE_TIPS", "YES"]
        app.launch()
        let tasks = app.buttons["Tasks"].firstMatch
        XCTAssertTrue(tasks.waitForExistence(timeout: 60), "the fixture vault did not open")
        tasks.tap()
        XCTAssertTrue(
            app.staticTexts["Fixture urgent call"].firstMatch.waitForExistence(timeout: 30),
            "the fixture vault opened without its seeded tasks"
        )
        app.terminate()
    }

    /// #4930. The medium Inbox tile counts and lists the seeded captures as the
    /// Inbox screen does; set to Links it lists the link alone. Its header
    /// opens the Inbox, a row its capture and "+" Quick Capture set to Inbox.
    func testInboxMedium() {
        board.clearHomeScreen()
        let tile = board.add("Inbox", family: "Medium")
        assertSize(board.content(of: tile).size, "medium")
        let header = tile.links["Inbox"].firstMatch
        XCTAssertTrue(header.waitForExistence(timeout: 30), "no Inbox header link")
        let count = header.value as? String ?? ""
        // A row reads "<Type>: <title>", newest first.
        let tileRows = tile.links.allElementsBoundByIndex.map(\.label).filter { $0.contains(": Fixture ") }
        XCTAssertEqual(tileRows.count, 3, "the tile's rows: \(tileRows)")
        attachScreen("inbox-medium-placed")

        tapLink(tile, labelPrefix: "Inbox")
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30), "the header did not open the app")
        XCTAssertTrue(app.descendants(matching: .any)["inbox.list"].waitForExistence(timeout: 30))
        XCTAssertTrue(
            app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", count)).firstMatch
                .waitForExistence(timeout: 30),
            "the Inbox does not say \(count)"
        )
        let appRows = app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH %@", "inbox.row.")).allElementsBoundByIndex
            .sorted { $0.frame.minY < $1.frame.minY }
            .map(\.label)
        XCTAssertEqual(appRows.count, tileRows.count, "the Inbox lists \(appRows)")
        for (appRow, tileRow) in zip(appRows, tileRows) {
            XCTAssertTrue(appRow.hasPrefix(tileRow), "the Inbox row \(appRow) is not the tile's \(tileRow)")
        }
        attachScreen("inbox-medium-inbox")
        app.terminate()

        board.showFirstPage()
        board.edit(tile, parameter: "Type", to: "Links")
        XCTAssertTrue(tile.links["Links"].firstMatch.waitForExistence(timeout: 30), "the tile is not set to Links")
        let links = tile.links.allElementsBoundByIndex.map(\.label).filter { $0.contains(": Fixture ") }
        XCTAssertEqual(links, ["Link: Fixture inbox link"])
        XCTAssertEqual(tile.links["Links"].firstMatch.value as? String, "1 to process")
        attachScreen("inbox-medium-links")

        tapLink(tile, labelPrefix: "Link: Fixture inbox link")
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30), "the row did not open the app")
        XCTAssertTrue(app.descendants(matching: .any)["inbox.detail.title"].waitForExistence(timeout: 30))
        attachScreen("inbox-medium-item")
        app.terminate()

        board.showFirstPage()
        tapLink(tile, labelPrefix: "Quick Capture")
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30), "+ did not open the app")
        XCTAssertTrue(
            app.buttons["capture.kind.inbox"].firstMatch.wait(for: \.isSelected, toEqual: true, timeout: 30),
            "Quick Capture did not open set to Inbox"
        )
        attachScreen("inbox-medium-capture")
        app.terminate()
    }

    /// #4930. The circular Inbox widget counts the seeded captures and opens
    /// the Inbox.
    func testInboxLockScreen() {
        board.clearLockScreen()
        let tile = board.addToLockScreen("Inbox", kind: "memry.inbox")
        assertSize(tile.frame.size, "circular")
        attachScreen("inbox-circular-placed")
        tile.tap()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30), "the Lock Screen widget did not open the app")
        XCTAssertTrue(app.descendants(matching: .any)["inbox.list"].waitForExistence(timeout: 30))
        attachScreen("inbox-circular-inbox")
        app.terminate()
    }

    func testQuickActionsSmall() {
        quickActions(family: "Small", name: "small")
    }

    func testQuickActionsMedium() {
        quickActions(family: "Medium", name: "medium")
    }

    /// The tile has its family's frame, its first action opens the New Task
    /// composer, and after editing the first action it opens today's journal.
    private func quickActions(family: String, name: String) {
        board.clearHomeScreen()
        let tile = board.add("Quick Actions", family: family)
        assertSize(board.content(of: tile).size, name)
        if name == "medium" {
            XCTAssertEqual(board.texts(in: tile), ["New Task", "New Note", "Quick Capture", "Search"])
        }
        attachScreen("quick-actions-\(name)-placed")

        board.tap(tile, at: Self.firstTile)
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30), "the tile did not open the app")
        XCTAssertTrue(app.descendants(matching: .any)["tasks.composer"].waitForExistence(timeout: 30))
        attachScreen("quick-actions-\(name)-new-task")
        app.terminate()

        board.showFirstPage()
        board.edit(tile, parameter: "First", to: "Today's Journal")
        if name == "medium" {
            XCTAssertEqual(board.texts(in: tile).first, "Today's Journal")
        }
        attachScreen("quick-actions-\(name)-edited")
        board.tap(tile, at: Self.firstTile)
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30), "the edited tile did not open the app")
        XCTAssertTrue(app.descendants(matching: .any)["journal.day"].waitForExistence(timeout: 30))
        attachScreen("quick-actions-\(name)-journal")
        app.terminate()
    }

    /// #4922. With Tasks off, the app writes `meta.json` when it leaves the
    /// foreground, and the placed tile dims New Task and says why. The next
    /// fixture launch turns Tasks back on.
    func testQuickActionsTasksOff() {
        app.launchArguments += ["-MEMRY_WIDGET_FIXTURE_OFF", "tasks"]
        app.launch()
        XCTAssertTrue(app.buttons["Journal"].firstMatch.waitForExistence(timeout: 60), "the fixture vault did not open")
        XCUIDevice.shared.press(.home)
        board.clearHomeScreen()
        let tile = board.add("Quick Actions", family: "Medium")
        let newTask = tile.links["New Task"].firstMatch
        XCTAssertTrue(newTask.waitForExistence(timeout: 30))
        XCTAssertEqual(newTask.value as? String, "Tasks is turned off")
        XCTAssertEqual(tile.links["New Note"].firstMatch.value as? String ?? "", "")
        attachScreen("quick-actions-medium-tasks-off")
    }

    /// The circular widget sits under the clock and opens Quick Capture, its
    /// default action.
    func testQuickActionLockScreen() {
        board.clearLockScreen()
        let tile = board.addToLockScreen("Quick Action", kind: "memry.quick-action")
        assertSize(tile.frame.size, "circular")
        attachScreen("quick-action-circular-placed")
        tile.tap()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30), "the Lock Screen widget did not open the app")
        XCTAssertTrue(app.descendants(matching: .any)["capture.field"].waitForExistence(timeout: 30))
        attachScreen("quick-action-circular-capture")
        app.terminate()
    }

    /// #4923. The medium Tasks tile lists the seeded Today in the app's order
    /// under its Overdue and Today headers; its header opens Today, a row its task and
    /// "+" the composer.
    func testTasksMedium() {
        board.clearHomeScreen()
        let tile = board.add("Tasks", family: "Medium")
        assertSize(board.content(of: tile).size, "medium")
        let texts = board.texts(in: tile)
        XCTAssertTrue(texts.contains("Overdue"), "no Overdue header in \(texts)")
        // A row reads "<title>, <due label>".
        let tileRows = texts.filter { $0.hasPrefix("Fixture ") }.map(Self.title)
        XCTAssertEqual(tileRows.first, "Fixture overdue report")
        XCTAssertGreaterThanOrEqual(tileRows.count, 2)
        attachScreen("tasks-medium-placed")

        tapLink(tile, labelPrefix: "Today")
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30), "the header did not open the app")
        let list = app.descendants(matching: .any)["tasks.list"]
        XCTAssertTrue(list.waitForExistence(timeout: 30))
        XCTAssertTrue(list.staticTexts["Fixture overdue report"].waitForExistence(timeout: 30))
        let appRows = list.staticTexts.allElementsBoundByIndex
            // Rows only: no subtask path line, no project chip.
            .filter { $0.label.hasPrefix("Fixture ") && !$0.label.contains("›") }
            .filter { !["Fixture Work", "Fixture Home"].contains($0.label) }
            .sorted { $0.frame.minY < $1.frame.minY }
            .map { Self.title($0.label) }
        XCTAssertEqual(Array(appRows.prefix(tileRows.count)), tileRows, "the tile's rows are not the app's Today")
        XCTAssertFalse(appRows.contains("Fixture tomorrow errand"), "the header did not open Today")
        attachScreen("tasks-medium-today")
        app.terminate()

        board.showFirstPage()
        // The last row the tile shows: under the Today header when it fits.
        tapLink(tile, labelPrefix: tileRows.last ?? "Fixture overdue report")
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30), "the row did not open the app")
        XCTAssertTrue(app.descendants(matching: .any)["tasks.detail.meta"].waitForExistence(timeout: 30))
        attachScreen("tasks-medium-task")
        app.terminate()

        board.showFirstPage()
        tapLink(tile, labelPrefix: "New Task")
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30), "+ did not open the app")
        XCTAssertTrue(app.descendants(matching: .any)["tasks.composer"].waitForExistence(timeout: 30))
        attachScreen("tasks-medium-new-task")
        app.terminate()
    }

    /// #4923. The large tile's size on this screen (the iPhone row of
    /// `WidgetCanvas` was the grid's pitch until this measured it) and its
    /// rows.
    func testTasksLarge() {
        board.clearHomeScreen()
        let tile = board.add("Tasks", family: "Large")
        let size = board.content(of: tile).size
        let measured = XCTAttachment(string: "large \(WidgetSizes.screen): \(size.width)x\(size.height)")
        measured.name = "tasks-large-size"
        measured.lifetime = .keepAlways
        add(measured)
        assertSize(size, "large")
        XCTAssertTrue(board.texts(in: tile).contains("Fixture overdue report"))
        attachScreen("tasks-large-placed")
    }

    /// #4924. The edit sheet lists the seeded projects and filter under their
    /// headings. Set to "Fixture Work", the large tile lists that project's
    /// tasks under its name and no longer a Today task of the other project;
    /// its header opens the project.
    func testTasksProject() {
        board.clearHomeScreen()
        let tile = board.add("Tasks", family: "Large")
        XCTAssertTrue(waitForText(tile, "Fixture review draft"), "Today lists no Fixture Home task")
        board.openOptions(tile, parameter: "List")
        for name in ["Today", "All", "Projects", "Fixture Work", "Fixture Home", "Filters", "Fixture High Priority"] {
            XCTAssertTrue(board.showsOption(name), "the List options have no \(name)")
        }
        attachScreen("tasks-large-project-options")
        board.pick("Fixture Work", parameter: "List")
        XCTAssertTrue(waitForText(tile, "Fixture next week review"), "the tile does not list Fixture Work")
        let texts = board.texts(in: tile)
        XCTAssertTrue(texts.contains("Fixture Work"), "no project header in \(texts)")
        XCTAssertFalse(
            texts.contains { $0.hasPrefix("Fixture review draft") }, "the tile still lists Today: \(texts)"
        )
        attachScreen("tasks-large-project-edited")

        tapLink(tile, labelPrefix: "Fixture Work")
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30), "the header did not open the app")
        XCTAssertTrue(app.descendants(matching: .any)["tasks.projectHub"].waitForExistence(timeout: 30))
        XCTAssertTrue(app.staticTexts["Fixture next week review"].firstMatch.waitForExistence(timeout: 30))
        attachScreen("tasks-large-project-hub")
        app.terminate()
    }

    /// #4924. The `showCompleted` switch, a Bool parameter, resolves on this
    /// OS: flipped on, the "Fixture Home" tile adds its done task under the
    /// page's Completed header.
    func testTasksShowCompleted() {
        board.clearHomeScreen()
        let tile = board.add("Tasks", family: "Large")
        board.edit(tile, parameter: "List", to: "Fixture Home")
        XCTAssertTrue(waitForText(tile, "Fixture tomorrow errand"), "the tile does not list Fixture Home")
        XCTAssertFalse(board.texts(in: tile).contains("Completed"), "Completed shows before the switch")
        attachScreen("tasks-large-completed-off")

        board.toggle(tile, parameter: "Show Completed")
        XCTAssertTrue(waitForText(tile, "Fixture done today"), "no done row: \(board.texts(in: tile))")
        XCTAssertTrue(board.texts(in: tile).contains("Completed"), "no Completed header: \(board.texts(in: tile))")
        attachScreen("tasks-large-completed-on")
    }

    /// Whether the tile draws a label starting with `prefix` within 30 s.
    private func waitForText(_ tile: XCUIElement, _ prefix: String) -> Bool {
        tile.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", prefix)).firstMatch
            .waitForExistence(timeout: 30)
    }

    /// #4925. The large Up Next tile lists the seeded events of today that
    /// have not ended and those of tomorrow, in the day view's order (all-day
    /// first); a row opens the Calendar on its day with the event open.
    func testUpNextLarge() {
        board.clearHomeScreen()
        let tile = board.add("Up Next", family: "Large")
        assertSize(board.content(of: tile).size, "large")
        let rows = board.texts(in: tile).filter { $0.hasPrefix("Fixture ") }.map(Self.title)
        XCTAssertEqual(rows, Self.upNextFixture(now: Date()), "the tile's rows are not the seeded agenda")
        XCTAssertTrue(board.texts(in: tile).contains("Tomorrow"), "no Tomorrow header")
        attachScreen("up-next-large-placed")

        tapLink(tile, labelPrefix: "Fixture dentist")
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30), "the row did not open the app")
        let tomorrow = Calendar.current.date(byAdding: .day, value: 1, to: Date()) ?? Date()
        let day = app.descendants(matching: .any)["calendar.day.\(Self.dayKey(tomorrow))"]
        XCTAssertTrue(day.waitForExistence(timeout: 30), "the row did not open tomorrow's day")
        XCTAssertTrue(
            app.descendants(matching: .any)["calendar.sheet.event"].waitForExistence(timeout: 30),
            "the row did not open its event"
        )
        let title = app.descendants(matching: .any)["calendar.sheet.title"]
        XCTAssertEqual(title.value as? String, "Fixture dentist")
        attachScreen("up-next-large-event")
        app.terminate()
    }

    /// #4926. The medium Month tile dots the days of this month the fixture
    /// seeded events on (`WidgetFixture.events`: today and tomorrow) and no
    /// other day; a day opens the Calendar on that day.
    func testMonthMedium() {
        board.clearHomeScreen()
        let tile = board.add("Month", family: "Medium")
        assertSize(board.content(of: tile).size, "medium")
        // The tile redraws once its timeline loads; read it after that.
        let dotted = tile.links.matching(NSPredicate(format: "label ENDSWITH %@", " events")).firstMatch
        XCTAssertTrue(dotted.waitForExistence(timeout: 30), "no day has a dot: \(tile.links.count) links")
        XCTAssertTrue(tile.staticTexts["Today"].waitForExistence(timeout: 10), "no agenda beside the grid")
        let now = Date()
        let tomorrow = Calendar.current.date(byAdding: .day, value: 1, to: now) ?? now
        let sameMonth = Calendar.current.isDate(tomorrow, equalTo: now, toGranularity: .month)
        let marked = tile.links.allElementsBoundByIndex.map(\.label).filter { $0.hasSuffix(" events") }
        let expected = [Self.cellLabel(now) + ", 4 events"]
            + (sameMonth ? [Self.cellLabel(tomorrow) + ", 2 events"] : [])
        XCTAssertEqual(marked, expected, "the dotted days are not the seeded ones")
        attachScreen("month-medium-placed")

        let target = sameMonth ? tomorrow : Calendar.current.date(byAdding: .day, value: -1, to: now) ?? now
        tapLink(tile, labelPrefix: Self.cellLabel(target))
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30), "the day did not open the app")
        // The Day view's subtitle (`CalendarPeriods.subtitle`) names the day
        // it opened on; the pages either side of it exist too.
        let subtitle = "Day · " + target.formatted(.dateTime.weekday(.wide).month(.abbreviated).day())
        XCTAssertTrue(
            app.staticTexts[subtitle].waitForExistence(timeout: 30), "the day did not open the Calendar: \(subtitle)"
        )
        // Still there once the Day view settled.
        sleep(4)
        XCTAssertTrue(app.staticTexts[subtitle].exists, "the Calendar left \(subtitle)")
        attachScreen("month-medium-day")
        app.terminate()
    }

    /// #4927. The small Journal tile shows the fixture's streak and today's
    /// preview (`WidgetFixture.journal`: today and yesterday) and opens today.
    func testJournalSmall() {
        board.clearHomeScreen()
        let tile = board.add("Journal", family: "Small")
        assertSize(board.content(of: tile).size, "small")
        XCTAssertTrue(waitForText(tile, "2-day streak"), "no streak: \(board.texts(in: tile))")
        XCTAssertTrue(waitForText(tile, "Fixture journal today"), "no preview: \(board.texts(in: tile))")
        attachScreen("journal-small-placed")
        board.tap(tile, at: CGVector(dx: 0.5, dy: 0.5))
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30), "the tile did not open the app")
        let page = app.descendants(matching: .any)["journal.day.page." + Self.dayKey(Date())]
        XCTAssertTrue(page.waitForExistence(timeout: 30), "the tile did not open today's page")
        attachScreen("journal-small-today")
        app.terminate()
    }

    /// #4927. The large Journal tile marks the fixture's days in the month
    /// grid, and a day's cell opens that day's page.
    func testJournalLarge() {
        board.clearHomeScreen()
        let tile = board.add("Journal", family: "Large")
        assertSize(board.content(of: tile).size, "large")
        let now = Date()
        let todayCell = tile.links[Self.cellLabel(now) + ", entry"]
        XCTAssertTrue(todayCell.waitForExistence(timeout: 30), "today has no entry: \(tile.links.count) links")
        let streak = tile.links.matching(NSPredicate(format: "label CONTAINS %@", "2-day streak")).firstMatch
        XCTAssertTrue(streak.exists, "no streak: \(tile.links.allElementsBoundByIndex.map(\.label))")
        let yesterday = Calendar.current.date(byAdding: .day, value: -1, to: now) ?? now
        let sameMonth = Calendar.current.isDate(yesterday, equalTo: now, toGranularity: .month)
        let target = sameMonth ? yesterday : Calendar.current.date(byAdding: .day, value: 1, to: now) ?? now
        if sameMonth {
            XCTAssertTrue(tile.links[Self.cellLabel(yesterday) + ", entry"].exists, "yesterday has no entry")
        }
        attachScreen("journal-large-placed")
        tapLink(tile, labelPrefix: Self.cellLabel(target) + ",")
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30), "the cell did not open the app")
        let page = app.descendants(matching: .any)["journal.day.page." + Self.dayKey(target)]
        XCTAssertTrue(page.waitForExistence(timeout: 30), "the cell did not open \(Self.dayKey(target))")
        attachScreen("journal-large-day")
        app.terminate()
    }

    /// A Month cell's label without its count (`MonthCopy.cell`).
    private static func cellLabel(_ date: Date) -> String {
        date.formatted(.dateTime.weekday(.wide).month(.wide).day())
    }

    /// The fixture's events (`WidgetFixture.events`) the widget lists at
    /// `now`: today's that have not ended, then tomorrow's, all-day first.
    private static func upNextFixture(now: Date) -> [String] {
        let midnight = Calendar.current.startOfDay(for: now)
        // Each title with the hour it ends at; nil for all day.
        let today: [(String, Double?)] = [
            ("Fixture offsite", nil), ("Fixture standup", 9.5), ("Fixture design review", 16),
            ("Fixture late call", 23.5)
        ]
        let left = today.filter { _, end in
            guard let end else { return true }
            return midnight.addingTimeInterval(end * 3600) > now
        }
        return left.map(\.0) + ["Fixture holiday", "Fixture dentist"]
    }

    private static func dayKey(_ date: Date) -> String {
        let formatter = DateFormatter()
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter.string(from: date)
    }

    private static func title(_ label: String) -> String {
        label.components(separatedBy: ", ").first ?? label
    }

    /// Taps the tile's link whose label starts with `labelPrefix`.
    private func tapLink(_ tile: XCUIElement, labelPrefix: String) {
        let link = tile.links.matching(NSPredicate(format: "label BEGINSWITH %@", labelPrefix)).firstMatch
        XCTAssertTrue(
            link.waitForExistence(timeout: 30),
            "no \(labelPrefix) link in the tile: \(tile.links.allElementsBoundByIndex.map(\.label))"
        )
        let area = board.content(of: tile)
        board.tap(tile, at: CGVector(
            dx: (link.frame.midX - area.minX) / area.width, dy: (link.frame.midY - area.minY) / area.height
        ))
    }

    /// The first of four tiles: top-leading in the small grid, leading in the
    /// medium row.
    private static let firstTile = CGVector(dx: 0.15, dy: 0.25)

    /// Fails with the measured size when the table has no row for this
    /// screen, so the next run can add it.
    private func assertSize(_ measured: CGSize, _ family: String) {
        guard let expected = WidgetSizes.current[family] else {
            XCTFail("no \(family) size for a \(WidgetSizes.screen) pt screen; the placed tile measures \(measured)")
            return
        }
        XCTAssertEqual(measured.width, expected.width, accuracy: 1, "\(family) width")
        XCTAssertEqual(measured.height, expected.height, accuracy: 1, "\(family) height")
    }

    private func attachScreen(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}

/// The families' drawn sizes as placed on iOS 26.5, keyed by the portrait
/// screen in points. The iPhone row's small, medium, large and circular sizes are
/// copied into `WidgetCanvas` in `MemryTests`; nothing compares the two
/// tables, so change both together. The iPad rows differ on purpose:
/// `WidgetCanvas` holds the canvas iPadOS draws at, this the scaled tile.
enum WidgetSizes {
    static var screen: String {
        let bounds = XCUIApplication(bundleIdentifier: "com.apple.springboard").frame.size
        return "\(Int(min(bounds.width, bounds.height)))x\(Int(max(bounds.width, bounds.height)))"
    }

    static var current: [String: CGSize] {
        table[screen] ?? [:]
    }

    private static let table: [String: [String: CGSize]] = [
        "402x874": [
            "small": CGSize(width: 164.33, height: 164.33),
            "medium": CGSize(width: 349.67, height: 164.33),
            // #4923: a Tasks tile placed on iOS 26.5.
            "large": CGSize(width: 349.67, height: 365),
            "circular": CGSize(width: 72, height: 72)
        ],
        // iPad Air 13-inch (M4): iPadOS scales the 1024x1366 canvas down.
        "1024x1366": [
            "small": CGSize(width: 160, height: 160),
            "medium": CGSize(width: 356, height: 160),
            "circular": CGSize(width: 75.4, height: 75.4)
        ]
    ]
}
