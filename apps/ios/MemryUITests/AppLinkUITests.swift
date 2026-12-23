import XCTest

// #4919: `memry://` deep links end to end on a signed-in vault.
//
// **Precondition:** the simulator is signed in with an open vault (e.g. the
// staging test account). A run that lands on sign-in skips; a skip is not a
// pass. Optional `TEST_RUNNER_MEMRY_UI_*` env vars supply real item ids from
// the vault so each row opens real content; without them, synthetic ids assert
// the destination's missing-item screen.
@MainActor
final class AppLinkUITests: XCTestCase {
    private let app = XCUIApplication()
    private var run = ""

    override func setUp() async throws {
        continueAfterFailure = false
        run = "ui-\(UUID().uuidString.prefix(6).lowercased())"
    }

    // MARK: Table rows (foreground)

    func testForegroundLinksOpenEveryTableRow() throws {
        try launchToVault()
        try verifyItemAndJournalRows()
        try verifyInboxCalendarAndTaskRows()
        try verifySurfaceAndComposerRows()
    }

    private func verifyItemAndJournalRows() throws {
        let realTaskId = env("MEMRY_UI_TASK_ID")
        openLink("memry://task/\(realTaskId ?? "missing-task-\(run)")")
        XCTAssertTrue(
            waitForAny(realTaskId != nil ? ["tasks.detail"] : ["tasks.detail", "tasks.detail.missing"], timeout: 15),
            "task link did not open"
        )
        attach("row-01-task")

        let realProjectId = env("MEMRY_UI_PROJECT_ID")
        openLink("memry://project/\(realProjectId ?? "missing-project-\(run)")")
        XCTAssertTrue(
            waitForAny(
                realProjectId != nil ? ["tasks.projectHub"] : ["tasks.projectHub", "tasks.projectHub.notFound"],
                timeout: 15
            ),
            "project link did not open"
        )
        attach("row-02-project")

        let realNoteId = env("MEMRY_UI_NOTE_ID")
        openLink("memry://note/\(realNoteId ?? "missing-note-\(run)")?label=Sample#Heading")
        XCTAssertTrue(
            waitForAny(realNoteId != nil ? ["note.read"] : ["note.read", "note.missing"], timeout: 15),
            "note link did not open"
        )
        _ = app.staticTexts["Reading this note"].firstMatch.waitForNonExistence(timeout: 8)
        attach("row-03-note")

        openLink("memry://journal/2099-06-15")
        XCTAssertTrue(element("journal.day.page.2099-06-15").waitForExistence(timeout: 15))
        _ = app.staticTexts["Opening this day"].firstMatch.waitForNonExistence(timeout: 8)
        attach("row-04-journal-day")

        openLink("memry://journal/today")
        XCTAssertTrue(element("journal.day").waitForExistence(timeout: 15))
        _ = app.staticTexts["Opening this day"].firstMatch.waitForNonExistence(timeout: 8)
        attach("row-05-journal-today")

        openLink("memry://journal")
        XCTAssertTrue(element("journal.day").waitForExistence(timeout: 10))
    }

    private func verifyInboxCalendarAndTaskRows() throws {
        let realInboxId = env("MEMRY_UI_INBOX_ID")
        openLink("memry://inbox/\(realInboxId ?? "missing-inbox-\(run)")")
        XCTAssertTrue(
            waitForAny(
                realInboxId != nil ? ["inbox.detail.title"] : ["inbox.detail.title", "inbox.detail.missing"],
                timeout: 15
            ),
            "inbox item link did not open"
        )
        attach("row-06-inbox-item")

        openLink("memry://inbox")
        XCTAssertTrue(element("inbox.list").waitForExistence(timeout: 15))
        attach("row-07-inbox")

        let calDate = env("MEMRY_UI_CALENDAR_DATE") ?? "2099-06-15"
        let calEvent = env("MEMRY_UI_CALENDAR_EVENT_ID")
        let queryURL = calEvent.map { "memry://calendar?date=\(calDate)&event=\($0)" }
            ?? "memry://calendar?date=\(calDate)"
        openLink(queryURL)
        assertCalendarOpened(expectEventSheet: calEvent != nil)
        attach("row-08-calendar-query")
        dismissCalendarSheetIfShown()

        let desktopEvent = calEvent ?? "missing-ev-\(run)"
        openLink("memry://calendar/event/\(desktopEvent)?date=\(calDate)")
        assertCalendarOpened(expectEventSheet: calEvent != nil)
        attach("row-09-calendar-desktop")
        dismissCalendarSheetIfShown()

        verifyTasksRows()
    }

