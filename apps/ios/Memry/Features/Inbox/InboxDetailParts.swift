import AVFoundation
import MemryCore
import SwiftUI

// IB11 / IB12. The voice memo's player and transcript (Paper 11), the note
// capture's editable body, and the reminder capture's target.

struct InboxVoiceDetail: View {
    let item: InboxItemRecord
    let store: InboxStore
    let file: URL?

    @Environment(\.openURL) private var openURL
    @State private var player: AVAudioPlayer?
    @State private var playing = false
    @State private var position: TimeInterval = 0
    @State private var copied = false

    private var duration: TimeInterval { InboxMeta.metadata(item)["duration"] as? Double ?? 0 }
    private var waveform: [Double] { (InboxMeta.metadata(item)["waveform"] as? [NSNumber])?.map(\.doubleValue) ?? [] }

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.Space.inset) {
            if file != nil { playerCard } else {
                Label(InboxCopy.fileNotHere, systemImage: ThisDevice.symbolSlash)
                    .font(Tokens.Typography.supporting.font)
                    .foregroundStyle(Tokens.Text.secondary.color)
            }
            HStack {
                Text(InboxCopy.transcription)
                    .font(Tokens.Typography.caption.font.weight(.semibold))
                    .foregroundStyle(Tokens.Text.secondary.color)
                Spacer()
                if let text = item.transcription, !text.isEmpty {
                    Button(copied ? InboxCopy.copied : InboxCopy.copy) {
                        UIPasteboard.general.string = text
                        copied = true
                    }
                    .font(Tokens.Typography.caption.font.weight(.semibold))
                    .foregroundStyle(Tokens.Text.tint.color)
                    .frame(minHeight: Tokens.Size.minimumHitArea)
                    .accessibilityLabel(InboxCopy.copyTranscription)
                    .accessibilityIdentifier("inbox.detail.copy")
                }
            }
            transcript
        }
    }

    @ViewBuilder private var transcript: some View {
        switch item.transcriptionStatus {
        case "pending", "processing":
            Label(InboxCopy.transcribingAudio, systemImage: "waveform")
                .foregroundStyle(Tokens.Text.secondary.color)
        case "failed":
            failedTranscript
        default:
            Text(item.transcription?.isEmpty == false ? item.transcription ?? "" : InboxCopy.noTranscription)
                .font(Tokens.Typography.body.font)
                .foregroundStyle(Tokens.Text.primary.color)
                .textSelection(.enabled)
        }
    }

    @ViewBuilder private var failedTranscript: some View {
        let failure = store.transcriptionFailures[item.id]
        let message = InboxCopy.transcriptionFailureMessage(failure)
        if failure == nil || failure == .recognitionFailed {
            HStack {
                Text(message).foregroundStyle(Tokens.Text.secondary.color)
                Spacer()
                if file != nil {
                    Button(InboxCopy.retry) { Task { await store.transcribeVoice(item.id, file: file) } }
                        .foregroundStyle(Tokens.Text.tint.color)
                        .accessibilityIdentifier("inbox.detail.retry")
                }
            }
        } else {
            VStack(alignment: .leading, spacing: Tokens.Space.small) {
                Text(message)
                    .font(Tokens.Typography.supporting.font)
                    .foregroundStyle(Tokens.Text.secondary.color)
                    .accessibilityIdentifier("inbox.detail.transcriptionFailure")
                HStack(spacing: Tokens.Space.section) {
                    if failure == .permissionDenied, let settingsURL = URL(string: UIApplication.openSettingsURLString) {
                        Button(InboxCopy.openSettings) { openURL(settingsURL) }
                            .font(Tokens.Typography.supporting.font.weight(.semibold))
                            .foregroundStyle(Tokens.Text.tint.color)
                            .frame(minHeight: Tokens.Size.minimumHitArea)
                            .accessibilityIdentifier("inbox.detail.openSettings")
                    }
                    if file != nil {
                        Button(InboxCopy.retry) { Task { await store.transcribeVoice(item.id, file: file) } }
                            .font(Tokens.Typography.supporting.font.weight(.semibold))
                            .foregroundStyle(Tokens.Text.tint.color)
                            .frame(minHeight: Tokens.Size.minimumHitArea)
                            .accessibilityIdentifier("inbox.detail.retry")
                    }
                }
            }
        }
    }

    private var playerCard: some View {
        HStack(spacing: Tokens.Space.medium) {
            Button {
                toggle()
            } label: {
                Image(systemName: playing ? "pause.fill" : "play.fill")
                    .foregroundStyle(Tokens.Interaction.actionForeground.color)
                    .frame(width: Tokens.Size.minimumHitArea, height: Tokens.Size.minimumHitArea)
                    .background(Tokens.Interaction.actionFill.color, in: .circle)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(playing ? InboxCopy.pause : InboxCopy.play)
            .accessibilityIdentifier("inbox.detail.play")
            VStack(alignment: .leading, spacing: Tokens.Space.small - 2) {
                scrubber
                HStack {
                    Text(InboxMeta.duration(position))
                    Spacer()
                    Text(InboxMeta.duration(duration))
                }
                .font(Tokens.Typography.caption.font.monospacedDigit())
                .foregroundStyle(Tokens.Text.tertiary.color)
            }
        }
        .padding(.vertical, Tokens.Space.medium + 2)
        .padding(.horizontal, Tokens.Space.inset)
        .background(Tokens.Canvas.surface.color, in: .rect(cornerRadius: Tokens.Radius.panel))
        .task(id: playing) {
            while playing, let player {
                position = player.currentTime
                if !player.isPlaying { playing = false }
                try? await Task.sleep(for: .milliseconds(200))
            }
        }
        .onDisappear { player?.stop() }
    }

    private var progress: Double { duration > 0 ? position / duration : 0 }

    /// Paper 11: the waveform is the scrubber. Played bars take the voice
    /// tint; a tap or drag seeks; VoiceOver adjusts it in 5-second steps.
    private var scrubber: some View {
        let count = InboxScrubber.barCount
        let bars = waveform.isEmpty ? Array(repeating: 0.4, count: count) : InboxVoiceRecorder.buckets(waveform, count: count)
        return HStack(alignment: .center, spacing: InboxScrubber.barGap) {
            ForEach(Array(bars.enumerated()), id: \.offset) { index, level in
                RoundedRectangle(cornerRadius: 2)
                    .fill(Double(index) / Double(bars.count) < progress ? Tokens.Inbox.voice.color : Tokens.Line.border.color)
                    .frame(width: InboxScrubber.barWidth, height: max(Tokens.Space.small, level * Tokens.Space.section))
            }
        }
        .frame(maxWidth: .infinity, minHeight: Tokens.Space.section, alignment: .leading)
        .overlay {
            GeometryReader { proxy in
                Color.clear
                    .contentShape(.rect)
                    .gesture(DragGesture(minimumDistance: 0).onChanged { drag in
                        let fraction = InboxScrubber.seekFraction(
                            x: drag.location.x, rowWidth: proxy.size.width, barCount: bars.count
                        )
                        seek(fraction * duration)
                    })
            }
        }
        .accessibilityElement()
        .accessibilityLabel(InboxCopy.audioPosition)
        .accessibilityValue(InboxMeta.duration(position))
        .accessibilityAdjustableAction { direction in
            switch direction {
            case .increment: seek(min(duration, position + 5))
            case .decrement: seek(max(0, position - 5))
            @unknown default: break
            }
        }
    }

    private func toggle() {
        if player == nil, let file {
            try? AVAudioSession.sharedInstance().setCategory(.playback)
            player = try? AVAudioPlayer(contentsOf: file)
            player?.currentTime = position
        }
        guard let player else { return }
        if player.isPlaying {
            player.pause()
            playing = false
        } else {
            player.play()
            playing = true
        }
    }

    private func seek(_ time: TimeInterval) {
        position = time
        player?.currentTime = time
    }
}

