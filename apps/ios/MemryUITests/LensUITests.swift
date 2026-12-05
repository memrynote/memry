import XCTest

// Lens step 09 (#5982): Lens end to end through the real UI. The Simulator
// has no camera, so each launch passes `--memry-lens-fixture <text>`, a Debug
// only hook that swaps the scanner and the camera for a screen whose Capture
// button hands over a rendered page of `<text>` (`LensFixtureCapture.swift`).
// Review, Vision, the save, the toast and search are the app's own.
//
// **Precondition:** the simulator is signed in to the staging test account.
// A test that lands on sign-in skips; a skip is not a pass.
//
// Every scan carries a number made for the run and `[agent] ui-<run>`, and
// every note is titled `[agent] ui-<run>…`; each test deletes what it made,
// and a teardown sweep deletes what a failed test left behind.
@MainActor
final class LensUITests: XCTestCase {
    let app = XCUIApplication()
    private var run = ""
    /// Printed on the fixture page only, so search finds it only there.
    private var token = ""
    /// What this test put in the synced staging vault and has not deleted yet.
    private var leftovers: [Leftover] = []

    private enum Leftover: Equatable {
        case note(title: String)
        case inbox(text: String)
    }

    override func setUp() async throws {
        continueAfterFailure = false
        run = "ui-\(UUID().uuidString.prefix(6).lowercased())"
        token = String(Int.random(in: 100_000 ... 999_999))
        leftovers = []
        addTeardownBlock { [self] in sweep() }
    }

    /// The fixture page: the search token, `label`, and the run tag that makes
    /// a leftover Inbox item sweepable by `[agent]`.
    private func fixture(_ label: String) -> String {
        "LENS \(token)|\(label)|[agent] \(run)"
    }

    // MARK: Flows

    /// Scan document > Searchable PDF > New note > toast > the note with its
    /// PDF, then Search finds the note by a word that is only in the scan.
    func testAScanSavedAsASearchablePDFOpensFromItsToastAndSearchFindsItsText() throws {
        try openNotes(fixture: fixture("HARBOR RECEIPT"))
        openScanDocumentFromNotes()
        capturePage()
        XCTAssertTrue(isSelected("lens.mode.searchablePDF"), "a document scan defaults to Searchable PDF")
        tap("lens.destination.newNote")
        let title = "[agent] \(run) lens pdf"
        replaceText(in: element("lens.destination.newNote.title"), with: title)
        leftovers.append(.note(title: title))
        save()

        openFromToast()
        XCTAssertTrue(notePage(title).waitForExistence(timeout: 15), "View did not open the new note")
        let pdf = scanPDF(named: "\(run) lens pdf.pdf")
        XCTAssertTrue(pdf.waitForExistence(timeout: 15), "the note shows no PDF named for its title")
        app.buttons["BackButton"].firstMatch.tap()

        tap("search.open")
        app.typeText(token)
        let hit = app.buttons.matching(NSPredicate(
            format: "identifier == 'search.result.note' AND label CONTAINS %@", title
        )).firstMatch
        XCTAssertTrue(hit.waitForExistence(timeout: 120), "search did not find the scan's text")
        hit.tap()
        XCTAssertTrue(notePage(title).waitForExistence(timeout: 15), "the search hit did not open the note")
        deleteNote(title)
    }

    /// Every output mode and destination chip selects, and Text only saves
    /// to Inbox, whose item opens from the toast.
    func testModesAndDestinationsSwitchAndTextOnlyGoesToInbox() throws {
        try openNotes(fixture: fixture("INBOX PAGE"))
        openScanDocumentFromNotes()
        capturePage()
        for mode in ["images", "documentAndText", "searchablePDF", "ocrText"] {
            tap("lens.mode.\(mode)")
            XCTAssertTrue(isSelected("lens.mode.\(mode)"), "\(mode) did not select")
        }
        let destinations = [
            ("existingNote", "lens.destination.existingNote.picker"),
            ("journal", "lens.destination.journal.today"),
            ("newNote", "lens.destination.newNote.title"),
            ("inbox", "lens.destination.inbox.summary")
        ]
        for (kind, control) in destinations {
            tap("lens.destination.\(kind)")
            if kind == "existingNote" {
                // With no note picked yet, the chip opens the note picker.
                let picker = app.navigationBars["Choose note"].firstMatch
                XCTAssertTrue(picker.waitForExistence(timeout: 10), "Existing note opened no picker")
                picker.buttons["Cancel"].firstMatch.tap()
                XCTAssertTrue(picker.waitForNonExistence(timeout: 10))
            }
            XCTAssertTrue(isSelected("lens.destination.\(kind)"), "\(kind) did not select")
            XCTAssertTrue(element(control).waitForExistence(timeout: 5), "\(kind) shows no \(control)")
        }
        leftovers.append(.inbox(text: token))
        save()

        openFromToast()
        let row = inboxRow(containing: token)
        let opened = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", token))
        XCTAssertTrue(opened.firstMatch.waitForExistence(timeout: 15), "View did not open the Inbox item")
        openInboxList()
        XCTAssertTrue(row.waitForExistence(timeout: 15), "the scanned text is not in Inbox")
        deleteFromInbox(containing: token)
    }

