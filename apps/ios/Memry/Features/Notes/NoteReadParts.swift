import Foundation
import MemryCore
import Observation

// The note read screen's value types and the view model's derived reads, split from `NoteRead.swift` so the stored state and its writes stay in one file.
//
// **Four outcomes, four screens, and no arm shared between them.** This is the
// single most likely bug in this task, so the distinction is carried by types
// rather than by care:
//
//   * `read` **threw** — the note may exist and may hold anything. `.unreadable`.
//   * `read` returned **nil** — this vault holds no live note by that id.
//     `.missing`. A restored navigation path lands here, and so does a note
//     deleted on another device.
//   * the body is **not on this device** — `present == false`. `.notPulled`.
//   * the body is **empty** — `present == true`, no text. `.empty`.
//
// The first two are `Phase` cases; the last two are ``NoteBodyPreview`` cases,
// because they are facts about a note that was read successfully and so must
// still show its title and its dates. Collapsing any pair would report an
// unread note as an empty one, which is the failure `domain/reads.rs` says the
// whole module was written against.

/// Where a note route in the browse stack points.
///
/// The id, plus the heading a `[[Note#Heading]]` link scrolls to. `Codable` because `NavigationStack` restores a
/// saved path, and a restored path must resolve without the row that produced
/// it ever having existed — which is the case research R15's
/// `navigationDestination` rule is about. Carrying the title here would make a
/// restored route render a title the vault may no longer agree with.
/// `heading` is optional, so a path saved before it existed still decodes.
struct NoteRoute: Hashable, Codable, Sendable {
    let id: String
    var heading: String? = nil
}

/// What the body of a successfully read note actually is.
///
/// Three cases, and `NoteBody`'s own doc comment is the reason: "`false` with
/// an empty `text` is *the body has not been pulled here*; `true` with an empty
/// `text` is *the user left this note empty*."
enum NoteBodyPreview: Equatable, Sendable {
    /// `extract_text` output, non-empty. Plain text, with `#` and `- ` markers
    /// that are a preview convention and not markdown (§12.1.3).
    case text(String)
    /// The note exists here; its body does not. Nothing is missing from the
    /// note — the body has simply never been pulled onto this device.
    case notPulled
    /// The note exists here, its body is present, and the user left it empty.
    case empty

    /// `present` decides only where there is no text to show, which is exactly
    /// the distinction the core draws. Text always wins: a body that arrived
    /// with text is text, whatever else is true of it.
    static func of(_ body: NoteBody) -> NoteBodyPreview {
        if !body.text.isEmpty { return .text(body.text) }
        return body.present ? .empty : .notPulled
    }
}

extension NoteReadViewModel {
    /// Whether this screen can offer to fetch a body at all. An affordance
    /// that leads nowhere is worse than its absence.
    var canFetchBody: Bool { filler != nil }

    /// Whether the page draws `preview` in place of blocks yet.
    ///
    /// A text preview waits for the walk: drawn first, a large note's whole
    /// text is one `Text`, and laying it out held the main thread for
    /// minutes before the blocks could replace it (#5507). The other
    /// previews draw no text and show at once.
    func showsPreview(_ preview: NoteBodyPreview) -> Bool {
        guard case .text = preview else { return true }
        return blocksWalked
    }

    /// Where the screen is. `.missing` and `.unreadable` are deliberately not
    /// one case: "this vault has no such note" is a fact, and "this note would
    /// not read" is a failure, and only the second is worth retrying.
    enum Phase: Equatable {
        case loading
        /// `read` returned a note. Its body is a ``NoteBodyPreview``.
        case ready(NoteDetail)
        /// `read` returned `nil`. **Never rendered as an empty note.**
        case missing
        /// `read` threw. **Never rendered as a missing or an empty note.**
        case unreadable(UserFacingError)
    }

    /// Where an on-demand body fetch is. `.idle` covers both "not asked" and
    /// "asked, and it worked" — the second is visible as a body rather than as
    /// a state.
    enum Fetch: Equatable {
        case idle
        case fetching
        /// The pull stopped at an update this device could not open (chapter
        /// 07 §7.9). The body is **incomplete, not absent**, and the cursor
        /// did not advance, so a later fetch resumes there.
        case incomplete
        /// The fetch threw. Whether it is worth repeating is the mapped
        /// error's business, not this screen's.
        case failed(UserFacingError)
    }

