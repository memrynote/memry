import MemryCore
import SwiftUI
import Testing
import UIKit

@testable import Memry

// #6682. In the iPad split view the focused pane's 2pt accent runs along the
// bottom edge of its cover band instead of across the photo, and stays along
// the pane's top for a note with no cover. The panes are the production band
// (`NoteCoverBand`) and the production accent (`notesPaneFocusAccent`) in two
// hosted scroll views at an iPad Pro 13" window; the accent's place is read
// from the rendered pixels, not from the offset it was given.

extension KeyWindowSuites {
    @MainActor
    @Suite("Split focus accent over a cover")
    struct NotesPaneFocusAccentTests {
        private static let window = CGSize(width: 1376, height: 1032)
        private static let paneWidth = window.width / 2
        private static let navigationBar: CGFloat = 70
        private static let accent = Tokens.Tint.base.color

        nonisolated private static let placements = NotesPaneSlot.allCases.flatMap { slot in
            AccentCoverKind.allCases.flatMap { kind in
                [false, true].map { Placement(slot: slot, kind: kind, dark: $0) }
            }
        }

        // MARK: placement

        struct Placement: Sendable {
            let slot: NotesPaneSlot
            let kind: AccentCoverKind
            let dark: Bool
        }

        @Test(.timeLimit(.minutes(2)), arguments: placements)
        func the_accent_runs_along_the_bands_bottom_edge(_ placement: Placement) async throws {
            let (slot, kind, dark) = (placement.slot, placement.kind, placement.dark)
            let stage = try await Stage(covers: [.main: kind, .side: kind], focus: slot, dark: dark)
            defer { stage.close() }
            let name = "\(slot.rawValue)-\(kind.rawValue)-\(dark ? "dark" : "light")"
            Attachment.record(try #require(stage.screenshot().pngData()), named: "focus-accent-\(name).png")

            let bottom = try #require(stage.bands[slot]).bottom
            try stage.expectAccent(in: slot, startsAt: bottom)
            #expect(bottom > Self.navigationBar, "the band does not reach under the navigation bar")
            let other: NotesPaneSlot = slot == .main ? .side : .main
            #expect(try stage.accentRows(in: other).isEmpty, "the unfocused pane drew an accent")
        }

        @Test(.timeLimit(.minutes(1)), arguments: NotesPaneSlot.allCases, [false, true])
        func a_pane_without_a_cover_keeps_the_accent_at_its_top(slot: NotesPaneSlot, dark: Bool) async throws {
            let stage = try await Stage(covers: [.main: nil, .side: nil], focus: slot, dark: dark)
            defer { stage.close() }
            Attachment.record(
                try #require(stage.screenshot().pngData()),
                named: "focus-accent-none-\(slot.rawValue)-\(dark ? "dark" : "light").png"
            )
            try stage.expectAccent(in: slot, startsAt: 0)
        }

        @Test(.timeLimit(.minutes(1)))
        func a_focused_pane_beside_a_pane_with_a_cover_follows_only_its_own_note() async throws {
            let stage = try await Stage(covers: [.main: nil, .side: .wash], focus: .main, dark: false)
            defer { stage.close() }
            try stage.expectAccent(in: .main, startsAt: 0)
            #expect(try stage.accentRows(in: .side).isEmpty)
        }

        // MARK: scrolling

        @Test(.timeLimit(.minutes(1)), arguments: NotesPaneSlot.allCases)
        func the_accent_rides_the_band_while_it_scrolls_and_stays_at_the_top_after(slot: NotesPaneSlot) async throws {
            let stage = try await Stage(covers: [.main: .wash, .side: .wash], focus: slot, dark: false)
            defer { stage.close() }
            let rest = try #require(stage.bands[slot]).bottom

            await stage.scroll(slot, to: 40)
            let partway = try #require(stage.bands[slot]).bottom
            #expect(abs(partway - (rest - 40)) <= 1, "the band did not scroll")
            try stage.expectAccent(in: slot, startsAt: partway)

            await stage.scroll(slot, to: 600)
            #expect(try #require(stage.bands[slot]).bottom < 0)
            try stage.expectAccent(in: slot, startsAt: 0)

            await stage.scroll(slot, to: 0)
            try stage.expectAccent(in: slot, startsAt: rest)
        }

        // MARK: the pure placement

        @Test func the_offset_is_the_bands_bottom_held_inside_the_pane() {
            #expect(NotesPaneFocusAccent.offset(bandBottom: nil, paneTop: 20) == 0)
            #expect(NotesPaneFocusAccent.offset(bandBottom: 220, paneTop: 20) == 200)
            #expect(NotesPaneFocusAccent.offset(bandBottom: 10, paneTop: 20) == 0)
        }

        @Test func a_leaving_note_does_not_clear_the_edge_of_the_note_arriving() {
            let pane = NotesPaneCover()
            pane.place(120, for: "a")
            pane.place(150, for: "b")
            pane.lift(for: "a")
            #expect(pane.bottom == 150)
            pane.lift(for: "b")
            #expect(pane.bottom == nil)
        }
    }
}

// MARK: - The hosted split

enum AccentCoverKind: String, CaseIterable, Sendable { case image, wash }

@MainActor
@Observable
private final class Scroll {
    var offsets: [NotesPaneSlot: CGFloat] = [:]
}

@MainActor
private final class BandBox {
    var bottom: CGFloat = 0
}

private struct PaneStand: View {
    let slot: NotesPaneSlot
    let kind: AccentCoverKind?
    let focused: Bool
    let pane: NotesPaneCover
    let band: BandBox
    let scroll: Scroll
    @State private var position = ScrollPosition()