    /// Scan document from a note's paperclip saves Document + Text into that
    /// note: the PDF, then its text below it.
    func testScanDocumentFromTheEditorPutsTheScanAndItsTextInTheOpenNote() throws {
        try openNotes(fixture: fixture("CURRENT NOTE"))
        let title = "[agent] \(run) lens current"
        leftovers.append(.note(title: title))
        makeNote(title)
        attach("Scan document")
        capturePage()
        XCTAssertTrue(isSelected("lens.destination.currentNote"), "an editor scan defaults to this note")
        tap("lens.mode.documentAndText")
        save()

        let pdf = scanPDF(named: "Scan ")
        XCTAssertTrue(pdf.waitForExistence(timeout: 15), "the note shows no PDF named Scan <date>")
        let text = app.textViews.matching(NSPredicate(
            format: "identifier BEGINSWITH 'note.block.' AND value CONTAINS %@", token
        )).firstMatch
        XCTAssertTrue(text.waitForExistence(timeout: 15), "the scan's text is not in the note")
        XCTAssertGreaterThan(text.frame.minY, pdf.frame.minY, "the text goes below the scan")
        deleteNote(title)
    }

    /// The Simulator has no camera text input (#6120): neither the editor's
    /// paperclip nor Quick Capture offers Scan text.
    func testScanTextIsNotOfferedWithoutTheCameraTextInput() throws {
        try openNotes(fixture: nil)
        let title = "[agent] \(run) lens text"
        leftovers.append(.note(title: title))
        makeNote(title)
        let paperclip = app.buttons["Attach"].firstMatch
        XCTAssertTrue(paperclip.waitForExistence(timeout: 10), "no paperclip")
        paperclip.tap()
        XCTAssertTrue(app.buttons["Scan document"].firstMatch.waitForExistence(timeout: 5), "no Scan document")
        XCTAssertFalse(app.buttons["Scan text"].exists, "the paperclip offers Scan text without a camera")
        // A tap outside closes the menu.
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.15)).tap()
        deleteNote(title)

        let notes = app.buttons["Notes"].firstMatch
        XCTAssertTrue(notes.waitForExistence(timeout: 10))
        notes.tap()
        tap("capture.open")
        XCTAssertTrue(element("capture.scan.document").waitForExistence(timeout: 10))
        XCTAssertFalse(element("capture.scan.text").exists, "Quick Capture offers Scan text without a camera")
        app.swipeDown(velocity: .fast)
    }

    /// Quick Capture's Scan document saves to Inbox, the last chip in the
    /// row. The review scrolls that chip into view, so the user sees where
    /// the scan goes without scrolling the row.
    func testQuickCaptureScanShowsItsInboxDestinationOnScreen() throws {
        try openNotes(fixture: fixture("QUICK CAPTURE"))
        let notes = app.buttons["Notes"].firstMatch
        XCTAssertTrue(notes.waitForExistence(timeout: 10))
        notes.tap()
        tap("capture.open")
        tap("capture.scan.document")
        capturePage()
        reveal(element("lens.destination.newNote"))
        let inbox = element("lens.destination.inbox")
        XCTAssertTrue(waitUntil(5) { inbox.isSelected }, "Quick Capture's scan does not default to Inbox")
        XCTAssertTrue(
            app.windows.firstMatch.frame.contains(inbox.frame),
            "the selected Inbox chip sits off screen at \(inbox.frame)"
        )
        app.buttons["Cancel"].firstMatch.tap()
        let discard = app.buttons["Discard"].firstMatch
        XCTAssertTrue(discard.waitForExistence(timeout: 5))
        discard.tap()
        XCTAssertTrue(element("lens.review.save").waitForNonExistence(timeout: 10))
    }

    // MARK: Lens

    private func openScanDocumentFromNotes() {
        let add = app.buttons["notes.addButton"].firstMatch
        XCTAssertTrue(add.waitForExistence(timeout: 10))
        add.press(forDuration: 1)
        // A context menu item keeps its label; its identifier may not reach XCUITest.
        let item = app.buttons.matching(NSPredicate(
            format: "identifier == 'notes.create.scanDocument' OR label == 'Scan document'"
        )).firstMatch
        XCTAssertTrue(item.waitForExistence(timeout: 10), "the + menu offers no Scan document")
        item.tap()
    }

    /// The fixture camera's Capture, then the review with its text read.
    private func capturePage() {
        tap("lens.fixture.capture")
        XCTAssertTrue(element("lens.review.save").waitForExistence(timeout: 15), "review did not open")
        let progress = element("lens.review.ocrProgress")
        XCTAssertTrue(waitUntil(30) { !progress.exists }, "Vision did not finish")
    }

    /// Taps Save. The shell's toast shows once the sheet is gone and lives
    /// four seconds from then (#6667).
    private func save() {
        let button = element("lens.review.save")
        XCTAssertTrue(waitUntil { button.isEnabled }, "Save stayed disabled")
        button.tap()
    }

    private func openFromToast() {
        let view = app.buttons["capture.toast.view"].firstMatch
        XCTAssertTrue(view.waitForExistence(timeout: 30), "the save showed no toast")
        view.tap()
    }

    private func attach(_ source: String) {
        let paperclip = app.buttons["Attach"].firstMatch
        XCTAssertTrue(paperclip.waitForExistence(timeout: 10), "no paperclip")
        paperclip.tap()
        let item = app.buttons[source].firstMatch
        XCTAssertTrue(item.waitForExistence(timeout: 5), "no \(source)")
        item.tap()
    }

    private func isSelected(_ identifier: String) -> Bool {
        let chip = element(identifier)
        reveal(chip)
        return waitUntil(5) { chip.isSelected }
    }

    // MARK: Notes

    private func openNotes(fixture: String?) throws {
        // A tip's popover covers the page and takes the next tap.
        app.launchArguments = ["-MEMRY_HIDE_TIPS", "YES"]
        if let fixture { app.launchArguments += ["--memry-lens-fixture", fixture] }
        app.launch()
        let name = ProcessInfo.processInfo.environment["MEMRY_UI_VAULT"] ?? "MemryNote"
        let vault = app.staticTexts[name]
        let notesTab = app.buttons["Notes"].firstMatch
        let signIn = app.descendants(matching: .any).matching(NSPredicate(
            format: "label IN {'Sign in to Memry', 'Already have an account? Sign in'}"
        )).firstMatch
        // A restored note page hides the tab bar: back out of it.
        let back = app.buttons["BackButton"]
        let deadline = Date().addingTimeInterval(60)
        while Date() < deadline, !(notesTab.exists && notesTab.isHittable) {
            if signIn.exists { throw XCTSkip("Signed out: sign in to the staging test account first.") }
            if vault.exists, vault.isHittable { vault.tap() }
            if back.exists, back.isHittable { back.tap() }
            Thread.sleep(forTimeInterval: 0.5)
        }
        notesTab.tap()
        XCTAssertTrue(app.buttons["notes.addButton"].waitForExistence(timeout: 10))
    }

    private func makeNote(_ title: String) {
        app.buttons["notes.addButton"].firstMatch.tap()
        let field = app.textFields["Title"]
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        field.typeText("\(title)\n")
        let block = app.textViews.matching(NSPredicate(format: "identifier BEGINSWITH 'note.block.'")).firstMatch
        XCTAssertTrue(block.waitForExistence(timeout: 10))
    }

    /// A saved scan's "Open <name>" button under its preview: the new note's
    /// title or `Scan <date> at <time>.pdf`, never the stored `<prefix>-` name.
    private func scanPDF(named name: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(
            format: "label BEGINSWITH 'Open ' AND label CONTAINS %@ AND NOT (label MATCHES %@)",
            name, "Open [0-9a-z]{6}-.*"
        )).firstMatch
    }

    private func notePage(_ title: String) -> XCUIElement {
        app.textFields.matching(NSPredicate(format: "value == %@", title)).firstMatch
    }

    /// Back to the Notes list, then the row's long-press Delete.
    private func deleteNote(_ title: String) {
        let back = app.buttons["BackButton"].firstMatch
        while back.exists, back.isHittable { back.tap() }
        let row = noteRow(title)
        XCTAssertTrue(row.waitForExistence(timeout: 10), "no row for the test note")
        row.press(forDuration: 1)
        let delete = app.buttons["Delete note"].firstMatch
        XCTAssertTrue(delete.waitForExistence(timeout: 5), "the row's menu offers no Delete note")
        delete.tap()
        let confirm = app.buttons["Delete"].firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 5), "Delete note asked for no confirmation")
        confirm.tap()
        XCTAssertTrue(row.waitForNonExistence(timeout: 10))
        leftovers.removeAll { $0 == .note(title: title) }
    }

    private func noteRow(_ title: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label CONTAINS %@", title)).firstMatch
    }

}

