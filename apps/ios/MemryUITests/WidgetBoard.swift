import XCTest

// #4921. The SpringBoard half of the widget proof harness: clear the app's
// widgets, add a kind in a family from the gallery, find the tile, read its
// texts, edit a parameter, tap a point in it, remove it, do the same on the
// Lock Screen, and add and tap controls in Control Center. Labels and identifiers are the ones iOS 26.5 shows in English;
// a step that cannot find its element fails with the label it looked for.
//
// A placed widget stays on the simulator for good, so only a tagged simulator
// ('iPhone 17 <tag>') runs this: see `WidgetPlacementUITests`.
@MainActor
struct WidgetBoard {
    /// The app's name under its icon and in the widget gallery.
    static let appName = "MemryNote"

    let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    let posterBoard = XCUIApplication(bundleIdentifier: "com.apple.PosterBoard")

    // MARK: Home Screen

    /// The app's widgets on the Home Screen page on screen. The app icon has
    /// the same identifier and no "Widget" value.
    var tiles: XCUIElementQuery {
        springboard.icons.matching(NSPredicate(format: "identifier == %@ AND value BEGINSWITH 'Widget'", Self.appName))
    }

    /// The first page of the Home Screen: Home leaves any app, and a second
    /// press scrolls back to page 1.
    func showFirstPage() {
        XCUIDevice.shared.press(.home)
        XCUIDevice.shared.press(.home)
        _ = springboard.otherElements["Home screen icons"].waitForExistence(timeout: 10)
    }

    /// Removes every widget of the app from the first page. Other pages are
    /// not searched: a tile placed there by hand stays.
    func clearHomeScreen() {
        showFirstPage()
        while let tile = tiles.allElementsBoundByIndex.first(where: \.exists) {
            remove(tile)
        }
    }

