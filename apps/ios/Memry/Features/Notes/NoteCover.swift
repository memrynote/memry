import MemryCore
import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

// A note's cover band (N703), ported from desktop's `note-cover.tsx`,
// `cover-picker-dialog.tsx` and `packages/shared/src/cover-image.ts`.
//
// **Stored where desktop stores it.** The core reads and writes the payload's
// `cover` field (chapter 13 §13.7.1.1), which desktop writes to the note's
// frontmatter keys `cover`, `coverFocus`, `coverCredit` and `coverCreditUrl`.
// `NoteMetadata.coverJson` carries it here as `{ref, focus?, credit?,
// creditUrl?}`.
//
// **A picture is a note attachment.** It goes up through the same upload as
// a picture block, which lists it in the note's `attachmentReferences`, and
// the ref is `attachments/<noteId>/<file>`: the path desktop materialises an
// attachment at and resolves as root-relative for the owning note.

// MARK: - The band

/// The cover above a note's title, and the affordance to add one.
///
/// Shown as desktop shows it: an image cropped to the band at its stored
/// focus, a wash as its gradient, and a picture that is missing or still
/// downloading as the wash keyed off the note id, never a broken frame.
struct NoteCoverSection: View {
    let noteId: String
    let coverJson: String?
    let reader: any NotesReading
    let filler: (any VaultFilling)?
    let reachability: (any Reachability)?
    let metadataModel: NoteMetadataViewModel
    let composer: NoteAttachmentComposer
    /// Re-reads the note after a write.
    let reload: () async -> Void
    /// The host's inline padding, which the band reaches past so it spans the
    /// screen as desktop's spans the window.
    var bleed: CGFloat = 0
    /// How far the band reaches above its slot: the host's top padding plus
    /// the navigation bar, so the cover runs under the back and menu buttons.
    var topBleed: CGFloat = 0
    /// The pane header's height over the page: its safe-area top, which a
    /// split pane's focus accent stays below (#6682).
    var header: CGFloat = 0
    /// The picker, raised from the page menu's "Change cover".
    @Binding var picking: Bool
    /// The reposition sheet, raised from the page menu.
    @Binding var repositioning: Bool

    @Environment(\.colorScheme) private var colorScheme
    /// The band's tone and size, which the status bar over it follows (#6676).
    @State private var tone: NoteCoverToneSample?
    @State private var bandSize: CGSize = .zero
    /// `nil` until a window answers, which none may at cold launch or restore.
    @State private var statusBarHeight: CGFloat?
    @State private var underStatusBar = true
    @State private var scrolled: CGFloat = 0
    @Environment(\.notesPaneCover) private var paneCover
    /// This page's claim on its edge in the pane (#6682).
    @State private var paneOwner = NotesPaneCover.Owner()

    private var cover: NoteCoverValue? { NoteCoverValue.of(coverJson) }

    var body: some View {
        if let cover {
            NoteCoverBand(
                cover: cover,
                noteId: noteId,
                reader: reader,
                filler: filler,
                reachability: reachability,
                topBleed: topBleed,
                toneBand: bandSize,
                reportTone: { tone = $0 }
            )
            // The band's one geometry reader: everything that follows the
            // band reads its frame through `follow(_:)`.
            .onGeometryChange(for: NoteCoverBandFrame.self) { proxy in
                NoteCoverBandFrame(frame: proxy.frame(in: .global), statusBarHeight: statusBarHeight ?? 0,
                                   tracksBottom: paneCover != nil)
            } action: { follow($0) }
            .toolbarColorScheme(statusBarScheme, for: .navigationBar)
            .tracksPaneCover(noteId: noteId, owner: paneOwner)
            .overlay(alignment: .bottomLeading) { credit(for: cover) }
            .padding(.horizontal, -bleed)
            .padding(.top, -topBleed)
            .padding(.bottom, Tokens.Space.section)
            .sheet(isPresented: $picking) { picker(current: cover) }
            .sheet(isPresented: $repositioning) {
                NoteCoverRepositionSheet(
                    cover: cover,
                    noteId: noteId,
                    reader: reader,
                    filler: filler,
                    reachability: reachability,
                    save: { focus in
                        repositioning = false
                        // Only a changed focus writes: a write dirties the
                        // note, and a dirty note syncs.
                        guard focus != cover.focus else { return }
                        write(ref: cover.ref, focus: focus)
                    },
                    cancel: { repositioning = false }
                )
            }
        } else if metadataModel.canEdit {
            // No inline affordance: a note without a cover adds one from the
            // page menu, which raises this sheet.
            Color.clear
                .frame(height: 0)
                .sheet(isPresented: $picking) { picker(current: nil) }
        }
    }