extension LensUITests {
    // MARK: Cleanup

    /// Deletes what a failed test left in the synced vault. It relaunches
    /// first, since the failure can leave a sheet or a menu up, and skips an
    /// item the test never got to save.
    private func sweep() {
        guard !leftovers.isEmpty else { return }
        continueAfterFailure = true
        app.terminate()
        guard (try? openNotes(fixture: nil)) != nil else { return }
        for case let .note(title) in leftovers where noteRow(title).waitForExistence(timeout: 10) {
            deleteNote(title)
        }
        for case let .inbox(text) in leftovers {
            openInboxTab()
            deleteFromInbox(containing: text)
        }
    }

    // MARK: Inbox

    private func inboxRow(containing text: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'inbox.row.' AND label CONTAINS %@", text))
            .firstMatch
    }

    private func openInboxList() {
        let back = app.buttons["BackButton"].firstMatch
        if back.exists, back.isHittable { back.tap() }
        let add = app.buttons["inbox.addButton"].firstMatch
        XCTAssertTrue(add.waitForExistence(timeout: 15), "Inbox did not show its list")
    }

    /// Inbox sits in the tab bar or behind Menu.
    private func openInboxTab() {
        let tab = app.buttons.matching(NSPredicate(
            format: "label == 'Inbox' AND identifier != 'inbox.titleMenu'"
        )).firstMatch
        if tab.waitForExistence(timeout: 5) {
            tab.tap()
        } else {
            app.buttons["Menu"].firstMatch.tap()
            tap("menu.inbox")
        }
        XCTAssertTrue(app.buttons["inbox.addButton"].firstMatch.waitForExistence(timeout: 20), "Inbox did not open")
    }

