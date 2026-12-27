import AVKit
import MemryCore
import PDFKit
import QuickLook
import SwiftUI

// The pieces the attachment views are built from, split from `NoteAttachmentViews.swift`.

/// A video, playable in place.
///
/// The player is held in state: built in `body`, it was rebuilt on every
/// re-render, and a note that re-read itself mid-playback stopped the clip.
struct MediaPlayer: View {
    let url: URL
    let mimeType: String?
    @State private var player: AVPlayer?

    var body: some View {
        VideoPlayer(player: player)
            .aspectRatio(16 / 9, contentMode: .fit)
            .clipShape(.rect(cornerRadius: Tokens.Radius.card))
            .onAppear {
                if player == nil { player = Self.player(url, mimeType: mimeType) }
            }
            .onDisappear { player?.pause() }
    }

    /// The bytes sit under a content hash with no extension, so AVFoundation
    /// is told the format rather than left to read it from the path.
    static func player(_ url: URL, mimeType: String?) -> AVPlayer {
        let options = mimeType.map { [AVURLAssetOverrideMIMETypeKey: $0] } ?? [:]
        return AVPlayer(playerItem: AVPlayerItem(asset: AVURLAsset(url: url, options: options)))
    }
}

/// A recording: its name and a play button, as desktop's audio row shows
/// them. A video player's inline controls do not fit an audio-sized row.
struct AudioCard: View {
    let url: URL
    let mimeType: String?
    let label: String
    let detail: String?
    @State private var player: AVPlayer?
    @State private var playing = false

    var body: some View {
        HStack(spacing: Tokens.Space.medium) {
            Button(
                playing ? String(localized: "Pause \(label)") : String(localized: "Play \(label)"),
                systemImage: playing ? "pause.fill" : "play.fill",
                action: toggle
            )
                .labelStyle(.iconOnly)
                .font(Tokens.Typography.body.font)
                .frame(width: Tokens.Size.minimumHitArea, height: Tokens.Size.minimumHitArea)
                .contentShape(.rect)
            VStack(alignment: .leading, spacing: Tokens.Space.tight) {
                Text(label)
                    .font(Tokens.Typography.supporting.font)
                    .foregroundStyle(Tokens.Text.primary.color)
                    .lineLimit(2)
                if let detail {
                    Text(detail)
                        .font(Tokens.Typography.caption.font)
                        .foregroundStyle(Tokens.Text.secondary.color)
                }
            }
            .accessibilityElement(children: .combine)
            Spacer(minLength: 0)
        }
        .padding(Tokens.Space.inset)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay(
            RoundedRectangle(cornerRadius: Tokens.Radius.card)
                .stroke(Tokens.Line.border.color, lineWidth: Tokens.Size.hairline)
        )
        .onReceive(NotificationCenter.default.publisher(for: AVPlayerItem.didPlayToEndTimeNotification)) { note in
            guard let item = player?.currentItem, note.object as? AVPlayerItem === item else { return }
            playing = false
            item.seek(to: .zero, completionHandler: nil)
        }
        .onDisappear {
            player?.pause()
            playing = false
        }
    }

    private func toggle() {
        let player = player ?? MediaPlayer.player(url, mimeType: mimeType)
        self.player = player
        if playing { player.pause() } else { player.play() }
        playing.toggle()
    }
}

/// A PDF, laid out for reading inside the note.
struct PDFPreview: UIViewRepresentable {
    let url: URL

    func makeUIView(context: Context) -> PDFView {
        let view = PDFView()
        view.autoScales = true
        view.displayMode = .singlePageContinuous
        view.displayDirection = .vertical
        view.backgroundColor = .clear
        view.document = PDFDocument(url: url)
        return view
    }

    func updateUIView(_ view: PDFView, context: Context) {
        if view.document?.documentURL != url {
            view.document = PDFDocument(url: url)
        }
    }
}

struct LocalImage: View {
    let path: URL
    let label: String
    let maxWidth: Double?
    var reloadToken: Int = 0
    var onDecodeFailure: (() -> Void)?

    @Environment(\.displayScale) private var displayScale
    @State private var loaded: (path: URL, maxPixels: Int, reloadToken: Int, image: UIImage?)?

    private var maxPixels: Int {
        Self.targetPixelSize(maxWidth: maxWidth, displayScale: displayScale)
    }

    static func targetPixelSize(maxWidth: Double?, displayScale: CGFloat) -> Int {
        let targetPoints: CGFloat
        if let maxWidth, maxWidth.isFinite, maxWidth > 0 {
            targetPoints = min(CGFloat(maxWidth), Tokens.Size.reading)
        } else {
            targetPoints = Tokens.Size.reading
        }
        return ImageDownsampler.pixelSize(points: targetPoints, scale: displayScale)
    }

    private var currentImage: UIImage? {
        if let loaded, loaded.path == path, loaded.maxPixels == maxPixels, loaded.reloadToken == reloadToken {
            return loaded.image
        }
        return ImageThumbnailCache.shared.cached(url: path, maxPixelSize: maxPixels)
    }

    private var didFail: Bool {
        if let loaded, loaded.path == path, loaded.maxPixels == maxPixels, loaded.reloadToken == reloadToken {
            return loaded.image == nil
        }
        return false
    }