    /// Takes the band's measured frame. State changes only when the band
    /// resizes, crosses the bar or scrolls a row, not on every scrolled
    /// point; the split pane's focus accent rides every point of the bottom
    /// edge (#6682).
    private func follow(_ band: NoteCoverBandFrame) {
        if let bottom = band.bottom { paneCover?.place(bottom, header: header, for: noteId, owner: paneOwner) }
        if band.size != bandSize || statusBarHeight == nil {
            bandSize = band.size
            // Read once per size, since a rotation is what moves the bar, and
            // until a window answers. The app has one scene.
            statusBarHeight = PresentingWindow.resolve()?.safeAreaInsets.top
        }
        if band.underStatusBar != underStatusBar { underStatusBar = band.underStatusBar }
        if band.scrolled != scrolled { scrolled = band.scrolled }
    }

    /// The status bar that reads over the strip of the band under it.
    private var statusBarScheme: ColorScheme? {
        guard bandSize != .zero else { return nil }
        let luminance = tone.map {
            $0.tone.luminance(strip: statusBarHeight ?? 0, scrolled: scrolled, band: bandSize, focus: $0.focus)
        }
        return NoteCoverTone.statusBar(luminance: luminance, underStatusBar: underStatusBar, scheme: colorScheme)
    }

    @ViewBuilder
    private func credit(for cover: NoteCoverValue) -> some View {
        if let line = cover.creditLine(), let url = cover.creditUrl {
            Link(destination: url) {
                Text(line)
                    .font(Tokens.Typography.caption.font)
                    .foregroundStyle(Tokens.Text.secondary.color)
                    .padding(.horizontal, Tokens.Space.small)
                    .padding(.vertical, Tokens.Space.tight)
                    .background(.regularMaterial, in: .rect(cornerRadius: Tokens.Radius.small))
            }
            .padding(Tokens.Space.small)
        }
    }

    private func picker(current: NoteCoverValue?) -> some View {
        let remove: (() -> Void)? = current == nil ? nil : {
            picking = false
            write(ref: nil, focus: NoteCoverValue.defaultFocus)
        }
        return NoteCoverPickerSheet(
            noteId: noteId,
            current: current,
            composer: composer,
            apply: { ref in
                picking = false
                write(ref: ref, focus: NoteCoverValue.defaultFocus)
            },
            remove: remove,
            cancel: { picking = false }
        )
    }

    private func write(ref: String?, focus: Int) {
        Task {
            await metadataModel.setCover(url: ref, offsetY: Double(focus) / 100)
            await reload()
        }
    }
}

/// The band itself: a fixed-height strip, full width.
struct NoteCoverBand: View {
    let cover: NoteCoverValue
    let noteId: String
    let reader: any NotesReading
    let filler: (any VaultFilling)?
    let reachability: (any Reachability)?
    /// Overrides the stored focus while repositioning.
    var focus: Int?
    /// Extra height above the band's own, drawn under the navigation bar.
    var topBleed: CGFloat = 0
    /// Replaces the band's height: a link card's thumbnail.
    var height: CGFloat?
    /// The band's size as the page measures it, which crops a remote
    /// picture's tone; `.zero` until measured.
    var toneBand: CGSize = .zero
    /// Receives the tone under the band's top. Only the page passes it, so
    /// link cards and the reposition sheet never read their pictures (#6676).
    var reportTone: ((NoteCoverToneSample?) -> Void)?

