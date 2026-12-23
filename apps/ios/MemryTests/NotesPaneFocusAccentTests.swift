import MemryCore
import SwiftUI
import Testing
import UIKit

@testable import Memry

// #6682. In the iPad split view the focused pane's 2pt accent runs along the
// bottom edge of its cover band instead of across the photo, and stays along
// the pane's top for a note with no cover. The stage is the production
// `NotesDetailColumn` over a scratch vault, so every page is the production
// `NoteReadView` and its `NoteCoverSection`. The band's edge is worked out
// from the page's own scroll view, never from what the band reported, and
// the accent's place is read from the rendered pixels.

extension KeyWindowSuites {
    @MainActor
    @Suite("Split focus accent over a cover", .serialized)
    struct NotesPaneFocusAccentTests {
        // MARK: placement

        @Test(.timeLimit(.minutes(1)), arguments: NotesPaneSlot.allCases, [false, true])
        func the_accent_runs_along_the_bands_bottom_edge(slot: NotesPaneSlot, dark: Bool) async throws {
            let stage = try await AccentStage(dark: dark)
            defer { stage.close() }
            try await stage.split(main: stage.covered, side: stage.other, focus: slot)
            let name = "\(slot.rawValue)-\(dark ? "dark" : "light")"
            Attachment.record(try #require(stage.screenshot().pngData()), named: "focus-accent-\(name).png")

            let bottom = try stage.bandBottom(in: slot)
            #expect(bottom > (try stage.headerButtonsBottom(in: slot)), "the band does not reach under the header")
            try await stage.expectAccent(in: slot, at: bottom)
            let other: NotesPaneSlot = slot == .main ? .side : .main
            #expect(try stage.accentRows(in: other).isEmpty, "the unfocused pane drew an accent")
        }

        @Test(.timeLimit(.minutes(1)), arguments: NotesPaneSlot.allCases, [false, true])
        func a_pane_without_a_cover_keeps_the_accent_at_its_top(slot: NotesPaneSlot, dark: Bool) async throws {
            let stage = try await AccentStage(dark: dark)
            defer { stage.close() }
            try await stage.split(main: stage.plain, side: stage.plainToo, focus: slot)
            Attachment.record(
                try #require(stage.screenshot().pngData()),
                named: "focus-accent-none-\(slot.rawValue)-\(dark ? "dark" : "light").png"
            )
            try await stage.expectAccent(in: slot, at: 0)
        }

        @Test(.timeLimit(.minutes(1)))
        func a_focused_pane_beside_a_pane_with_a_cover_follows_only_its_own_note() async throws {
            let stage = try await AccentStage(dark: false)
            defer { stage.close() }
            try await stage.split(main: stage.plain, side: stage.covered, focus: .main)
            try await stage.expectAccent(in: .main, at: 0)
            #expect(try stage.accentRows(in: .side).isEmpty)
        }

        // MARK: the note changing under the accent

        @Test(.timeLimit(.minutes(1)))
        func the_accent_leaves_a_removed_cover_and_returns_to_an_added_one() async throws {
            let stage = try await AccentStage(dark: false)
            defer { stage.close() }
            try await stage.split(main: stage.covered, side: stage.other, focus: .main)
            try await stage.expectAccent(in: .main, at: try stage.bandBottom(in: .main))

            try await stage.setCover(of: stage.covered, to: nil)
            try await stage.expectAccent(in: .main, at: 0)

            try await stage.setCover(of: stage.covered, to: AccentStage.wash)
            try await stage.expectAccent(in: .main, at: try stage.bandBottom(in: .main))
        }

        @Test(.timeLimit(.minutes(1)))
        func a_note_swapped_into_the_pane_brings_its_own_edge() async throws {
            let stage = try await AccentStage(dark: false)
            defer { stage.close() }
            try await stage.split(main: stage.covered, side: stage.other, focus: .main)

            stage.router.open(NoteRoute(id: stage.plain), in: .main)
            try await stage.expectAccent(in: .main, at: 0)

            stage.router.open(NoteRoute(id: stage.pushed), in: .main)
            try await stage.expectAccent(in: .main, at: try stage.bandBottom(in: .main))
        }

        /// REVIEW-6817 #3: the popped note's band keeps its place and reports
        /// nothing new, while the page leaving it lifts its own edge.
        @Test(.timeLimit(.minutes(1)))
        func a_push_then_a_pop_then_the_split_opening_finds_the_notes_edge() async throws {
            let stage = try await AccentStage(dark: false)
            defer { stage.close() }
            stage.router.splitFits = false
            stage.router.select(NoteRoute(id: stage.covered))
            stage.router.openToTheSide(NoteRoute(id: stage.other))
            stage.router.activate(.main)
            try await stage.waitForPage(in: .main)

            stage.router.follow(NoteRoute(id: stage.pushed), in: .main)
            try await stage.settle()
            stage.router.setTrail([], in: .main)
            try await stage.settle()
            stage.router.splitFits = true
            try await stage.waitForPage(in: .main)

            try await stage.expectAccent(in: .main, at: try stage.bandBottom(in: .main))
        }

        /// VERIFY-6817 #1: opening the split clears a stack whose top is the
        /// covered note. The new root page for that note places its edge, and
        /// the popped page for the same note disappears after it.
        @Test(.timeLimit(.minutes(1)))
        func the_split_opening_over_a_followed_note_keeps_its_edge() async throws {
            let stage = try await AccentStage(dark: false)
            defer { stage.close() }
            stage.router.splitFits = false
            stage.router.select(NoteRoute(id: stage.covered))
            stage.router.openToTheSide(NoteRoute(id: stage.other))
            stage.router.activate(.main)
            try await stage.waitForPage(in: .main)

            stage.router.follow(NoteRoute(id: stage.pushed), in: .main)
            try await stage.settle()
            stage.router.splitFits = true
            try await stage.waitForPage(in: .main)
            try await stage.settle()

            try await stage.expectAccent(in: .main, at: try stage.bandBottom(in: .main))
        }

        // MARK: scrolling

        @Test(.timeLimit(.minutes(1)), arguments: NotesPaneSlot.allCases)
        func the_accent_rides_the_band_and_stops_at_the_header(slot: NotesPaneSlot) async throws {
            let stage = try await AccentStage(dark: false)
            defer { stage.close() }
            try await stage.split(main: stage.covered, side: stage.other, focus: slot)
            let rest = try stage.bandBottom(in: slot)
            let header = try stage.headerBottom(in: slot)

            try stage.scroll(slot, by: 40)
            let partway = try stage.bandBottom(in: slot)
            #expect(abs(partway - (rest - 40)) <= 1, "the band did not scroll")
            try await stage.expectAccent(in: slot, at: partway)

            try stage.scroll(slot, by: 600)
            #expect(try stage.bandBottom(in: slot) < header)
            Attachment.record(
                try #require(stage.screenshot().pngData()), named: "focus-accent-scrolled-\(slot.rawValue).png"
            )
            try await stage.expectAccent(in: slot, at: header)
            #expect(header >= (try stage.headerButtonsBottom(in: slot)), "the accent crosses the header's buttons")

            try stage.scroll(slot, by: 0)
            try await stage.expectAccent(in: slot, at: rest)
        }

        // MARK: the pure placement

        @Test func the_offset_is_the_bands_bottom_held_below_the_header() {
            #expect(NotesPaneFocusAccent.offset(edge: nil, paneTop: 20) == 0)
            #expect(NotesPaneFocusAccent.offset(edge: .init(bottom: 220, header: 70), paneTop: 20) == 200)
            #expect(NotesPaneFocusAccent.offset(edge: .init(bottom: 60, header: 70), paneTop: 20) == 70)
        }

        /// REVIEW-6817 #3, in each order SwiftUI may tell the pane: the note
        /// the pane shows keeps its edge whatever the other page reports.
        @Test func a_page_leaving_or_hidden_never_moves_the_shown_notes_edge() {
            let shown = NotesPaneCover.Edge(bottom: 188, header: 76)
            let (page, other) = (NotesPaneCover.Owner(), NotesPaneCover.Owner())
            // Popped: the pushed page lifts after the note reappears.
            let popped = NotesPaneCover()
            popped.place(198, header: 76, for: "pushed", owner: other)
            popped.place(188, header: 76, for: "note", owner: page)
            popped.lift(for: "pushed", owner: other)
            #expect(popped.edge(for: "note") == shown)
            // A leaving page reports once more after the note did.
            let late = NotesPaneCover()
            late.place(188, header: 76, for: "note", owner: page)
            late.place(242, header: 76, for: "leaving", owner: other)
            #expect(late.edge(for: "note") == shown)
            late.lift(for: "note", owner: page)
            #expect(late.edge(for: "note") == nil)
            // The page pushed over reappears where it was and reports nothing.
            late.restore(for: "note", owner: page)
            #expect(late.edge(for: "note") == shown)
        }

        /// VERIFY-6817 r2: the leaving copy of the note reports last, then
        /// lifts; the new page's edge stays.
        @Test func a_leaving_copy_placing_last_falls_back_to_the_new_pages_edge() {
            let (root, popped) = (NotesPaneCover.Owner(), NotesPaneCover.Owner())
            let pane = NotesPaneCover()
            pane.place(188, header: 76, for: "note", owner: root)
            pane.place(198, header: 76, for: "note", owner: popped)
            #expect(pane.edge(for: "note") == NotesPaneCover.Edge(bottom: 198, header: 76))
            pane.lift(for: "note", owner: popped)
            #expect(pane.edge(for: "note") == NotesPaneCover.Edge(bottom: 188, header: 76))
            pane.lift(for: "note", owner: root)
            #expect(pane.edge(for: "note") == nil)
        }

        /// VERIFY-6817 #1, on the model: two pages on one note, the new one
        /// placing before the old one lifts.
        @Test func a_leaving_copy_of_the_note_never_lifts_the_new_pages_edge() {
            let (root, popped) = (NotesPaneCover.Owner(), NotesPaneCover.Owner())
            let pane = NotesPaneCover()
            pane.place(198, header: 76, for: "note", owner: popped)
            pane.place(188, header: 76, for: "note", owner: root)
            pane.lift(for: "note", owner: popped)
            #expect(pane.edge(for: "note") == NotesPaneCover.Edge(bottom: 188, header: 76))
            // The popped page reappearing is the newest page again.
            pane.restore(for: "note", owner: popped)
            #expect(pane.edge(for: "note") == NotesPaneCover.Edge(bottom: 198, header: 76))
            pane.lift(for: "note", owner: popped)
            pane.lift(for: "note", owner: root)
            #expect(pane.edge(for: "note") == nil)
        }

        /// VERIFY-6817 r3: the survivor goes off screen, a leaving copy comes
        /// and goes, and the survivor reappears with its own edge.
        @Test func each_page_off_screen_keeps_its_own_parked_edge() {
            let (root, popped) = (NotesPaneCover.Owner(), NotesPaneCover.Owner())
            let pane = NotesPaneCover()
            pane.place(188, header: 76, for: "note", owner: root)
            pane.lift(for: "note", owner: root)
            pane.place(198, header: 76, for: "note", owner: popped)
            pane.lift(for: "note", owner: popped)
            pane.restore(for: "note", owner: root)
            #expect(pane.edge(for: "note") == NotesPaneCover.Edge(bottom: 188, header: 76))
        }

        /// A page gone for good is not kept alive by the edge it parked.
        @Test func the_pane_does_not_keep_a_gone_page_alive() {
            let pane = NotesPaneCover()
            weak var gone: NotesPaneCover.Owner?
            do {
                let page = NotesPaneCover.Owner()
                gone = page
                pane.place(188, header: 76, for: "note", owner: page)
                pane.lift(for: "note", owner: page)
            }
            #expect(gone == nil)
            #expect(pane.edge(for: "note") == nil)
        }
    }
}

// MARK: - The hosted column

@MainActor
private final class AccentStage {
    static let wash = "wash:plum"
    private static let size = CGSize(width: 1376, height: 1032)

