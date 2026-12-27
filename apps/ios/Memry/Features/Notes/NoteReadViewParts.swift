import Foundation
import MemryCore
import SwiftUI

// The read screen's smaller views, split from `NoteReadView.swift`.

/// The note's own identity: emoji, title, and the two instants.
///
/// The title is the dominant read of the screen rather than a bar title. It is
/// only known after the read returns, and a navigation bar that showed
/// "Untitled note" while the read was still in flight would be asserting
/// something about a note nobody had looked at yet.
struct NoteHeader: View {
    let title: String
    let summary: NoteSummary

    /// `nil` means the payload carried no such instant, never "zero"
    /// (data-model §A.6). An absent date is rendered as nothing rather than as
    /// an epoch nobody wrote.
    private static func date(_ milliseconds: Int64?) -> String? {
        guard let milliseconds else { return nil }
        return Date(timeIntervalSince1970: Double(milliseconds) / 1000)
            .formatted(date: .abbreviated, time: .shortened)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.Space.small) {
            if let emoji = summary.emoji, !emoji.isEmpty, StoredIconKind.parse(emoji).isRenderable {
                StoredIconView(
                    value: emoji,
                    badge: true,
                    iconColor: summary.iconColor,
                    badgeSize: 36,
                    cornerRadius: 10
                )
                .accessibilityHidden(true)
            }
            Text(title)
                .font(Tokens.Typography.screenTitle.font)
                .foregroundStyle(summary.title.isEmpty
                    ? Tokens.Text.secondary.color
                    : Tokens.Text.primary.color)
                .accessibilityAddTraits(.isHeader)
            if let line = metadata {
                Text(line)
                    .font(Tokens.Typography.caption.font)
                    .foregroundStyle(Tokens.Text.tertiary.color)
            }
        }
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// Only the instants the payload actually carried. A note with neither
    /// shows no line at all rather than a label with nothing after it.
    private var metadata: String? {
        var parts: [String] = []
        if let created = Self.date(summary.createdAt) { parts.append(String(localized: "Created \(created)")) }
        if let modified = Self.date(summary.modifiedAt) { parts.append(String(localized: "Edited \(modified)")) }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }
}

/// The body, in its three shapes. No arm is shared, by construction.
struct NoteBodyView: View {
    let preview: NoteBodyPreview
    let fetch: NoteReadViewModel.Fetch
    /// `nil` when this screen has no filler, in which case the not-pulled
    /// state offers nothing rather than a button that cannot work.
    let download: (() -> Void)?

