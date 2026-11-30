import XCTest

// #4921. The SpringBoard half of the widget proof harness: clear the app's
// widgets, add a kind in a family from the gallery, find the tile, read its
// texts, edit a parameter, tap a point in it, remove it, and do the same on the
// Lock Screen. Labels and identifiers are the ones iOS 26.5 shows in English;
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

    /// Removes every widget of the app from the first page.
    func clearHomeScreen() {
        showFirstPage()
        while let tile = tiles.allElementsBoundByIndex.first(where: \.exists) {
            remove(tile)
        }
    }

    /// Adds `widget` in `family` ("Small", "Medium") from the gallery and
    /// returns its tile. The gallery shows the kinds in the bundle's order and
    /// each kind's families in order, so it swipes until both match.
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
        let preview = springboard.buttons.matching(
            NSPredicate(format: "label == %@ AND value == %@", "\(Self.appName), \(widget)", "Widget, \(family)")
        ).firstMatch
        for _ in 0 ..< 8 where !preview.waitForExistence(timeout: 2) {
            springboard.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "\(Self.appName), ")).firstMatch
                .swipeLeft()
        }
        XCTAssertTrue(preview.exists, "the gallery has no \(widget) in \(family)")
        let add = springboard.buttons[" Add Widget"].exists ? springboard.buttons[" Add Widget"] : springboard.buttons["Add Widget"]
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
    /// tapping above the sheet.
    func edit(_ tile: XCUIElement, parameter: String, to option: String) {
        press(tile)
        tap(springboard.buttons["com.apple.springboardhome.application-shortcut-item.configure-widget"], "Edit Widget")
        tap(springboard.buttons[parameter], "the \(parameter) row")
        tap(springboard.buttons[option], "the \(option) option")
        springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.08)).tap()
        _ = springboard.buttons[parameter].waitForNonExistence(timeout: 10)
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
        springboard.buttons["com.memrynote.app.widgets:\(kind)"]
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
        let icons = posterBoard.icons.matching(identifier: Self.appName)
        while let icon = icons.allElementsBoundByIndex.first(where: \.exists) {
            tapCenter(of: icon.buttons["DeleteButton"])
            _ = icon.waitForNonExistence(timeout: 5)
        }
        closeLockScreenEditor()
    }

    /// Adds `widget` (accessory circular, its only Lock Screen family here)
    /// under the clock and returns the tile on the Lock Screen.
    func addToLockScreen(_ widget: String, kind: String) -> XCUIElement {
        showLockScreen()
        openLockScreenGallery()
        tap(posterBoard.cells[Self.appName].firstMatch, "the Lock Screen gallery's \(Self.appName) row")
        tap(posterBoard.buttons["\(Self.appName), \(widget)"], "the \(widget) preview")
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
        XCTAssertTrue(springboard.navigationBars["Add Widgets"].waitForExistence(timeout: 10), "no Add Widgets sheet")
    }

    /// Closes the gallery sheet, saves the Lock Screen and leaves the
    /// wallpaper switcher for the Lock Screen itself.
    private func closeLockScreenEditor() {
        springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.12)).tap()
        tap(springboard.buttons["editing-done"], "Done")
        springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        _ = springboard.buttons["posterboard-customize-button"].waitForNonExistence(timeout: 5)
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

    private func point(_ x: CGFloat, _ y: CGFloat) -> CGVector {
        let size = springboard.frame.size
        return CGVector(dx: size.width * x, dy: size.height * y)
    }
}

private extension XCUIElementQuery {
    func matching(identifierPrefix prefix: String) -> XCUIElementQuery {
        matching(NSPredicate(format: "identifier BEGINSWITH %@", prefix))
    }
}