    /// Every distinct `url` an attachment-bearing block carries.
    ///
    /// `taskBlock` and the link cards are deliberately absent: a bookmark's
    /// url is a web address rather than a vault path, and resolving it would
    /// ask the core about something it correctly refuses.
    static func attachmentUrls(in blocks: [Block]) -> [String] {
        let kinds: Set<String> = ["image", "inlineImage", "file", "audio", "video"]
        var seen: [String] = []
        for block in blocks where kinds.contains(block.kind) {
            guard let url = block.props.first(where: { $0.name == "url" })?.value,
                  !url.isEmpty,
                  !seen.contains(url)
            else { continue }
            seen.append(url)
        }
        // A table cell's inline image is a run, not a block: its address is
        // the node's `src`. Without this it was never bound and drew a
        // placeholder forever.
        for block in blocks {
            for run in block.inline where run.marks.contains("inlineImage") {
                guard let src = run.markAttrs["inlineImage.src"] ?? run.target,
                      !src.isEmpty,
                      !seen.contains(src)
                else { continue }
                seen.append(src)
            }
        }
        return seen
    }

    /// Where a `[[wiki link]]` leads, or `nil` when it names neither a note
    /// nor a day.
    ///
    /// The lookup happens on the tap rather than on load: a note can hold many
    /// links, and resolving all of them to draw one screen would be a lookup
    /// per link for an answer most of them are never asked for.
    ///
    /// A note wins; a title naming no note that spells a day (`YYYY-MM-DD` or
    /// `jYYYY-MM-DD`) comes back as the day's `j<date>` route, which the page
    /// opens in the Journal tab (JP052, `JournalLink`).
    func wikiTarget(for title: String) async -> NoteRoute? {
        do {
            if let hit = try await reader.resolveWikiTarget(title) {
                return NoteRoute(id: hit.id, heading: hit.heading)
            }
        } catch {
            let mapped = ErrorMapping.userFacing(error)
            Log.storage.error("a wiki link could not be resolved", .code(mapped.code))
            return nil
        }
        return JournalLink.date(fromWikiTarget: title).map(JournalLink.route(forDay:))
    }

    /// Every folder the notes-list tree shows, for the Move to sheet (N808,
    /// #2909): configured folders plus the ones `VaultOutline` derives from
    /// note paths, sorted by path. A failed `folders()` read leaves only the
    /// vault root; a failed `list()` read degrades to the configured folders.
    /// Both are logged.
    func moveDestinations() async -> [FolderSummary] {
        let configured: [FolderSummary]
        do {
            configured = try await reader.folders()
        } catch {
            let mapped = ErrorMapping.userFacing(error)
            Log.storage.error("this vault's folders could not be read for a move", .code(mapped.code))
            return []
        }
        let notes: [NoteSummary]
        do {
            notes = try await reader.list()
        } catch {
            let mapped = ErrorMapping.userFacing(error)
            Log.storage.error("this vault's notes could not be read for a move", .code(mapped.code))
            notes = []
        }
        return VaultOutline.destinations(configured: configured, notes: notes)
    }

    /// The body, or `nil` in every phase that has no note.
    var preview: NoteBodyPreview? {
        guard case let .ready(detail) = phase else { return nil }
        return NoteBodyPreview.of(detail.body)
    }

    /// Whether a wiki link's title names a note in this vault, or `nil` while
    /// the list is unread — which draws every link as whole rather than
    /// calling a good one broken. Titles and `Folder/Title` paths, with any
    /// `#Heading` split off: a link naming a note by its alias reads as broken
    /// here and still resolves on the tap. A date title always leads
    /// somewhere, its journal day (JP052), so it reads as whole.
    var titleExists: ((String) -> Bool)? {
        guard !vaultNotes.isEmpty else { return nil }
        let titles = vaultTitles
        let paths = vaultPaths
        return {
            WikiTarget.names($0, titles: titles, paths: paths) || JournalLink.date(fromWikiTarget: $0) != nil
        }
    }

    /// The note's text for an export (N802).
    ///
    /// `extract_text` output, the one way §12.1.2 gives a non-desktop client to
    /// read text out of a body.
    var exportText: String {
        guard case let .ready(detail) = phase else { return "" }
        return detail.body.text
    }

    /// The note's folder, or `nil` at the vault root.
    ///
    /// `nil` is the root rather than "unknown": the read has answered by the
    /// time anything asks, and §13.4's explicit null is what the payload
    /// carries for a note that sits at the top.
    var folderPath: String? {
        guard case let .ready(detail) = phase else { return nil }
        return detail.summary.folderPath
    }

    /// The stored title, empty when the note has none: what a rename edits.
    var title: String {
        guard case let .ready(detail) = phase else { return "" }
        return detail.summary.title
    }

    var displayTitle: String {
        title.isEmpty ? String(localized: "Untitled note") : title
    }