    @State private var picture: NoteCoverPicture = .pending
    /// The picture's binding while a pass may change it (#6703).
    @State private var provisional: NoteCoverBinding?
    /// Bumped per ref, so a read for an older ref never writes (#6703).
    @State private var generation = 0
    @Environment(\.vaultSyncPasses) private var syncPasses
    @Environment(\.displayScale) private var displayScale
    /// The shown picture's tone, read once per picture.
    @State private var pictureTone: NoteCoverTone?

    /// On the page the band already reaches under the navigation bar, so its
    /// own slot is half the token; the reposition sheet keeps the full band.
    private var ownHeight: CGFloat {
        topBleed > 0 ? Tokens.Size.coverHeight / 2 : Tokens.Size.coverHeight
    }

    var body: some View {
        ZStack {
            switch (cover.kind, picture) {
            case (.image, .image(let image)):
                NoteCoverImage(image: image, focus: focus ?? cover.focus)
                    .task(id: image) { await sampleTone(size: image.size) { image } }
            case (.image, .remote(let url)):
                // The fill image proposes its own fill width, which `.clipped()`
                // crops but does not unwiden: it lives in an overlay of a
                // clear rectangle, which takes the band's frame (#6758).
                Color.clear.overlay {
                    AsyncImage(url: url) { phase in
                        if let image = phase.image {
                            image.resizable().scaledToFill()
                                // Only the crop the band shows, drawn small.
                                .task(id: RemoteCrop(url: url, aspect: NoteCoverTone.cropAspect(of: toneBand))) {
                                    await sampleTone(size: nil) {
                                        NoteCoverTone.cropAspect(of: toneBand)
                                            .flatMap { NoteCoverTone.visibleCrop(of: image, aspect: $0) }
                                    }
                                }
                        } else {
                            seedWash
                        }
                    }
                }
            case (.wash(let wash), _):
                Rectangle().fill(wash.gradient)
            default:
                seedWash
            }
        }
        .frame(maxWidth: .infinity)
        .frame(height: height ?? (ownHeight + topBleed))
        .clipped()
        .accessibilityElement()
        .accessibilityLabel(accessibilityLabel)
        .task(id: cover.ref) {
            // The last picture's tone does not outlive its ref.
            pictureTone = nil
            provisional = nil
            generation += 1
            await load()
        }
        .onChange(of: toneSample, initial: true) { _, sample in reportTone?(sample) }
        // Opened offline, a waiting cover downloads once a pass runs (#5644),
        // and an unbound one binds once its attachment arrives (#6679).
        // `.pending` while it does, so the next pass does not ask twice. A
        // provisional one re-binds once its owner note arrives (#6703).
        .onChange(of: syncPasses) {
            let shown = picture, held = provisional, mine = generation
            if shown == .waiting || shown == .unbound { picture = .pending }
            Task {
                guard await NoteCoverSource.reloadsAfterPass(
                    shown, provisional: held, ref: cover.ref, noteId: noteId, reader: reader
                ), mine == generation else { return }
                await load(keeping: shown)
            }
        }
    }

    private var toneSample: NoteCoverToneSample? {
        guard reportTone != nil else { return nil }
        return NoteCoverToneSample.of(
            kind: cover.kind, picture: picture, pictureTone: pictureTone, focus: focus ?? cover.focus, noteId: noteId
        )
    }

    /// Nothing is drawn for a band that reports no tone.
    private func sampleTone(size: CGSize?, of draw: () -> UIImage?) async {
        guard reportTone != nil, let image = draw() else { return }
        do {
            let tone = try await NoteCoverTone.read(image, size: size)
            // Checked again here, on the main actor after the hop back.
            if !Task.isCancelled { pictureTone = tone }
        } catch {
            // Cancelled: the band shows another picture, whose tone stands.
        }
    }

    private struct RemoteCrop: Equatable {
        let url: URL
        let aspect: CGFloat?
    }

    private var seedWash: some View {
        Rectangle().fill(NoteCoverWash.forSeed(noteId).gradient)
    }