    private func verifyTasksRows() {
        openLink("memry://tasks?tab=today")
        XCTAssertTrue(element("tasks.list").waitForExistence(timeout: 15))
        assertTasksTitle(contains: "Today")
        attach("row-10-tasks-tab")

        for (tab, title) in [("tomorrow", "Tomorrow"), ("next7", "Next 7"), ("all", "All")] {
            openLink("memry://tasks?tab=\(tab)")
            assertTasksTitle(contains: title)
        }
        openLink("memry://tasks")
        XCTAssertTrue(element("tasks.list").waitForExistence(timeout: 10))

        let filterId = env("MEMRY_UI_FILTER_ID") ?? "missing-filter-\(run)"
        openLink("memry://tasks?filter=\(filterId)")
        XCTAssertTrue(element("tasks.list").waitForExistence(timeout: 15))
        if let filterName = env("MEMRY_UI_FILTER_NAME") {
            assertTasksTitle(contains: filterName)
        }
        attach("row-11-tasks-filter")
    }

    private func verifySurfaceAndComposerRows() throws {
        openLink("memry://notes")
        let notesTargets = env("MEMRY_UI_NOTE_ID") != nil ? ["notes.list"] : ["notes.list", "notes.addButton"]
        XCTAssertTrue(waitForAny(notesTargets, timeout: 15))
        attach("row-12-notes")

        openLink("memry://search")
        XCTAssertTrue(waitForAny(["search.results", "search.close"], timeout: 15), "search sheet did not open")
        attach("row-13-search")
        // Navigating to another link must dismiss Search (`prepareForNavigation`).
        openLink("memry://notes")
        XCTAssertTrue(element("search.results").waitForNonExistence(timeout: 10), "search sheet did not dismiss")

        openLink("memry://capture?kind=task")
        XCTAssertTrue(element("capture.field").waitForExistence(timeout: 15))
        XCTAssertTrue(app.buttons["capture.kind.task"].firstMatch.isSelected)
        attach("row-14-capture")
        openLink("memry://capture?kind=inbox")
        XCTAssertTrue(app.buttons["capture.kind.inbox"].firstMatch.wait(for: \.isSelected, toEqual: true, timeout: 10))
        openLink("memry://capture")
        XCTAssertTrue(element("capture.field").waitForExistence(timeout: 10))
        dismissCaptureSheet()

        openLink("memry://new/task")
        XCTAssertTrue(element("tasks.composer").waitForExistence(timeout: 15))
        attach("row-15-new-task")

        openLink("memry://new/note")
        let titleField = app.textFields["Title"].firstMatch
        XCTAssertTrue(titleField.waitForExistence(timeout: 15))
        XCTAssertTrue(element("note.read").waitForExistence(timeout: 10))
        attach("row-16-new-note")
        deleteCurrentNewNote(titleField: titleField)
    }

    // MARK: Background & terminated (cold start)