    let router: NotesSplitRouter
    /// Notes with a cover.
    let covered: String
    let other: String
    let pushed: String
    /// Notes without one.
    let plain: String
    let plainToo: String

    private let vault: TasksTestVault
    private let writer: CoreNoteMetadataWriter
    private let window: UIWindow
    private let scale: CGFloat

    init(dark: Bool) async throws {
        vault = try TasksTestVault()
        let notes = try vault.vault.notesWriter(store: TaskTestKeychain())
        writer = CoreNoteMetadataWriter(vault: vault.vault, store: TaskTestKeychain(), executor: .shared)
        covered = try notes.create(title: "Covered", folderPath: nil)
        other = try notes.create(title: "Beside", folderPath: nil)
        pushed = try notes.create(title: "Followed", folderPath: nil)
        plain = try notes.create(title: "Plain", folderPath: nil)
        plainToo = try notes.create(title: "Plain too", folderPath: nil)
        for id in [covered, other, pushed] {
            try await writer.setCover(id: id, url: Self.wash, offsetY: 0.5)
        }

        router = NotesSplitRouter()
        router.splitFits = true
        let browse = VaultBrowseViewModel(reader: CoreNotesReader(vault: vault.vault, executor: .shared))
        let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        window = UIWindow(windowScene: scene)
        window.frame = CGRect(origin: .zero, size: Self.size)
        window.overrideUserInterfaceStyle = dark ? .dark : .light
        let host = UIHostingController(rootView: NotesDetailColumn(model: browse, router: router))
        host.safeAreaRegions = []
        window.rootViewController = host
        window.makeKeyAndVisible()
        scale = window.traitCollection.displayScale
    }