    var body: some View {
        switch preview {
        case let .text(text):
            // An incomplete fetch leaves real text behind it, so the text is
            // shown and the gap is said beside it rather than instead of it.
            NoteTextPreview(text: text)
            NoteFetchState(fetch: fetch, download: download)
        case .notPulled where fetch == .fetching:
            // Opening the note asked for its text, which is a load and not a
            // gap: a first sync still running, or a body outside its window.
            NoteFetchState(fetch: fetch, download: download)
        case .notPulled:
            // The note is here. Its body is not, and that is neither an empty
            // note nor a failure — nothing went wrong, it is simply outside
            // the thirty-day window the first sync pulls bodies for (chapter
            // 10 §10.6.1). **This is the state that must never render as an
            // empty note**, and before T237 it was also a dead end.
            ContentUnavailableView {
                Label("This note's text is not on this \(ThisDevice.noun)", systemImage: "icloud.and.arrow.down")
            } description: {
                Text("Memry downloaded this note's title but not its text yet.")
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            NoteFetchState(fetch: fetch, download: download)
        case .empty:
            // The body arrived and holds nothing. It promises no mechanism
            // this build has: there is no note editing on iOS, so it offers
            // none (`DESIGN.md` §"Error copy, in detail").
            ContentUnavailableView {
                Label("This note has no text", systemImage: "text.append")
            } description: {
                Text("The note is on this \(ThisDevice.noun) and its text is empty.")
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

/// The preview itself, and the sentence that keeps it honest.
///
/// `.textSelection(.enabled)` because this is the only way to get a note's
/// words off this build — there is no share, no export and no editor — and a
/// reading surface a user cannot copy from is a worse placeholder than it
/// needs to be.
struct NoteTextPreview: View {
    let text: String

    var body: some View {
        let shown = Self.shown(text)
        VStack(alignment: .leading, spacing: Tokens.Space.medium) {
            Text(shown)
                .font(Tokens.Typography.body.font)
                .foregroundStyle(Tokens.Text.primary.color)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
            Text(
                shown.endIndex < text.endIndex
                    ? String(localized: "\(Self.caption) \(Self.shortened)", comment: "Two sentences in a row")
                    : Self.caption
            )
                .font(Tokens.Typography.supporting.font)
                .foregroundStyle(Tokens.Text.secondary.color)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(Tokens.Space.inset)
        .blockSurface()
    }

    /// The most characters one `Text` draws. Laying out a whole large
    /// note's text in one `Text` held the main thread for minutes (#5507).
    static let limit = 10_000

    static let shortened = String(localized: "Only the start of this note is shown.")

    /// Walks at most `limit` characters: counting a whole large body on
    /// every redraw is the cost the cap is there to avoid.
    static func shown(_ text: String) -> Substring {
        text.prefix(limit)
    }

    /// True of every note this view can show text for, and of no other screen
    /// in this feature — which is why it lives here and not one level up.
    static let caption = String(localized: """
        A plain-text preview. Headings, lists and quotes keep a marker; \
        bold, links, images and code blocks appear as plain text. \
        This build cannot edit a note.
        """)
}

/// A route that resolves to no note.
///
/// Distinct from a failed read, and distinct from a note with no text. A
/// restored navigation path and a note deleted on another device both land
/// here, and neither is an error the user can do anything about.
struct NoteMissingNotice: View {
    var body: some View {
        ContentUnavailableView {
            Label("This note is not in this vault", systemImage: "doc.questionmark")
        } description: {
            Text("It may have been deleted, or this device has no record of it.")
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityIdentifier("note.missing")
    }
}

/// The on-demand body fetch, in the four shapes it can be in.
///
/// The button is offered only where it would do something: no filler, no
/// button. `SyncError.UnknownNote` and `SyncError.Locked` both map to
/// `.blocked`, so neither offers a repeat — `UnknownNote` is a **permanent**
/// refusal and calling it retryable would be a sentence that is not true.
struct NoteFetchState: View {
    let fetch: NoteReadViewModel.Fetch
    let download: (() -> Void)?

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.Space.small) {
            switch fetch {
            case .idle:
                if let download {
                    Button("Download this note's text", action: download)
                        .memrySecondaryAction()
                }
            case .fetching:
                // Words, never a bare spinner, and never a duration.
                ProgressView { Text("Downloading this note's text") }
                    .progressViewStyle(.circular)
                    .font(Tokens.Typography.supporting.font)
                    .tint(Tokens.Text.secondary.color)
                    .frame(maxWidth: .infinity, alignment: .leading)
            case .incomplete:
                Text(Self.incomplete)
                    .font(Tokens.Typography.supporting.font)
                    .foregroundStyle(Tokens.Text.secondary.color)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if let download {
                    Button("Try the rest", action: download)
                        .memrySecondaryAction()
                }
            case let .failed(error):
                ErrorNotice(error: error, code: nil)
                if error.recourse == .retry, let download {
                    Button("Try again", action: download)
                        .memrySecondaryAction()
                }
            }
        }
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// Chapter 07 §7.9: the pull stopped at an update this device could not
    /// open and the cursor did not advance, so the rest is retried rather than
    /// lost. Neither "complete" nor "failed" would be true of it.
    static let incomplete = String(localized: """
        Part of this note's text could not be opened on this \(ThisDevice.noun). \
        Nothing was lost, and Memry carries on from where it stopped.
        """)
}

/// Reads the note on open, reports the open once, fetches the attachments
/// still waiting, and re-reads after each sync pass. Split from
/// `NoteReadView`.
struct NotePageLoad: ViewModifier {
    let model: NoteReadViewModel
    /// This page's own writes, which it has drawn already.
    let source: UUID
    /// An editable page's editor, which promotes the body's text mention
    /// tokens after each pull of the body.
    var editor: NoteEditorViewModel?
    @State private var reportedOpen = false
    @Environment(\.requestVaultSync) private var requestVaultSync
    @Environment(\.vaultSyncPasses) private var vaultSyncPasses
    @Environment(\.firstSyncLanded) private var firstSyncLanded

    func body(content: Content) -> some View {
        content
            // The open: the local read and walk, then the report and the
            // waiting pictures, with no network round trip before them. A sync
            // pass joins the read instead of restarting it (#5247).
            .task {
                if let editor {
                    model.promoteMentionTokens = { [requestVaultSync] in
                        guard await editor.promoteMentionTokens() else { return false }
                        requestVaultSync?()
                        return true
                    }
                }
                await model.open()
                // Opened to scan text into (#6120): the camera opens at the body's end.
                await editor?.scanIfOpenedToScan(in: model.blocks) { await model.reload() }
                reportOpen()
                // After the body and its bindings are on screen, not before: the
                // placeholders are what FR-045 asks to be visible first, and a
                // fetch that finished early would still only re-render them.
                await model.fetchWaitingAttachments()
            }
            // On open and after each sync pass: another device's edits reach this
            // page only through a body pull and a re-read, which can bind
            // pictures still to fetch.
            .task(id: vaultSyncPasses) {
                guard await model.refreshFromRemote() else { return }
                reportOpen()
                await model.fetchWaitingAttachments()
            }
            // Opened, or restored at launch, before the first sync brought
            // its record in (`VaultFillView`): read again as records land.
            .onChange(of: firstSyncLanded) {
                guard case .missing = model.phase else { return }
                Task {
                    await model.reload()
                    await model.refreshFromRemote()
                }
            }
            .onReceive(NotificationCenter.default.publisher(for: NoteReadViewModel.titleSaved)) { note in
                guard note.object as? String == model.route.id else { return }
                Task { await model.reload(refreshVault: true) }
            }
            // Another page on this note wrote its body (#4377: a second pane).
            .onReceive(NotificationCenter.default.publisher(for: AnnouncedEdits.bodyChanged)) { note in
                guard note.object as? String == model.route.id,
                      note.userInfo?[AnnouncedEdits.sourceKey] as? UUID != source
                else { return }
                Task { await model.reload() }
            }
    }

    private func reportOpen() {
        guard !reportedOpen, case .ready = model.phase else { return }
        reportedOpen = true
        Telemetry.shared.track(.noteOpened, surface: .notes, action: "opened", objectType: "note", result: .success)
    }
}
