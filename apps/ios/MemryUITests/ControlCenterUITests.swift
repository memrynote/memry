import XCTest

// #4937. The five controls, added to Control Center from the controls gallery
// and tapped with the app terminated.
//
// **Preconditions:** the app has run once and holds an open vault. A local
// vault ("Start on this iPhone") is enough. Adding controls changes the
// simulator's Control Center for good, so the class skips on the shared
// simulators and runs only on a tagged one (`iPhone 17 <tag>`).
@MainActor
final class ControlCenterUITests: XCTestCase {
    private let app = XCUIApplication()
    private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")

    private let controls: [(kind: String, destination: [String])] = [
        ("memry.control.new-task", ["tasks.composer"]),
        ("memry.control.new-note", ["note.read"]),
        ("memry.control.capture", ["capture.field"]),
        ("memry.control.journal-today", ["journal.day"]),
        ("memry.control.search", ["search.results", "search.close"])
    ]

    override func setUp() async throws {
        continueAfterFailure = false
        #if !targetEnvironment(simulator)
        throw XCTSkip("Places controls: run on a tagged simulator, not a device.")
        #endif
        let shared = ["iPhone 17", "iPhone 17 Pro", "iPad Air 13-inch (M4)", "iPad mini (A17 Pro)"]
        let name = ProcessInfo.processInfo.environment["SIMULATOR_DEVICE_NAME"] ?? ""
        if shared.contains(name) { throw XCTSkip("Places controls: run on a tagged simulator, not \(name).") }
    }

    func testEachControlOpensItsDestinationFromATerminatedApp() throws {
        try launchToVault()
        try addControls()
        for (kind, destination) in controls {
            app.terminate()
            tapControl(kind)
            XCTAssertTrue(app.wait(for: .runningForeground, timeout: 20), "\(kind) did not open the app")
            XCTAssertTrue(waitForAny(destination, timeout: 25), "\(kind) did not open \(destination)")
            attach("control-\(kind)")
        }
    }

    func testJournalTodayControlShowsPageOffWithJournalOff() throws {
        try launchToVault()
        try addControls()
        try setJournalFeature(enabled: false)
        addTeardownBlock { @MainActor [self] in try? setJournalFeature(enabled: true) }

        app.terminate()
        tapControl("memry.control.journal-today")
        let done = app.buttons["handoff.missing.done"].firstMatch
        XCTAssertTrue(done.waitForExistence(timeout: 25), "page-off sheet did not appear")
        attach("control-journal-today-page-off")
        done.tap()
        XCTAssertTrue(done.waitForNonExistence(timeout: 10))
    }
}

private extension ControlCenterUITests {
    func launchToVault() throws {
        app.launchArguments = ["-MEMRY_HIDE_TIPS", "YES"]
        app.launch()
        let onboarding = app.buttons["Get started"].firstMatch
        let deadline = Date().addingTimeInterval(60)
        while Date() < deadline {
            if onboarding.exists { throw XCTSkip("No vault: start one on this iPhone first.") }
            if app.tabBars.firstMatch.exists || app.buttons["Notes"].exists { return }
            sleep(1)
        }
        XCTFail("Vault shell did not open")
    }

    func openControlCenter() {
        let top = springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.92, dy: 0.005))
        let middle = springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.92, dy: 0.6))
        top.press(forDuration: 0.1, thenDragTo: middle)
        XCTAssertTrue(springboard.otherElements["cc-root-folder-view"].waitForExistence(timeout: 10))
    }

    func closeControlCenter() {
        XCUIDevice.shared.press(.home)
        _ = springboard.otherElements["cc-root-folder-view"].waitForNonExistence(timeout: 5)
    }

    /// The route: Control Center, "Add Controls", then "Add a Control" and
    /// the control's tile in the gallery, once per control not yet placed.
    func addControls() throws {
        XCUIDevice.shared.press(.home)
        openControlCenter()
        let missing = controls.map(\.kind).filter { !springboard.buttons[$0].exists }
        guard !missing.isEmpty else {
            attach("control-center")
            return closeControlCenter()
        }
        springboard.buttons["Add Controls"].firstMatch.tap()
        for (index, kind) in missing.enumerated() {
            let add = springboard.buttons["Add a Control"].firstMatch
            XCTAssertTrue(add.waitForExistence(timeout: 10))
            add.tap()
            let tile = springboard.buttons[kind].firstMatch
            XCTAssertTrue(tile.waitForExistence(timeout: 10), "\(kind) is not in the controls gallery")
            if index == 0 { attach("controls-gallery") }
            if !tile.isHittable { springboard.swipeUp() }
            tile.tap()
            XCTAssertTrue(add.waitForExistence(timeout: 10))
        }
        // A tap on the background leaves edit mode.
        springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.7)).tap()
        XCTAssertTrue(springboard.buttons[controls[0].kind].waitForExistence(timeout: 10))
        attach("control-center")
        closeControlCenter()
    }

    func tapControl(_ kind: String) {
        openControlCenter()
        let control = springboard.buttons[kind].firstMatch
        XCTAssertTrue(control.waitForExistence(timeout: 10), "\(kind) is not in Control Center")
        control.tap()
    }

    func waitForAny(_ identifiers: [String], timeout: TimeInterval) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        repeat {
            if identifiers.contains(where: { app.descendants(matching: .any)[$0].firstMatch.exists }) { return true }
            RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        } while Date() < deadline
        return false
    }

    func setJournalFeature(enabled: Bool) throws {
        if app.state != .runningForeground { try launchToVault() }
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
        if ((toggle.value as? String) == "1") != enabled {
            if toggle.switches.firstMatch.exists { toggle.switches.firstMatch.tap() } else { toggle.tap() }
        }
        let back = app.buttons["BackButton"].firstMatch
        if back.waitForExistence(timeout: 5) { back.tap() }
    }

    func attach(_ name: String) {
        // Lets the launch zoom and the sheet finish before the screenshot.
        sleep(2)
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