    var body: some View {
        Group {
            if let image = currentImage {
                Group {
                    if LiveTextImage.isSupported {
                        LiveTextImage(image: image, label: label)
                    } else {
                        Image(uiImage: image)
                            .resizable()
                            .scaledToFit()
                            .accessibilityLabel(label)
                    }
                }
                .frame(maxWidth: maxWidth.map { CGFloat($0) } ?? .infinity)
                .clipShape(.rect(cornerRadius: Tokens.Radius.card))
            } else if didFail {
                // The row says the bytes are here and they would not decode: a
                // truncated write, or a format this platform does not read. Said
                // plainly rather than drawn as an empty box.
                AttachmentPlaceholder(
                    symbol: "exclamationmark.triangle",
                    label: label,
                    detail: String(localized: "This picture could not be opened")
                )
            } else {
                RoundedRectangle(cornerRadius: Tokens.Radius.card)
                    .fill(Tokens.Canvas.surface.color)
                    .frame(maxWidth: maxWidth.map { CGFloat($0) } ?? .infinity)
                    .frame(height: 160)
            }
        }
        .task(id: TaskKey(path: path, maxPixels: maxPixels, reloadToken: reloadToken)) {
            let decoded = await ImageThumbnailCache.shared.load(url: path, maxPixelSize: maxPixels)
            guard !Task.isCancelled else { return }
            loaded = (path, maxPixels, reloadToken, decoded)
            if decoded == nil {
                onDecodeFailure?()
            }
        }
    }

    private struct TaskKey: Equatable {
        let path: URL
        let maxPixels: Int
        let reloadToken: Int
    }
}

struct RemoteImage: View {
    let address: String
    let label: String

    var body: some View {
        AsyncImage(url: URL(string: address)) { phase in
            switch phase {
            case let .success(image):
                image
                    .resizable()
                    .scaledToFit()
                    .clipShape(.rect(cornerRadius: Tokens.Radius.card))
                    .accessibilityLabel(label)
            case .failure:
                AttachmentPlaceholder(
                    symbol: "photo",
                    label: label,
                    detail: String(localized: "This picture is on the web and did not load")
                )
            default:
                AttachmentPlaceholder(symbol: "photo", label: label, detail: String(localized: "Loading"))
            }
        }
    }
}

/// The block is here and the bytes are not, said in words.
struct AttachmentPlaceholder: View {
    let symbol: String
    let label: String
    let detail: String
    var busy = false

    var body: some View {
        AttachmentCard(symbol: symbol, label: label, detail: detail, busy: busy)
            .accessibilityElement(children: .combine)
            .accessibilityLabel("\(label), \(detail)")
    }
}

extension EnvironmentValues {
    /// The note page whose on-open downloads a placeholder shows (#5644).
    /// `nil` off a note page, where a placeholder only says it is waiting.
    @Entry var attachmentDownloads: NoteReadViewModel?
}

/// A placeholder for bytes not on this device, with the note page's on-open
/// download of them (#5644): waiting, downloading, or failed with what to do.
struct WaitingAttachment: View {
    let id: String?
    let symbol: String
    let label: String
    let detail: String
    @Environment(\.attachmentDownloads) private var downloads

    var body: some View {
        switch id.flatMap({ downloads?.attachmentFetches[$0] }) {
        case nil:
            AttachmentPlaceholder(symbol: symbol, label: label, detail: detail)
        case .downloading:
            AttachmentPlaceholder(symbol: symbol, label: label, detail: String(localized: "Downloading…"), busy: true)
        case let .failed(error):
            VStack(alignment: .leading, spacing: Tokens.Space.small) {
                AttachmentPlaceholder(
                    symbol: "exclamationmark.triangle",
                    label: label,
                    detail: String(localized: "Couldn't download. \(error.text)")
                )
                if error.recourse == .retry, let downloads {
                    Button("Try again") { Task { await downloads.fetchWaitingAttachments(tryAgain: true) } }
                        .memrySecondaryAction()
                }
            }
        }
    }
}

struct AttachmentCard: View {
    let symbol: String
    let label: String
    let detail: String
    var busy = false

    var body: some View {
        HStack(spacing: Tokens.Space.medium) {
            Image(systemName: symbol)
                .font(Tokens.Typography.body.font)
                .foregroundStyle(Tokens.Text.secondary.color)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: Tokens.Space.tight) {
                Text(label)
                    .font(Tokens.Typography.supporting.font)
                    .foregroundStyle(Tokens.Text.primary.color)
                    .lineLimit(2)
                Text(detail)
                    .font(Tokens.Typography.caption.font)
                    .foregroundStyle(Tokens.Text.secondary.color)
            }
            Spacer(minLength: 0)
            if busy {
                ProgressView()
                    .accessibilityHidden(true)
            }
        }
        .padding(Tokens.Space.inset)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay(
            RoundedRectangle(cornerRadius: Tokens.Radius.card)
                .stroke(Tokens.Line.border.color, lineWidth: Tokens.Size.hairline)
        )
    }
}

/// A card that opens an address, for a remote attachment.
struct LinkCardRowPublic: View {
    let url: String
    let title: String
    let subtitle: String?
    let symbol: String

    var body: some View {
        if let destination = URL(string: url) {
            Link(destination: destination) {
                AttachmentCard(symbol: symbol, label: title, detail: subtitle ?? url)
            }
            .accessibilityAddTraits(.isLink)
        } else {
            AttachmentCard(symbol: symbol, label: title, detail: subtitle ?? url)
        }
    }
}