    func testBackgroundAndTerminatedLinksOpenDestinations() throws {
        try launchToVault()
        openLink("memry://notes")
        XCTAssertTrue(waitForAny(["notes.list", "notes.addButton"], timeout: 15))

        // Background -> open link.
        XCUIDevice.shared.press(.home)
        sleep(1)
        openLink("memry://tasks?tab=tomorrow")
        XCTAssertTrue(element("tasks.list").waitForExistence(timeout: 15))
        assertTasksTitle(contains: "Tomorrow")

        // Terminated (cold start) across every surface category.
        let coldCases: [(String, [String])] = [
            ("memry://task/\(env("MEMRY_UI_TASK_ID") ?? "missing-\(run)")", ["tasks.detail", "tasks.detail.missing"]),
            ("memry://journal/2099-06-15", ["journal.day.page.2099-06-15"]),
            ("memry://inbox", ["inbox.list"]),
            ("memry://calendar?date=2099-06-15", ["calendar.screen"]),
            ("memry://tasks?tab=next7", ["tasks.list"]),
            ("memry://notes", ["notes.list", "notes.addButton"]),
            ("memry://search", ["search.results", "search.close"]),
            ("memry://capture?kind=inbox", ["capture.field"]),
            ("memry://new/task", ["tasks.composer"])
        ]

        for (raw, ids) in coldCases {
            app.terminate()
            openLink(raw, coldStart: true)
            XCTAssertTrue(waitForAny(ids, timeout: 25), "cold start failed for \(raw)")
        }
    }

    // MARK: Journal today across two different days

    func testJournalTodayOpensEachDayOnTwoDifferentDays() throws {
        for day in ["2099-06-15", "2099-06-16"] {
            app.terminate()
            try launchToVault(extraArguments: ["-MEMRY_JOURNAL_TODAY", day])
            openLink("memry://journal/today")
            XCTAssertTrue(
                element("journal.day.page.\(day)").waitForExistence(timeout: 15),
                "memry://journal/today did not open \(day)"
            )
        }
    }

    // MARK: Note link from the Journal tab (#6670)

    /// A Note widget tap (`memry://note/<id>`) while the Journal tab shows
    /// today. The day page stays mounted behind Notes; it must not keep the
    /// main thread busy, or the note never leaves "Reading this note".
    func testNoteLinkFromJournalTabOpensNote() throws {
        try launchToVault()
        let (noteId, title) = try noteToOpen()
        openLink("memry://journal/today")
        XCTAssertTrue(element("journal.day").waitForExistence(timeout: 15), "Journal tab did not show today")
        _ = app.staticTexts["Opening this day"].firstMatch.waitForNonExistence(timeout: 8)
        // As in the report: the day scrolled past its header (the inline
        // title shows), the app in the background, then the widget's link.
        // A short or empty day bounces back and never collapses its title,
        // which is the hang's precondition: skip then, a pass proves nothing.
        // `journal.day` also tags small buttons; the scroll view is the collection view.
        let scroller = app.collectionViews["journal.day"].firstMatch
        // `.toolbarTitleMenu` makes the collapsed title a button, so match by label whatever the type.
        let collapsedTitle = app.navigationBars.descendants(matching: .any)
            .matching(NSPredicate(format: "label == %@", inlineTitle(today()))).firstMatch
        for _ in 0..<3 where !collapsedTitle.exists {
            scroller.swipeUp()
            _ = collapsedTitle.waitForExistence(timeout: 3)
        }
        try XCTSkipUnless(
            collapsedTitle.exists,
            "Today's journal page is too short to scroll past its header; add content and rerun."
        )
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(app.wait(for: .runningBackground, timeout: 10), "the app did not go to the background")

        openLink("memry://note/\(noteId)")
        XCTAssertTrue(element("note.read").waitForExistence(timeout: 15), "note link did not open")
        let heading = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label == %@ OR value == %@", title, title)).firstMatch
        XCTAssertTrue(heading.waitForExistence(timeout: 10), "note \(title) did not leave Reading this note")
        XCTAssertFalse(app.staticTexts["Reading this note"].firstMatch.exists)
        attach("note-from-journal")
    }

    // MARK: Guard sheets & bogus link

