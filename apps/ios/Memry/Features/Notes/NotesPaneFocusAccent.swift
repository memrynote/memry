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
//
// **One owner per edge.** Two pages can show the same note: opening the split
// over a followed note draws a new root page for it while the popped page for
// it is still leaving. Each page places under its own `owner` token and lifts
// only an edge it still owns, so the leaving copy never lifts the new one's.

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
    /// The page that placed each edge.
    @ObservationIgnored private var owners: [String: UUID] = [:]
    /// The edges of pages off screen, with their owner, placed again when
    /// that page reappears.
    @ObservationIgnored private var lifted: [String: (edge: Edge, owner: UUID)] = [:]

    func place(_ bottom: CGFloat, header: CGFloat, for note: String, owner: UUID) {
        lifted[note] = nil
        owners[note] = owner
        edges[note] = Edge(bottom: bottom, header: header)
    }

    func lift(for note: String, owner: UUID) {
        guard owners[note] == owner, let edge = edges.removeValue(forKey: note) else { return }
        owners[note] = nil
        lifted[note] = (edge, owner)
    }

    func restore(for note: String, owner: UUID) {
        guard let parked = lifted[note], parked.owner == owner else { return }
        lifted[note] = nil
        place(parked.edge.bottom, header: parked.edge.header, for: note, owner: owner)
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
    /// `owner` is the page's token, which its `place` calls carry too.
    func tracksPaneCover(noteId: String, owner: UUID) -> some View {
        modifier(TracksPaneCover(noteId: noteId, owner: owner))
    }
}

private struct TracksPaneCover: ViewModifier {
    let noteId: String
    let owner: UUID
    @Environment(\.notesPaneCover) private var pane

    func body(content: Content) -> some View {
        content
            .onAppear { pane?.restore(for: noteId, owner: owner) }
            .onDisappear { pane?.lift(for: noteId, owner: owner) }
    }
}
