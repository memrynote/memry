import SwiftUI

// #6682. The focused pane's 2pt accent, which `NotesDetailColumn` draws along
// the top of a pane while both show. Over a cover it would cut across the
// photo, so a pane whose note has one draws it along the band's bottom edge
// instead, where the cover meets the page (`DESIGN.md` › Tablet).
//
// **Follows the band.** `NoteCoverSection` reports the band's bottom edge on
// screen through the pane's `NotesPaneCover` from its one measurement of the
// band, and reports it again as the page scrolls, so the
// accent rides the band's edge. It never rides up into the pane's header: once
// the band's edge passes under the header, the accent stays along the header's
// bottom, clear of Back and the page menu.
//
// **One edge per note.** A pane can hold more than one page at a time: a
// page pushed over the note, or the page a swap or a pop is taking away, which
// keeps reporting while it leaves. Each page reports under its note's id and
// the accent reads only the edge of the note the pane shows, so no order of
// appearing and disappearing moves it. A popped page's band stays where it
// was and reports nothing new, so the pane keeps a lifted edge and places it
// again as the page reappears.

/// What a pane's note page tells the pane about its cover.
@MainActor
@Observable
final class NotesPaneCover {
    struct Edge: Equatable {
        /// The cover band's bottom edge in window coordinates.
        let bottom: CGFloat
        /// The pane header's height, which the accent never rides above.
        let header: CGFloat
    }

    /// Each note page's band on screen, by note id; none for a note without
    /// a cover.
    private(set) var edges: [String: Edge] = [:]
    /// The edges of pages off screen, placed again when they reappear.
    @ObservationIgnored private var lifted: [String: Edge] = [:]

    func place(_ bottom: CGFloat, header: CGFloat, for note: String) {
        lifted[note] = nil
        edges[note] = Edge(bottom: bottom, header: header)
    }

    func lift(for note: String) {
        lifted[note] = edges.removeValue(forKey: note)
    }

    func restore(for note: String) {
        if let edge = lifted.removeValue(forKey: note) { edges[note] = edge }
    }
}

extension EnvironmentValues {
    /// The pane the page is drawn in; `nil` outside the Notes detail column.
    @Entry var notesPaneCover: NotesPaneCover?
}

enum NotesPaneFocusAccent {
    static let thickness: CGFloat = 2

    /// The accent's top, from the pane's top: the band's bottom edge, held at
    /// the header's bottom once the band has scrolled under it.
    static func offset(edge: NotesPaneCover.Edge?, paneTop: CGFloat) -> CGFloat {
        guard let edge else { return 0 }
        return max(edge.header, edge.bottom - paneTop)
    }
}

private struct NotesPaneFocusAccentLine: View {
    let cover: NotesPaneCover
    let note: String?

    var body: some View {
        GeometryReader { pane in
            Rectangle()
                .fill(Tokens.Tint.base.color)
                .frame(height: NotesPaneFocusAccent.thickness)
                .offset(y: NotesPaneFocusAccent.offset(
                    edge: note.flatMap { cover.edges[$0] }, paneTop: pane.frame(in: .global).minY
                ))
        }
        .accessibilityHidden(true)
    }
}

extension View {
    /// The focused pane's accent, drawn over the pane, which shows `note`.
    func notesPaneFocusAccent(_ focused: Bool, cover: NotesPaneCover, note: String?) -> some View {
        overlay(alignment: .top) {
            if focused { NotesPaneFocusAccentLine(cover: cover, note: note) }
        }
    }

    /// Lifts the band's edge from the pane the page is drawn in while the
    /// band is off screen, and places it again as the band reappears.
    func tracksPaneCover(noteId: String) -> some View {
        modifier(TracksPaneCover(noteId: noteId))
    }
}

private struct TracksPaneCover: ViewModifier {
    let noteId: String
    @Environment(\.notesPaneCover) private var pane

    func body(content: Content) -> some View {
        content
            .onAppear { pane?.restore(for: noteId) }
            .onDisappear { pane?.lift(for: noteId) }
    }
}