    func testGuardSheetsAndBogusLink() throws {
        try launchToVault()
        openLink("memry://notes")
        XCTAssertTrue(waitForAny(["notes.list", "notes.addButton"], timeout: 15))

        // Bogus link opens the app and changes nothing.
        openLink("memry://bogus/1")
        XCTAssertEqual(app.state, .runningForeground)
        XCTAssertFalse(element("handoff.missing").waitForExistence(timeout: 2))
        XCTAssertTrue(waitForAny(["notes.list", "notes.addButton"], timeout: 5))

        // Another vault shows the sheet and changes nothing.
        openLink("memry://task/nonexistent?vault=other-vault-id")
        let done = app.buttons["handoff.missing.done"].firstMatch
        XCTAssertTrue(done.waitForExistence(timeout: 15), "other-vault sheet did not appear")
        attach("sheet-other-vault")
        done.tap()
        XCTAssertTrue(done.waitForNonExistence(timeout: 10))
        XCTAssertTrue(waitForAny(["notes.list", "notes.addButton"], timeout: 5))

        // Page off shows the sheet and changes nothing, then restores the toggle.
        try setJournalFeature(enabled: false)
        addTeardownBlock { [self] in try? setJournalFeature(enabled: true) }

        openLink("memry://notes")
        XCTAssertTrue(waitForAny(["notes.list", "notes.addButton"], timeout: 15))
        openLink("memry://journal/today")
        XCTAssertTrue(done.waitForExistence(timeout: 15), "page-off sheet did not appear")
        attach("sheet-page-off")
        done.tap()
        XCTAssertTrue(done.waitForNonExistence(timeout: 10))
        XCTAssertTrue(waitForAny(["notes.list", "notes.addButton"], timeout: 5))

        try setJournalFeature(enabled: true)
    }
}

private extension AppLinkUITests {
    func env(_ key: String) -> String? {
        guard let value = ProcessInfo.processInfo.environment[key], !value.isEmpty else { return nil }
        return value
    }

    /// `MEMRY_UI_NOTE_ID` and `MEMRY_UI_NOTE_TITLE`, or the first note of
    /// the widget snapshot the app wrote (`<group>/widgets/notes.json`).
    func noteToOpen() throws -> (id: String, title: String) {
        if let id = env("MEMRY_UI_NOTE_ID"), let title = env("MEMRY_UI_NOTE_TITLE") { return (id, title) }
        let group = try appGroupWidgets()
        let data = try Data(contentsOf: group.appendingPathComponent("notes.json"))
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let notes = try XCTUnwrap(object["notes"] as? [String: [String: Any]], "the widget snapshot lists no notes")
        let note = try XCTUnwrap(
            notes.compactMap { id, note in (note["title"] as? String).map { (id, $0) } }.min { $0.1 < $1.1 },
            "the widget snapshot lists no titled note"
        )
        return note
    }