/// The voice memo scrubber's bars sit leading-aligned in a full-width row.
/// A seek maps against the bars' own width, so the last bar is the end of the
/// memo on every row width (#4342).
enum InboxScrubber {
    static let barCount = 40
    static let barWidth: CGFloat = 3
    static let barGap: CGFloat = 2

    /// `x` is row-local and the bars start at the row's leading edge. When the
    /// row is narrower than the bars, the gesture only covers the row, so the
    /// row's trailing edge is the end.
    static func seekFraction(x: CGFloat, rowWidth: CGFloat, barCount: Int) -> Double {
        let bars = CGFloat(barCount) * barWidth + CGFloat(max(barCount - 1, 0)) * barGap
        let span = max(min(bars, rowWidth), 1)
        return Double(min(max(x / span, 0), 1))
    }
}

/// A note capture's body: edited in place, saved after a pause (desktop's
/// debounced `inbox:update`), the title following the first line.
struct InboxNoteEditor: View {
    let item: InboxItemRecord
    let store: InboxStore
    let editable: Bool
    @State private var text = ""
    @State private var loaded = false

    var body: some View {
        TextField(InboxCopy.notePlaceholder, text: $text, axis: .vertical)
            .font(Tokens.Typography.body.font)
            .foregroundStyle(Tokens.Text.primary.color)
            .disabled(!editable)
            .accessibilityIdentifier("inbox.detail.body")
            .onAppear {
                if !loaded {
                    text = item.content ?? ""
                    loaded = true
                }
            }
            .task(id: text) {
                guard loaded, text != (item.content ?? "") else { return }
                try? await Task.sleep(for: .milliseconds(600))
                guard !Task.isCancelled else { return }
                await store.setContent(item.id, text)
                let first = String(text.split(separator: "\n", omittingEmptySubsequences: true).first ?? "")
                let title = first.count > 50 ? String(first.prefix(50)) + "..." : first
                if !title.isEmpty, title != item.title { await store.rename(item.id, to: title) }
            }
    }
}