    /// Fetches the bytes for every attachment this note is still waiting on,
    /// then re-resolves so the pictures appear **in place**.
    ///
    /// FR-045 asks for exactly this: a picture whose bytes have not arrived
    /// shows a placeholder and "becomes visible on arrival without the note
    /// being recreated". Re-resolving into `attachments` re-renders the
    /// existing views rather than rebuilding the screen, which is what keeps
    /// the reader's scroll position.
    ///
    /// **Opening is asking** (#5644). The user opened this note, so its
    /// attachments download on any usable path whatever the Download
    /// attachments setting (`SettingsCopy.downloadFooter`). Offline asks
    /// nothing; the sync pass after a reconnect runs this again. A deferred
    /// answer is not an error: the placeholder stays.
    ///
    /// Each download shows in `attachmentFetches` while it runs and after it
    /// fails, and every exit clears `.downloading`. An attachment another run
    /// is downloading, or whose file another run landed, is skipped, so the
    /// pass-triggered run and Try again never fetch the same bytes twice. A
    /// failed file is asked again by a run only when waiting can fix it
    /// (`asksOnSync`). `tryAgain` (the button) also asks after a `.retry`
    /// failure; a `.blocked` one waits for a new screen.
    ///
    /// A single failure does not abandon the rest: one unverifiable manifest
    /// must not stop the other pictures in the note from arriving.
    ///
    /// A sync pass cancels the run that `NotePageLoad` started for it. The
    /// cancelled run asks for no further picture: the next run asks for the
    /// rest, and the core joins it to a download still running (#5674).
    func fetchWaitingAttachments(tryAgain: Bool = false) async {
        guard let filler else { return }
        // The screen passes `PathReachability.forAttachments`. With none, the
        // answer for "we have not seen a path" is usable (`unknownPath`).
        let reachable = AttachmentDownload.openedPath(
            on: reachability?.current() ?? PathReachability.unknownPath
        )
        guard reachable != .offline else { return }

        // A peer's picture binds only once its manifest names it (#5675).
        if attachments.values.contains(.unknown) {
            await nameUnboundAttachments(with: filler)
        }

        var waiting: [String] = []
        for case let .bound(attachment) in attachments.values
            where attachment.intactPath(under: attachmentURL) == nil && !waiting.contains(attachment.attachmentId) {
            waiting.append(attachment.attachmentId)
        }
        var landed: [String] = []
        for id in waiting where asks(for: id, tryAgain: tryAgain) {
            guard !Task.isCancelled else { break }
            attachmentFetches[id] = .downloading
            do {
                let summary = try await filler.fetchAttachment(attachmentId: id, reachable: reachable)
                if summary.downloaded { landed.append(id) } else { attachmentFetches[id] = nil }
            } catch {
                let mapped = ErrorMapping.userFacing(error)
                Log.sync.error("an attachment could not be fetched", .code(mapped.code))
                attachmentFetches[id] = .failed(mapped)
            }
        }

        // Not the caller's task: the next run skips what this one marked
        // downloading, so what landed here is rebound here or not at all, and
        // `loadAttachments` binds nothing on a cancelled task. The mark holds
        // until the rebind: cleared before it, another run would find the
        // file neither downloading nor bound and download it again.
        if !landed.isEmpty {
            NotificationCenter.default.post(name: AttachmentOCRIndexer.attachmentLanded, object: nil)
            await Task { await loadAttachments() }.value
            for id in landed { attachmentFetches[id] = nil }
        }
    }

    /// Read as each download starts, not when the run listed `waiting`: a run
    /// that started earlier holds a stale list.
    private func asks(for id: String, tryAgain: Bool) -> Bool {
        if let fetch = attachmentFetches[id] {
            let asksAgain = if tryAgain, case let .failed(error) = fetch {
                error.recourse != .blocked
            } else {
                fetch.asksOnSync
            }
            guard asksAgain else { return false }
        }
        return !attachments.values.contains { binding in
            guard case let .bound(attachment) = binding else { return false }
            return attachment.attachmentId == id && attachment.intactPath(under: attachmentURL) != nil
        }
    }

    /// A peer's picture has no name here until its manifest is read, so its
    /// block resolves to nothing (#5675). Opening the note reads the names,
    /// whatever the Download attachments setting, and re-resolves.
    private func nameUnboundAttachments(with filler: any VaultFilling) async {
        do {
            if try await filler.fetchNoteManifests(noteId: route.id) > 0 {
                await loadAttachments()
            }
        } catch {
            if Task.isCancelled { return }
            let mapped = ErrorMapping.userFacing(error)
            Log.sync.error("a note's attachments could not be named", .code(mapped.code))
        }
    }

    /// Re-resolves after bytes land, so the picture appears in place.
    func refreshAttachments() async {
        await loadAttachments()
    }
}