    private var accessibilityLabel: String {
        switch (cover.kind, picture) {
        case let (.wash(wash), _): String(localized: "Cover, \(wash.name) wash")
        case (.image, .waiting): String(localized: "Cover image, still downloading")
        case (.image, .missing), (.image, .unbound): String(localized: "Cover image, not on this device")
        default: String(localized: "Cover image")
        }
    }

    /// Resolves the picture, fetching its bytes once when they have not
    /// arrived, then re-resolving so it appears in place (FR-045). A pass's
    /// reload passes the picture it found as `shown`.
    private func load(keeping shown: NoteCoverPicture? = nil) async {
        guard case let .image(ref) = cover.kind,
              let source = NoteCoverSource.of(ref, noteId: noteId)
        else { return }
        switch source {
        case let .remote(url):
            picture = .remote(url)
        case let .attachment(owners, url):
            let mine = generation, read = await resolve(owners: owners, url: url, fetching: true)
            guard !Task.isCancelled, mine == generation else { return }
            (picture, provisional) = NoteCoverRead.settle(read, shown: shown, held: provisional)
        }
    }

    /// `nil` when the binding could not be read.
    private func resolve(
        owners: [String], url: String, fetching: Bool, naming: Bool = true
    ) async -> NoteCoverRead? {
        let bound: NoteCoverBinding
        do {
            bound = try await NoteCoverSource.binding(owners: owners, url: url, reader: reader)
        } catch {
            Log.storage.error("a cover could not be resolved", .code(ErrorMapping.userFacing(error).code))
            return nil
        }
        guard case let .bound(attachment) = bound.attachment else {
            guard case .unknown = bound.attachment else { return NoteCoverRead(picture: .missing, binding: bound) }
            // A peer's cover binds only once its manifest names it, as a
            // block's does (#5675, #6679).
            guard fetching, naming, let filler, await name(owners, with: filler)
            else { return NoteCoverRead(picture: .unbound, binding: bound) }
            return await resolve(owners: owners, url: url, fetching: true, naming: false)
        }
        if let path = attachment.intactPath {
            let points = height.map { max($0 * 1.5, Tokens.Size.minimumHitArea) } ?? Tokens.Size.reading
            let maxPixels = ImageDownsampler.pixelSize(points: points, scale: displayScale)
            let image = await ImageThumbnailCache.shared.load(url: AttachmentPaths.url(for: path), maxPixelSize: maxPixels)
            guard !Task.isCancelled else { return nil }
            return NoteCoverRead(picture: image.map(NoteCoverPicture.image) ?? .missing, binding: bound)
        }
        guard fetching, let filler else { return NoteCoverRead(picture: .waiting, binding: bound) }
        do {
            let summary = try await filler.fetchAttachment(
                attachmentId: attachment.attachmentId,
                // The note is open, so its cover downloads on any usable path (#5644).
                reachable: AttachmentDownload.openedPath(
                    on: reachability?.current() ?? PathReachability.unknownPath
                )
            )
            // Deferred offline: the wash stays.
            guard summary.downloaded else { return NoteCoverRead(picture: .waiting, binding: bound) }
        } catch {
            let mapped = ErrorMapping.userFacing(error)
            Log.sync.error("a cover could not be fetched", .code(mapped.code))
            // A pass asks again only when waiting can fix it; opening the
            // note again asks for the rest.
            let asks = AttachmentFetchState.failed(mapped).asksOnSync
            return NoteCoverRead(picture: asks ? .waiting : .missing, binding: bound)
        }
        return await resolve(owners: owners, url: url, fetching: false)
    }

    /// Reads the owners' manifests, whatever the Download attachments
    /// setting: the note is open. Whether any attachment was named.
    private func name(_ owners: [String], with filler: any VaultFilling) async -> Bool {
        let path = AttachmentDownload.openedPath(on: reachability?.current() ?? PathReachability.unknownPath)
        guard path != .offline else { return false }
        var named = false
        for owner in owners {
            do {
                named = try await filler.fetchNoteManifests(noteId: owner) > 0 || named
            } catch {
                if Task.isCancelled { return false }
                Log.sync.error("a cover could not be named", .code(ErrorMapping.userFacing(error).code))
            }
        }
        return named
    }
}
