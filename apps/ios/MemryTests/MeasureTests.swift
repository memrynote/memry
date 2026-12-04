import SwiftUI
import Testing
import UIKit

@testable import Memry

// #4340. A column on a wide window stops at its measure and sits centred; on a
// phone it keeps the whole width, so compact layouts do not move. The frames
// are read from a real hosted layout, not from the modifier's arguments.

extension KeyWindowSuites {
    @MainActor
    @Suite("Content measures")
    struct MeasureTests {
        @Test func a_form_on_a_wide_window_is_capped_and_centred() async throws {
            let frame = try await layout(width: 1200) { $0.measuredColumn(Tokens.Size.form) }
            #expect(frame.width == Tokens.Size.form)
            #expect(frame.midX == 600)
        }

        @Test func a_column_narrower_than_its_measure_keeps_the_whole_width() async throws {
            let frame = try await layout(width: 402) { $0.readingColumn() }
            #expect(frame.width == 402)
            #expect(frame.minX == 0)
        }

        @Test func a_reading_column_stops_at_the_reading_measure() async throws {
            let frame = try await layout(width: 1200) { $0.readingColumn() }
            #expect(frame.width == Tokens.Size.reading)
            #expect(frame.midX == 600)
        }

        /// The hook #4376 sets for a full-width note, journal, or device.
        @Test func a_full_width_surface_lifts_the_reading_measure() async throws {
            let frame = try await layout(width: 1200) {
                $0.readingColumn().environment(\.fullWidthReading, true)
            }
            #expect(frame.width == 1200)
        }

        /// A Settings list keeps its rows inside the reading measure, centred.
        @Test func a_list_on_a_wide_window_keeps_its_rows_in_the_measure() async throws {
            let frame = try await layout(width: 1200) { column in
                List { column }.measuredScrollContent(Tokens.Size.reading)
            }
            #expect(frame.width <= Tokens.Size.reading)
            #expect(frame.width > Tokens.Size.reading - 100)
            #expect(frame.midX == 600)
        }

        /// Q3: a table or whiteboard takes the pane, gutters kept, and the text
        /// around it stays at the reading measure.
        @Test func a_wide_block_breaks_out_to_the_pane() async throws {
            let (text, block, _) = try await page(width: 1200)
            #expect(text.width == Tokens.Size.reading)
            #expect(text.midX == 600)
            #expect(block.width == 1200 - 2 * Tokens.Space.screenInline)
            #expect(block.midX == 600)
        }

        /// A narrow table lines up with the text instead of the pane's edge.
        @Test func a_table_in_the_pane_starts_at_the_text() async throws {
            let (text, _, cell) = try await page(width: 1200)
            #expect(cell.minX == text.minX)
        }

        @Test func a_wide_block_on_a_phone_keeps_the_column() async throws {
            let (text, block, _) = try await page(width: 402)
            #expect(block.minX == text.minX)
            #expect(block.width == text.width)
        }

        /// #6664: beside the iPad note list the page's scroll view runs under
        /// the list, its content inset past it. The block keeps to the page.
        @Test func a_wide_block_under_a_leading_inset_stays_in_the_page() async throws {
            let (text, block, _) = try await page(width: 1376, leadingInset: 610)
            #expect(block.minX == 610 + Tokens.Space.screenInline)
            #expect(block.maxX == 1376 - Tokens.Space.screenInline)
            #expect(text.midX == block.midX)
        }

        /// Inside a column or an embedded note the block keeps its box.
        @Test func a_block_in_its_own_box_does_not_break_out() async throws {
            let (text, block, _) = try await page(width: 1200, breakout: false)
            #expect(block.minX == text.minX)
            #expect(block.width == text.width)
        }

