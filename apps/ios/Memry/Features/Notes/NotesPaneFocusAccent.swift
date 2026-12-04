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
// **One entry per page.** Two pages can show the same note: opening the split
// over a followed note draws a new root page for it while the popped page for
// it is still leaving, and either may report last. Each page places under its
// own `owner` token; the note's edge is the newest entry of a page still on
// screen, so a leaving copy lifting its own entry falls back to the other's.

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

    /// A page's claim on its edges. The page holds it for as long as it
    /// lives; the pane holds it weakly, so a page gone for good drops out.
    final class Owner {}

    private struct Parked {
        weak var owner: Owner?
        let edge: Edge
    }

    /// Each note's pages on screen with a band, oldest placement first. A
    /// note leaves the map with its last page.
    private var pages: [String: [(owner: ObjectIdentifier, edge: Edge)]] = [:]
    /// Each note's pages off screen, by page, placed again when that page
    /// reappears. Pruned of pages that no longer exist on every lift.
    @ObservationIgnored private var lifted: [String: [Parked]] = [:]

    /// The note's edge: its most recently placed page's.
    func edge(for note: String) -> Edge? { pages[note]?.last?.edge }

    func place(_ bottom: CGFloat, header: CGFloat, for note: String, owner: Owner) {
        unpark(note, owner)
        let id = ObjectIdentifier(owner)
        let edge = Edge(bottom: bottom, header: header)
        var list = pages[note] ?? []
        // A scrolled point from the newest page keeps its place without a copy.
        if list.last?.owner == id {
            guard list[list.count - 1].edge != edge else { return }
            list[list.count - 1].edge = edge
        } else {
            list.removeAll { $0.owner == id }
            list.append((id, edge))
        }
        pages[note] = list
    }

    func lift(for note: String, owner: Owner) {
        let id = ObjectIdentifier(owner)
        guard var list = pages[note], let index = list.firstIndex(where: { $0.owner == id }) else { return }
        let edge = list.remove(at: index).edge
        pages[note] = list.isEmpty ? nil : list
        lifted = lifted.compactMapValues { parked in
            let live = parked.filter { $0.owner != nil }
            return live.isEmpty ? nil : live
        }
        lifted[note, default: []].append(Parked(owner: owner, edge: edge))
    }

    func restore(for note: String, owner: Owner) {
        guard let parked = lifted[note]?.first(where: { $0.owner === owner }) else { return }
        place(parked.edge.bottom, header: parked.edge.header, for: note, owner: owner)
    }

    private func unpark(_ note: String, _ owner: Owner) {
        guard var parked = lifted[note], parked.contains(where: { $0.owner === owner }) else { return }
        parked.removeAll { $0.owner === owner }
        lifted[note] = parked.isEmpty ? nil : parked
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
                    edge: note.flatMap { cover.edge(for: $0) }, paneTop: pane.frame(in: .global).minY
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
    func tracksPaneCover(noteId: String, owner: NotesPaneCover.Owner) -> some View {
        modifier(TracksPaneCover(noteId: noteId, owner: owner))
    }
}

private struct TracksPaneCover: ViewModifier {
    let noteId: String
    let owner: NotesPaneCover.Owner
    @Environment(\.notesPaneCover) private var pane

    func body(content: Content) -> some View {
        content
            .onAppear { pane?.restore(for: noteId, owner: owner) }
            .onDisappear { pane?.lift(for: noteId, owner: owner) }
    }
}