    func close() { window.isHidden = true }

    func split(main: String, side: String, focus: NotesPaneSlot) async throws {
        router.select(NoteRoute(id: main))
        router.openToTheSide(NoteRoute(id: side))
        router.activate(focus)
        try await waitForPage(in: .main)
        try await waitForPage(in: .side)
    }

    /// Writes the note's cover as another pane would, and has the page read
    /// it again the way a second pane's save does.
    func setCover(of note: String, to ref: String?) async throws {
        try await writer.setCover(id: note, url: ref, offsetY: 0.5)
        NotificationCenter.default.post(name: NoteReadViewModel.titleSaved, object: note)
        try await settle()
    }

    func settle() async throws { try await Task.sleep(for: .milliseconds(400)) }

    func waitForPage(in slot: NotesPaneSlot) async throws {
        for _ in 0 ..< 100 {
            if anyPage(in: slot) != nil { break }
            try await Task.sleep(for: .milliseconds(50))
        }
        try await settle()
    }

    // MARK: geometry, from UIKit

    private func paneRange(_ slot: NotesPaneSlot) -> ClosedRange<CGFloat> {
        let half = window.bounds.width / 2
        return slot == .main ? 0 ... half : half ... window.bounds.width
    }

    private func views<T: UIView>(_: T.Type) -> [T] {
        func walk(_ view: UIView) -> [T] {
            ((view as? T).map { [$0] } ?? []) + view.subviews.flatMap(walk)
        }
        return walk(window)
    }