/// A fired reminder (desktop `reminder-detail.tsx`): its target and note, and
/// Open for a task target (the task opens in the Tasks tab).
struct InboxReminderDetail: View {
    let item: InboxItemRecord
    @Environment(TasksRouter.self) private var tasksRouter

    private var meta: [String: Any] { InboxMeta.metadata(item) }

    var body: some View {
        let type = meta["targetType"] as? String ?? "note"
        let targetId = meta["targetId"] as? String ?? ""
        VStack(alignment: .leading, spacing: Tokens.Space.medium) {
            Label(InboxCopy.reminderTriggered, systemImage: "bell")
                .font(Tokens.Typography.supporting.font)
                .foregroundStyle(Tokens.Inbox.reminder.color)
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(InboxCopy.source).font(Tokens.Typography.caption.font).foregroundStyle(Tokens.Text.tertiary.color)
                    Text(InboxPanelText.targetTitle(type: type, id: targetId, title: meta["targetTitle"] as? String))
                        .font(Tokens.Typography.body.font)
                }
                Spacer()
                if type == "task", !targetId.isEmpty {
                    Button(InboxCopy.open) { tasksRouter.openTask(targetId) }
                        .foregroundStyle(Tokens.Text.tint.color)
                        .frame(minHeight: Tokens.Size.minimumHitArea)
                        .accessibilityIdentifier("inbox.detail.openTarget")
                }
            }
            .padding(Tokens.Space.inset)
            .background(Tokens.Canvas.surface.color, in: .rect(cornerRadius: Tokens.Radius.card))
            if type != "task" {
                Text(InboxPanelText.unopenable(type))
                    .font(Tokens.Typography.caption.font)
                    .foregroundStyle(Tokens.Text.secondary.color)
            }
            if let note = meta["reminderNote"] as? String, !note.isEmpty {
                Text(InboxCopy.reminderNote).font(Tokens.Typography.caption.font.weight(.semibold))
                Text(note).font(Tokens.Typography.body.font)
            }
            Text(item.viewedAtMs == nil ? InboxCopy.notYetViewed : InboxCopy.viewed)
                .font(Tokens.Typography.caption.font)
                .foregroundStyle(Tokens.Text.tertiary.color)
        }
    }
}

/// How a reminder's target reads, and why a note or journal target does not
/// open from here (§6 IB18).
enum InboxPanelText {
    static func targetTitle(type: String, id: String, title: String?) -> String {
        if let title, !title.isEmpty { return type == "journal" ? InboxCopy.journalTitle(title) : title }
        switch type {
        case "journal": return InboxCopy.journalTitle(id)
        case "task": return String(localized: "Task", comment: "Reminder target kind: a task")
        default: return String(localized: "Note", comment: "Reminder target kind: a note")
        }
    }

    static func unopenable(_ type: String) -> String {
        type == "journal"
            ? String(localized: "Journal days open on another device for now.")
            : String(localized: "Open it from Notes on this \(ThisDevice.noun).")
    }
}