    /// Today's `YYYY-MM-DD` in the device's zone, as the journal keys it.
    func today() -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter.string(from: Date())
    }

    /// The collapsed navigation title, "Thu, Sep 24" (`JournalCopy.inlineTitle`).
    func inlineTitle(_ date: String) -> String {
        let parse = DateFormatter()
        parse.locale = Locale(identifier: "en_US_POSIX")
        parse.dateFormat = "yyyy-MM-dd"
        let show = DateFormatter()
        show.locale = Locale(identifier: "en_US_POSIX")
        show.dateFormat = "EEE, MMM d"
        return show.string(from: parse.date(from: date) ?? Date())
    }

    func element(_ identifier: String) -> XCUIElement {
        app.descendants(matching: .any)[identifier].firstMatch
    }

    func openLink(_ raw: String, coldStart: Bool = false) {
        let url = URL(string: raw)!
        app.open(url)
        if coldStart {
            _ = app.wait(for: .runningForeground, timeout: 15)
            pickVaultIfPrompted()
        }
    }

    func launchToVault(extraArguments: [String] = []) throws {
        app.launchArguments = ["-MEMRY_HIDE_TIPS", "YES"] + extraArguments
        app.launch()
        let signIn = app.descendants(matching: .any).matching(NSPredicate(
            format: "label IN {'Sign in to Memry', 'Already have an account? Sign in'}"
        )).firstMatch
        let back = app.buttons["BackButton"].firstMatch
        let dismissMissing = app.buttons["handoff.missing.done"].firstMatch
        let deadline = Date().addingTimeInterval(60)
        while Date() < deadline {
            if signIn.exists { throw XCTSkip("Signed out: sign in to the staging test account first.") }
            if app.tabBars.firstMatch.exists || app.buttons["Notes"].exists { return }
            if dismissMissing.exists {
                dismissMissing.tap()
            } else if back.exists {
                back.tap()
            } else {
                pickVaultIfPrompted()
            }
            sleep(1)
        }
        XCTFail("Vault shell did not open")
    }

    func pickVaultIfPrompted() {
        let names = (env("MEMRY_UI_VAULT") ?? "SandboxStaging|MemryNote").split(separator: "|").map(String.init)
        for name in names {
            let row = app.buttons[name].firstMatch
            if row.exists {
                row.tap()
                return
            }
        }
    }

    func waitForAny(_ identifiers: [String], timeout: TimeInterval) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if identifiers.contains(where: { element($0).exists }) { return true }
            RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        }
        return identifiers.contains(where: { element($0).exists })
    }

    func assertCalendarOpened(expectEventSheet: Bool) {
        XCTAssertTrue(element("calendar.screen").waitForExistence(timeout: 15))
        if expectEventSheet {
            XCTAssertTrue(element("calendar.sheet.event").waitForExistence(timeout: 15))
        }
    }

    func dismissCalendarSheetIfShown() {
        let sheet = element("calendar.sheet.event")
        if sheet.exists { sheet.swipeDown(velocity: .fast) }
    }

    func assertTasksTitle(contains expected: String) {
        let predicate = NSPredicate(format: "label CONTAINS[c] %@", expected)
        let match = app.descendants(matching: .any).matching(identifier: "tasks.titleMenu")
            .matching(predicate).firstMatch
        XCTAssertTrue(match.waitForExistence(timeout: 10), "tasks title did not contain \(expected)")
    }

    func dismissCaptureSheet() {
        let field = element("capture.field")
        if field.exists {
            field.swipeDown(velocity: .fast)
            _ = field.waitForNonExistence(timeout: 5)
        }
    }

    func deleteCurrentNewNote(titleField: XCUIElement) {
        let title = "[agent] \(run) link note"
        titleField.tap()
        titleField.typeText("\(title)\n")
        let more = app.buttons["More actions for this note"].firstMatch
        guard more.waitForExistence(timeout: 5) else { return }
        more.tap()
        let delete = app.buttons["trash"].firstMatch
        guard delete.waitForExistence(timeout: 5) else { return }
        let find = app.collectionViews.buttons["Find in note"].firstMatch.frame
        let anchor = app.coordinate(withNormalizedOffset: .zero)
            .withOffset(CGVector(dx: find.midX, dy: find.midY))
        for _ in 0 ..< 8 where !delete.isHittable {
            anchor.withOffset(CGVector(dx: 0, dy: 120))
                .press(forDuration: 0.1, thenDragTo: anchor.withOffset(CGVector(dx: 0, dy: -40)))
        }
        if delete.isHittable {
            delete.tap()
            let confirm = app.alerts.buttons["Delete"].firstMatch
            if confirm.waitForExistence(timeout: 5) { confirm.tap() }
        }
    }

    func setJournalFeature(enabled: Bool) throws {
        let menu = app.buttons["Menu"].firstMatch
        XCTAssertTrue(menu.waitForExistence(timeout: 10))
        menu.tap()
        let settings = app.buttons["Settings"].firstMatch
        if settings.waitForExistence(timeout: 5) { settings.tap() }
        let features = app.buttons["settings.row.features"].firstMatch
        XCTAssertTrue(features.waitForExistence(timeout: 10))
        features.tap()
        let toggle = app.switches["settings.features.journal"].firstMatch
        XCTAssertTrue(toggle.waitForExistence(timeout: 10))
        let isOn = (toggle.value as? String) == "1"
        if isOn != enabled {
            if toggle.switches.firstMatch.exists {
                toggle.switches.firstMatch.tap()
            } else {
                toggle.tap()
            }
        }
        let back = app.buttons["BackButton"].firstMatch
        if back.waitForExistence(timeout: 5) { back.tap() }
    }

    func attach(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