    private func inPane(_ view: UIView, _ slot: NotesPaneSlot) -> Bool {
        paneRange(slot).contains(view.convert(view.bounds, to: window).midX)
    }

    /// The note page's scroll view in the pane: the tallest content that is
    /// not a text view.
    private func anyPage(in slot: NotesPaneSlot) -> UIScrollView? {
        views(UIScrollView.self)
            .filter { !($0 is UITextView) && inPane($0, slot) && $0.bounds.width > 200 }
            .max { $0.contentSize.height < $1.contentSize.height }
    }

    private func page(in slot: NotesPaneSlot) throws -> UIScrollView {
        try #require(anyPage(in: slot), "no page in \(slot.rawValue)")
    }

    /// Where the page lays the band's bottom edge: its slot is half the cover
    /// token, under the page's top padding.
    func bandBottom(in slot: NotesPaneSlot) throws -> CGFloat {
        let edge = CGPoint(x: 0, y: Tokens.Space.screenBlock + Tokens.Size.coverHeight / 2)
        return try page(in: slot).convert(edge, to: window).y
    }

    /// The page's safe-area top: where the pane's header ends.
    func headerBottom(in slot: NotesPaneSlot) throws -> CGFloat {
        let scroll = try page(in: slot)
        return scroll.convert(scroll.bounds, to: window).minY + scroll.adjustedContentInset.top
    }