    private static let topBleed = Tokens.Space.screenBlock + 70

    var body: some View {
        let noteId = "note-\(slot.rawValue)"
        let json = kind == .wash ? #"{"ref":"wash:plum"}"# : #"{"ref":"attachments/\#(noteId)/cover.png"}"#
        let picture = cached(id: "att-\(noteId)", localPath: "owner-6682-cover.png")
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                if let kind {
                    NoteCoverBand(
                        cover: NoteCoverValue.of(json)!,
                        noteId: noteId,
                        reader: ScriptedAttachments(blocks: [], bindings: ["cover.png": .bound(attachment: picture)]),
                        filler: nil,
                        reachability: nil,
                        topBleed: Self.topBleed
                    )
                    .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).maxY } action: { band.bottom = $0 }
                    .reportsPaneCoverBottom(noteId: noteId)
                    .padding(.horizontal, -Tokens.Space.screenInline)
                    .padding(.top, -Self.topBleed)
                    .padding(.bottom, Tokens.Space.section)
                }
                Text("A note's title").font(.largeTitle)
                Color.clear.frame(height: 2000)
            }
            .padding(.horizontal, Tokens.Space.screenInline)
            .padding(.top, Tokens.Space.screenBlock)
        }
        .scrollPosition($position)
        .onChange(of: scroll.offsets[slot]) { _, offset in
            if let offset { position.scrollTo(y: offset) }
        }
        .background(Tokens.Canvas.background.color)
        .environment(\.notesPaneCover, pane)
        .notesPaneFocusAccent(focused, cover: pane)
    }
}

@MainActor
private final class Stage {
    let window: UIWindow
    let scroll: Scroll
    let bands: [NotesPaneSlot: BandBox]
    private let scale: CGFloat