        /// #6674: a note's body is a lazy stack, which can lay out taller
        /// than it measured while its rows are built and grow. The column
        /// keeps its first row, the title under a cover, at its top instead
        /// of centring the difference above it.
        ///
        /// This host has not reproduced the mismatch, so the test passes on
        /// the old centred frames too. It records every offset the title
        /// takes, with the real lazy stack restored mid-page, and fails if
        /// SwiftUI ever lets it move.
        @Test func a_column_whose_content_changes_height_keeps_its_top() async throws {
            let offsets = OffsetLog()
            let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
            let window = UIWindow(windowScene: scene)
            window.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
            let page = ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    Color.clear.frame(height: 40)
                        .onGeometryChange(for: CGFloat.self) { $0.frame(in: .named("column")).minY } action: {
                            offsets.values.append($0)
                        }
                    LazyVStack(alignment: .leading, spacing: 12) {
                        ForEach(0 ..< 80, id: \.self) { GrowingRow(row: $0) }
                    }
                }
                .readingColumn()
                .coordinateSpace(.named("column"))
            }
            .defaultScrollAnchor(.center)
            let host = UIHostingController(rootView: page.ignoresSafeArea())
            host.safeAreaRegions = []
            window.rootViewController = host
            window.makeKeyAndVisible()
            defer { window.isHidden = true }
            try await Task.sleep(for: .milliseconds(1_500))
            #expect(!offsets.values.isEmpty)
            #expect(offsets.values.allSatisfy { $0 == 0 }, "the title moved: \(offsets.values)")
        }

        /// #6664: beside the note list, a wide block stays inside the note's
        /// column instead of running under the list and off the screen.
        @Test(arguments: [NavigationSplitViewVisibility.all, .detailOnly])
        func a_wide_block_in_a_split_view_stays_in_the_detail_column(
            _ visibility: NavigationSplitViewVisibility
        ) async throws {
            let detail = FrameBox()
            let block = FrameBox()
            let text = try await layout(width: 1376, regular: true) { textRow in
                TabView {
                    Tab("Notes", systemImage: "doc") {
                        NavigationSplitView(columnVisibility: .constant(visibility)) {
                            Color.clear
                        } detail: {
                            // A second pane beside the page, as `NotesDetailColumn`
                            // holds one, so the page is narrower than the column.
                            HStack(spacing: 0) {
                                NavigationStack {
                                    ScrollView {
                                        VStack(alignment: .leading) {
                                            textRow
                                            LazyVStack(alignment: .leading) {
                                                Color.clear
                                                    .frame(maxWidth: .infinity, minHeight: 10, maxHeight: 10)
                                                    .onGeometryChange(for: CGRect.self) {
                                                        $0.frame(in: .global)
                                                    } action: { block.frame = $0 }
                                                    .paneBreakout()
                                            }
                                        }
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                        .readingColumn()
                                        .padding(.horizontal, Tokens.Space.screenInline)
                                    }
                                    .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: {
                                        detail.frame = $0
                                    }
                                }
                                Color.clear.frame(width: 290)
                            }
                        }
                        .navigationSplitViewStyle(.balanced)
                    }
                }
                .tabViewStyle(.sidebarAdaptable)
            }
            let column = try #require(detail.frame)
            let wide = try #require(block.frame)
            #expect(wide.width == column.width - 2 * Tokens.Space.screenInline)
            #expect(wide.minX == column.minX + Tokens.Space.screenInline)
            #expect(wide.maxX == column.maxX - Tokens.Space.screenInline)
            #expect(text.midX == column.midX)
        }

        /// Hosts a note-like page, a text row and a breakout block in a reading
        /// column inside the screen gutter, and returns where both landed.
        private func page(
            width: CGFloat, breakout: Bool = true, leadingInset: CGFloat = 0
        ) async throws -> (CGRect, CGRect, CGRect) {
            let block = FrameBox()
            let cell = FrameBox()
            let text = try await layout(width: width) { textRow in
                ScrollView {
                    VStack(alignment: .leading) {
                        textRow
                        Color.clear
                            .frame(maxWidth: .infinity, minHeight: 10, maxHeight: 10)
                            .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { block.frame = $0 }
                            .paneBreakout()
                        ScrollView(.horizontal) {
                            Color.clear
                                .frame(width: 100, height: 10)
                                .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { cell.frame = $0 }
                        }
                        .paneBreakout()
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .readingColumn()
                    .padding(.horizontal, Tokens.Space.screenInline)
                }
                .safeAreaPadding(.leading, leadingInset)
                .environment(\.paneBreakout, breakout)
            }
            return try (text, #require(block.frame), #require(cell.frame))
        }

        /// Hosts a column filling the width it is given under `measure`, and
        /// returns where the column landed.
        private func layout(
            width: CGFloat,
            regular: Bool = false,
            measure: @escaping (AnyView) -> some View
        ) async throws -> CGRect {
            let box = FrameBox()
            let column = Color.clear
                .frame(maxWidth: .infinity, maxHeight: 10)
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { box.frame = $0 }
            let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
            let window = UIWindow(windowScene: scene)
            window.frame = CGRect(x: 0, y: 0, width: width, height: regular ? 1024 : 200)
            let host: UIViewController
            if regular {
                // A split view, with the safe areas its columns give each
                // other, side by side as at regular width.
                host = UIHostingController(rootView: measure(AnyView(column)))
                host.traitOverrides.horizontalSizeClass = .regular
            } else {
                let plain = UIHostingController(rootView: measure(AnyView(column)).ignoresSafeArea())
                plain.safeAreaRegions = []
                host = plain
            }
            window.rootViewController = host
            window.makeKeyAndVisible()
            defer { window.isHidden = true }
            for _ in 0 ..< 40 where box.frame == nil {
                try await Task.sleep(for: .milliseconds(25))
            }
            // A list measures its width first and pads on the next pass.
            try await Task.sleep(for: .milliseconds(200))
            return try #require(box.frame)
        }
    }
}

@MainActor
private final class FrameBox {
    var frame: CGRect?
}

@MainActor
private final class OffsetLog {
    var values: [CGFloat] = []
}

/// A row as a note's image or PDF card is: short until it loads, then
/// taller, at different times down the page.
private struct GrowingRow: View {
    let row: Int
    @State private var loaded = false

    var body: some View {
        Color.clear
            .frame(height: loaded ? CGFloat(200 + row % 7 * 90) : CGFloat(16 + row % 3 * 8))
            .task {
                try? await Task.sleep(for: .milliseconds(50 + row % 5 * 40))
                loaded = row.isMultiple(of: 2)
            }
    }
}