    /// The lowest edge of the header's buttons (the page menu; Back once a
    /// note is followed): iOS 26 floats them over the page with no bar.
    func headerButtonsBottom(in slot: NotesPaneSlot) throws -> CGFloat {
        let edges = views(UIButton.self)
            .filter { inPane($0, slot) && !$0.isHidden }
            .map { $0.convert($0.bounds, to: window) }
            .filter { $0.minY < 150 }
            .map(\.maxY)
        return try #require(edges.max(), "no header buttons in \(slot.rawValue)")
    }

    /// Scrolls the page to `offset` below its resting place.
    func scroll(_ slot: NotesPaneSlot, by offset: CGFloat) throws {
        let scroll = try page(in: slot)
        scroll.setContentOffset(CGPoint(x: 0, y: offset - scroll.adjustedContentInset.top), animated: false)
        scroll.layoutIfNeeded()
    }

    // MARK: pixels

    func screenshot() -> UIImage {
        UIGraphicsImageRenderer(bounds: window.bounds).image { _ in
            window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
        }
    }

    /// The pane's rows, in points, where the accent colour runs through the
    /// pane's middle column.
    func accentRows(in slot: NotesPaneSlot) throws -> [CGFloat] {
        let image = try #require(screenshot().cgImage)
        let width = image.width, height = image.height
        var pixels = [UInt8](repeating: 0, count: width * height * 4)
        let space = try #require(CGColorSpace(name: CGColorSpace.sRGB))
        let context = try #require(CGContext(
            data: &pixels, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
            space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ))
        context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))

        var red: CGFloat = 0, green: CGFloat = 0, blue: CGFloat = 0
        UIColor(Tokens.Tint.base.color).resolvedColor(with: window.traitCollection)
            .getRed(&red, green: &green, blue: &blue, alpha: nil)
        let want = [red, green, blue].map { Int(($0 * 255).rounded()) }
        let range = paneRange(slot)
        let column = Int((range.lowerBound + range.upperBound) / 2 * scale)
        return (0 ..< height).filter { row in
            let index = (row * width + column) * 4
            return (0 ..< 3).allSatisfy { abs(Int(pixels[index + $0]) - want[$0]) <= 2 }
        }.map { CGFloat($0) / scale }
    }

    /// The accent is `thickness` tall and its top is at `top`. Waits for the
    /// column to draw it there, then checks the last frame.
    func expectAccent(
        in slot: NotesPaneSlot, at top: CGFloat, sourceLocation: SourceLocation = #_sourceLocation
    ) async throws {
        var rows: [CGFloat] = []
        for _ in 0 ..< 30 {
            rows = try accentRows(in: slot)
            if let first = rows.first, abs(first - top) <= 1 / scale { break }
            try await Task.sleep(for: .milliseconds(100))
        }
        let first = try #require(rows.first, "no accent in the \(slot.rawValue) pane", sourceLocation: sourceLocation)
        #expect(abs(first - top) <= 1 / scale, "accent at \(first), wanted \(top)", sourceLocation: sourceLocation)
        #expect(
            abs(CGFloat(rows.count) / scale - NotesPaneFocusAccent.thickness) <= 1 / scale,
            "accent is \(CGFloat(rows.count) / scale)pt tall",
            sourceLocation: sourceLocation
        )
    }
}