    init(covers: [NotesPaneSlot: AccentCoverKind?], focus: NotesPaneSlot, dark: Bool) async throws {
        let size = CGSize(width: 1376, height: 1032)
        // The image cover's picture, on disk where the band reads attachments.
        let file = AttachmentPaths.url(for: "owner-6682-cover.png")
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Self.picture().write(to: file)

        var panes: [NotesPaneSlot: NotesPaneCover] = [:]
        var boxes: [NotesPaneSlot: BandBox] = [:]
        for slot in NotesPaneSlot.allCases {
            panes[slot] = NotesPaneCover()
            boxes[slot] = BandBox()
        }
        bands = boxes
        let scroll = Scroll()
        self.scroll = scroll
        let split = HStack(spacing: 0) {
            ForEach(NotesPaneSlot.allCases, id: \.self) { slot in
                PaneStand(
                    slot: slot, kind: covers[slot].flatMap { $0 }, focused: slot == focus,
                    pane: panes[slot]!, band: boxes[slot]!, scroll: scroll
                )
                .frame(width: size.width / 2)
            }
        }
        let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        window = UIWindow(windowScene: scene)
        window.frame = CGRect(origin: .zero, size: size)
        window.overrideUserInterfaceStyle = dark ? .dark : .light
        let host = UIHostingController(rootView: split)
        host.safeAreaRegions = []
        window.rootViewController = host
        window.makeKeyAndVisible()
        scale = window.traitCollection.displayScale

        for _ in 0 ..< 100 {
            let ready = NotesPaneSlot.allCases.allSatisfy { slot in
                covers[slot].flatMap { $0 } == nil || panes[slot]?.bottom != nil
            }
            if ready { break }
            try await Task.sleep(for: .milliseconds(50))
        }
        // The picture loads in a task after the band appears.
        try await Task.sleep(for: .milliseconds(600))
    }

    func close() { window.isHidden = true }

    func scroll(_ slot: NotesPaneSlot, to offset: CGFloat) async {
        scroll.offsets[slot] = offset
        try? await Task.sleep(for: .milliseconds(500))
    }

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
        let context = try #require(CGContext(
            data: &pixels, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
            space: CGColorSpace(name: CGColorSpace.sRGB)!,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ))
        context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))

        var red: CGFloat = 0, green: CGFloat = 0, blue: CGFloat = 0
        UIColor(Tokens.Tint.base.color).resolvedColor(with: window.traitCollection)
            .getRed(&red, green: &green, blue: &blue, alpha: nil)
        let want = [red, green, blue].map { Int(($0 * 255).rounded()) }
        let paneMiddle = slot == .main ? window.bounds.width / 4 : window.bounds.width * 3 / 4
        let column = Int(paneMiddle * scale)
        return (0 ..< height).filter { row in
            let index = (row * width + column) * 4
            return (0 ..< 3).allSatisfy { abs(Int(pixels[index + $0]) - want[$0]) <= 2 }
        }.map { CGFloat($0) / scale }
    }

    /// The accent is `thickness` tall and its top is at `top`, or at the
    /// pane's top where the band is not on screen.
    func expectAccent(
        in slot: NotesPaneSlot, startsAt top: CGFloat, sourceLocation: SourceLocation = #_sourceLocation
    ) throws {
        let rows = try accentRows(in: slot)
        let first = try #require(rows.first, "no accent in the \(slot.rawValue) pane", sourceLocation: sourceLocation)
        #expect(
            abs(first - max(top, 0)) <= 1 / scale,
            "accent at \(first), wanted \(max(top, 0))",
            sourceLocation: sourceLocation
        )
        #expect(
            abs(CGFloat(rows.count) / scale - NotesPaneFocusAccent.thickness) <= 1 / scale,
            "accent is \(CGFloat(rows.count) / scale)pt tall",
            sourceLocation: sourceLocation
        )
    }

    /// A grey photograph with no hue near the accent.
    private static func picture() throws -> Data {
        let image = UIGraphicsImageRenderer(size: CGSize(width: 1200, height: 800)).image { context in
            let colors = [UIColor.darkGray.cgColor, UIColor.lightGray.cgColor]
            let gradient = CGGradient(colorsSpace: nil, colors: colors as CFArray, locations: nil)!
            context.cgContext.drawLinearGradient(
                gradient, start: .zero, end: CGPoint(x: 1200, y: 800), options: []
            )
        }
        return try #require(image.pngData())
    }
}