    /// Archive, then Delete permanently from Archived. A row a failed test
    /// already archived goes straight to the second step.
    private func deleteFromInbox(containing text: String) {
        let row = inboxRow(containing: text)
        if row.waitForExistence(timeout: 10) {
            row.swipeLeft()
            tap("inbox.swipe.archive")
            XCTAssertTrue(row.waitForNonExistence(timeout: 10), "the archived row stayed")
        }
        selectInboxView("archived")
        let archived = inboxRow(containing: text)
        XCTAssertTrue(archived.waitForExistence(timeout: 10), "the capture is not under Archived")
        archived.swipeLeft()
        tap("inbox.archived.delete")
        let confirm = app.buttons["Delete permanently"].firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 5))
        confirm.tap()
        XCTAssertTrue(archived.waitForNonExistence(timeout: 10), "the capture was not deleted")
        leftovers.removeAll { $0 == .inbox(text: text) }
        selectInboxView("inbox")
    }

    private func selectInboxView(_ view: String) {
        tap("inbox.titleMenu")
        tap("inbox.view.\(view)")
    }

    // MARK: Helpers

    private func element(_ identifier: String) -> XCUIElement {
        app.descendants(matching: .any)[identifier].firstMatch
    }

    private func tap(_ identifier: String) {
        let target = element(identifier)
        XCTAssertTrue(target.waitForExistence(timeout: 10), "\(identifier) is missing")
        reveal(target)
        target.tap()
    }

    /// Scrolls the review up until `element` sits clear of its Save footer,
    /// which floats over the bottom of the scroll view.
    private func reveal(_ element: XCUIElement) {
        let footer = self.element("lens.review.save")
        func clear() -> Bool {
            guard element.isHittable else { return false }
            guard footer.exists else { return true }
            return element.frame.maxY < footer.frame.minY - 8
        }
        var tries = 0
        while !clear(), tries < 6 {
            let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.6))
            start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: -200)))
            tries += 1
        }
    }

    private func replaceText(in field: XCUIElement, with text: String) {
        reveal(field)
        field.tap()
        let current = field.value as? String ?? ""
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: current.count) + text)
    }

    private func waitUntil(_ seconds: TimeInterval = 10, _ condition: () -> Bool) -> Bool {
        let deadline = Date().addingTimeInterval(seconds)
        while Date() < deadline {
            if condition() { return true }
            Thread.sleep(forTimeInterval: 0.25)
        }
        return condition()
    }
}