    /// Adds `widget` in `family` ("Small", "Medium") from the gallery and
    /// returns its tile. The gallery shows the kinds in the bundle's order and
    /// each kind's families in order, so it swipes until both match.
    ///
    /// Precondition: page 1 has room for the tile. SpringBoard puts a new
    /// widget on the page on screen, and the tile is looked up there only.
    func add(_ widget: String, family: String) -> XCUIElement {
        showFirstPage()
        let before = tiles.count
        pressEmptySpot()
        tap(springboard.buttons["Edit"], "Edit")
        tap(springboard.buttons["Add Widget"], "Add Widget")
        let search = springboard.searchFields["Search Widgets"]
        XCTAssertTrue(search.waitForExistence(timeout: 10), "no Search Widgets field")
        search.tap()
        search.typeText(Self.appName)
        tap(springboard.cells[Self.appName].firstMatch, "the gallery's \(Self.appName) row")
        // iPadOS 26.5 gives an extra large preview the value "Widget" alone.
        let value = family == "Extra Large" ? "Widget" : "Widget, \(family)"
        let preview = springboard.buttons.matching(
            NSPredicate(format: "label == %@ AND value == %@", "\(Self.appName), \(widget)", value)
        ).firstMatch
        // Each swipe shows the next preview; the app has more than 20.
        for _ in 0 ..< 56 where !preview.waitForExistence(timeout: 2) {
            springboard.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "\(Self.appName), ")).firstMatch
                .swipeLeft()
        }
        XCTAssertTrue(preview.exists, "the gallery has no \(widget) in \(family)")
        let add = springboard.buttons[" Add Widget"].exists
            ? springboard.buttons[" Add Widget"]
            : springboard.buttons["Add Widget"]
        tap(add, "Add Widget under the preview")
        tap(springboard.buttons["Done"], "Done")
        XCTAssertTrue(tiles.element(boundBy: before).waitForExistence(timeout: 15), "the \(widget) tile did not appear")
        return tiles.element(boundBy: before)
    }

    /// The tile's drawn area: its frame without the name under it.
    func content(of tile: XCUIElement) -> CGRect {
        tile.scrollViews.firstMatch.frame
    }

    /// Every label drawn inside the tile.
    func texts(in tile: XCUIElement) -> [String] {
        tile.staticTexts.allElementsBoundByIndex.map(\.label)
    }

    /// Edits one parameter of the tile's configuration and commits it by
    /// tapping above the sheet. `option` is an item of the parameter's list,
    /// such as a project under the Projects heading of a `String` parameter
    /// with dynamic options; the list scrolls until it is on screen.
    func edit(_ tile: XCUIElement, parameter: String, to option: String) {
        openOptions(tile, parameter: parameter)
        pick(option, parameter: parameter)
    }

    /// Picks `option` in the open option list and commits the edit.
    func pick(_ option: String, parameter: String) {
        let item = springboard.buttons[option].firstMatch
        XCTAssertTrue(item.waitForExistence(timeout: 15), "SpringBoard shows no \(option) option")
        for _ in 0 ..< 4 where !item.isHittable {
            springboard.swipeUp()
        }
        item.tap()
        springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.08)).tap()
        _ = springboard.buttons[parameter].waitForNonExistence(timeout: 10)
    }

    /// Whether the open option list shows `label`, an option or a heading.
    func showsOption(_ label: String) -> Bool {
        springboard.descendants(matching: .any)[label].firstMatch.waitForExistence(timeout: 10)
    }

    /// Opens the tile's edit sheet and the parameter's option list, a menu
    /// with the provider's sections under their headings.
    func openOptions(_ tile: XCUIElement, parameter: String) {
        openEditor(tile)
        showOptions(parameter)
    }

    /// Opens the tile's edit sheet.
    func openEditor(_ tile: XCUIElement) {
        press(tile)
        tap(springboard.buttons["com.apple.springboardhome.application-shortcut-item.configure-widget"], "Edit Widget")
    }

    /// Opens the option list of `parameter` in the open edit sheet. The row
    /// must be unset: once it holds a choice, its button is labelled with the
    /// chosen title instead of `parameter`.
    func showOptions(_ parameter: String) {
        tap(springboard.buttons[parameter], "the \(parameter) row")
    }

    /// Types `text` into the `parameter` text field of the open edit sheet.
    func type(_ text: String, into parameter: String) {
        let field = springboard.textFields[parameter].firstMatch
        tap(field, "the \(parameter) field")
        field.typeText(text)
    }

    /// Flips the tile's `parameter` switch in its edit sheet and commits the
    /// edit by tapping above the sheet.
    func toggle(_ tile: XCUIElement, parameter: String) {
        openEditor(tile)
        let toggle = springboard.switches[parameter].firstMatch
        XCTAssertTrue(toggle.waitForExistence(timeout: 15), "the edit sheet has no \(parameter) switch")
        let before = toggle.value as? String
        toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)).tap()
        XCTAssertNotEqual(toggle.value as? String, before, "the \(parameter) switch did not flip")
        springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.08)).tap()
        _ = toggle.waitForNonExistence(timeout: 10)
    }

    /// Taps a point of the tile's drawn area, in its own unit coordinates.
    func tap(_ tile: XCUIElement, at point: CGVector) {
        let area = content(of: tile)
        springboard.coordinate(withNormalizedOffset: .zero)
            .withOffset(CGVector(dx: area.minX + area.width * point.dx, dy: area.minY + area.height * point.dy))
            .tap()
    }

    func remove(_ tile: XCUIElement) {
        press(tile)
        tap(springboard.buttons["com.apple.springboardhome.application-shortcut-item.remove-widget"], "Remove Widget")
        tap(springboard.alerts.buttons["Remove"], "the alert's Remove")
        _ = tile.waitForNonExistence(timeout: 10)
    }

    // MARK: Lock Screen

    /// The app's widget of `kind` on the Lock Screen, while it is shown.
    func lockScreenTile(_ kind: String) -> XCUIElement {
        springboard.buttons["com.memrynote.app.widgets:\(kind)"].firstMatch
    }

    /// The Lock Screen over the Home Screen: a drag down from the top edge.
    func showLockScreen() {
        showFirstPage()
        let screen = springboard.coordinate(withNormalizedOffset: .zero)
        screen.withOffset(point(0.3, 0.005)).press(forDuration: 0.05, thenDragTo: screen.withOffset(point(0.3, 0.6)))
        _ = springboard.windows["SBCoverSheetWindow"].waitForExistence(timeout: 10)
    }

    /// Removes the app's widgets from the Lock Screen's row under the clock.
    func clearLockScreen() {
        showLockScreen()
        guard springboard.buttons.matching(identifierPrefix: "com.memrynote.app.widgets:").firstMatch.exists else {
            XCUIDevice.shared.press(.home)
            return
        }
        openLockScreenGallery()
        // The placed widgets sit in PosterBoard on iPhone and iPad alike.
        let icons = posterBoard.icons.matching(identifier: Self.appName)
        while let icon = icons.allElementsBoundByIndex.first(where: \.exists) {
            tapCenter(of: icon.buttons["DeleteButton"])
            _ = icon.waitForNonExistence(timeout: 5)
        }
        closeLockScreenEditor()
        XCTAssertFalse(
            springboard.buttons.matching(identifierPrefix: "com.memrynote.app.widgets:").firstMatch.exists,
            "a \(Self.appName) widget is still on the Lock Screen"
        )
    }

    /// Adds `widget` (accessory circular, its only Lock Screen family here)
    /// under the clock and returns the tile on the Lock Screen.
    func addToLockScreen(_ widget: String, kind: String) -> XCUIElement {
        showLockScreen()
        openLockScreenGallery()
        tap(lockScreenGallery.cells[Self.appName].firstMatch, "the Lock Screen gallery's \(Self.appName) row")
        tap(lockScreenGallery.buttons["\(Self.appName), \(widget)"], "the \(widget) preview")
        closeLockScreenEditor()
        let tile = lockScreenTile(kind)
        XCTAssertTrue(tile.waitForExistence(timeout: 10), "the \(widget) widget is not on the Lock Screen")
        return tile
    }

    /// Long-press, Customize, then the widget row's gallery. The row reports
    /// itself not hittable, so it is tapped at its centre.
    private func openLockScreenGallery() {
        springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45)).press(forDuration: 2)
        tap(springboard.buttons["posterboard-customize-button"], "Customize")
        if posterBoard.buttons["Lock Screen"].waitForExistence(timeout: 2) { posterBoard.buttons["Lock Screen"].tap() }
        let row = springboard.buttons["grouped-widgets-reticle-view"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), "no widget row under the clock")
        tapCenter(of: row)
        XCTAssertTrue(lockScreenGallery.cells.firstMatch.waitForExistence(timeout: 10), "no Add Widgets sheet")
    }

    /// The process that draws the Lock Screen's widget gallery: PosterBoard on
    /// iPhone, SpringBoard itself on iPad.
    private var lockScreenGallery: XCUIApplication {
        UIDevice.current.userInterfaceIdiom == .pad ? springboard : posterBoard
    }

    /// Closes the gallery sheet, saves the Lock Screen and leaves the
    /// wallpaper switcher for the Lock Screen itself.
    private func closeLockScreenEditor() {
        springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.12)).tap()
        tap(springboard.buttons["editing-done"], "Done")
        springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        _ = springboard.buttons["posterboard-customize-button"].waitForNonExistence(timeout: 5)
    }

    // MARK: Control Center

    /// Control Center: a drag down from the top right corner.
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

    /// Adds each control of `kinds` not yet in Control Center: "Add Controls",
    /// then "Add a Control" and the control's tile in the gallery. `attach`
    /// gets "controls-gallery" and "control-center" while each is on screen.
    func addControls(_ kinds: [String], attach: (String) -> Void) {
        XCUIDevice.shared.press(.home)
        openControlCenter()
        let missing = kinds.filter { !springboard.buttons[$0].exists }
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
        XCTAssertTrue(springboard.buttons[kinds[0]].waitForExistence(timeout: 10))
        attach("control-center")
        closeControlCenter()
    }

    func tapControl(_ kind: String) {
        openControlCenter()
        let control = springboard.buttons[kind].firstMatch
        XCTAssertTrue(control.waitForExistence(timeout: 10), "\(kind) is not in Control Center")
        control.tap()
    }

    // MARK: Steps

    private func pressEmptySpot() {
        springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.72)).press(forDuration: 2)
    }

    private func press(_ tile: XCUIElement) {
        let area = content(of: tile)
        springboard.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: area.midX, dy: area.midY))
            .press(forDuration: 1.5)
    }

    private func tap(_ element: XCUIElement, _ name: String) {
        XCTAssertTrue(element.waitForExistence(timeout: 15), "SpringBoard shows no \(name)")
        element.tap()
    }

    private func tapCenter(of element: XCUIElement) {
        let frame = element.frame
        springboard.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: frame.midX, dy: frame.midY)).tap()
    }

    private func point(_ across: CGFloat, _ down: CGFloat) -> CGVector {
        let size = springboard.frame.size
        return CGVector(dx: size.width * across, dy: size.height * down)
    }
}

private extension XCUIElementQuery {
    func matching(identifierPrefix prefix: String) -> XCUIElementQuery {
        matching(NSPredicate(format: "identifier BEGINSWITH %@", prefix))
    }
}
