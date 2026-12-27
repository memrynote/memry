import Foundation
import MemryCore

// IB13 / IB14 / IB15 / IB16. Filing and converting, with desktop's toasts.
//
// Text captures are filed by the core in one call (note, body, tags, filed
// mark). File captures (image, voice, PDF, video) need their bytes: the core
// makes the note, then attaches the capture's file to it (reusing the blob the
// capture already uploaded for sync, #4157), and this inserts the block that
// shows it (`attachments/<noteId>/<name>`, the path desktop resolves), then
// marks the capture filed (§6 IB025).

/// How an image lands in the notes it is filed to (desktop's
/// `imageFilingMode`, device-local on both platforms, §5 F11).
enum InboxImageMode: String, CaseIterable, Identifiable, Sendable {
    case embed, link
    var id: String { rawValue }
}

/// A note to link a capture into: an existing one, or a new one by title.
struct InboxLinkChoice: Hashable, Sendable {
    let noteId: String?
    let title: String
}

extension InboxStore {
    /// The File sheet's folders: configured and derived, as the notes tree
    /// lists them. Unreadable notes degrade to the configured folders.
    func fileDestinations() async -> [FolderSummary] {
        guard let notes else { return [] }
        let configured: [FolderSummary]
        do {
            configured = try await executorRun { try notes.folders() }
        } catch {
            Log.storage.error("this vault's folders could not be read for filing", .code(ErrorMapping.userFacing(error).code))
            return []
        }
        let listed: [NoteSummary]
        do {
            listed = try await executorRun { try notes.list() }
        } catch {
            Log.storage.error("this vault's notes could not be read for filing", .code(ErrorMapping.userFacing(error).code))
            listed = []
        }
        return VaultOutline.destinations(configured: configured, notes: listed)
    }

    /// Files to a folder (`""` = the vault root): the swipe, the quick-file
    /// row, the File sheet without note links.
    /// `sidebarFallback`: the user asked for an image "in the sidebar", which
    /// this phone cannot write, so it lands in a note and the toast says so.
    func file(
        _ item: InboxItemRecord,
        to folder: String,
        tags: [String],
        sidebarFallback: Bool = false,
        filedAction: StaticString = "folder"
    ) async {
        let id = item.id
        let now = localNow()
        let target: String? = folder.isEmpty ? nil : folder
        let filed = if item.isBinary {
            await fileBinary(item, folder: target, tags: tags, action: "folder")
        } else {
            await writeRemoving([id], { try $0.fileToFolder(id: id, folder: target, tags: tags, localNow: now) }) != nil
        }
        trackFiled(filedAction, ok: filed)
        guard filed else { return }
        NotificationCenter.default.post(name: NoteReadViewModel.vaultChanged, object: nil)
        forgetReminderNotifications(for: item)
        let message = sidebarFallback ? InboxCopy.embedFellBackToLink : InboxCopy.filedTo(InboxFolderName.leaf(folder))
        showToast(message) { [weak self] in
            await self?.write { try $0.undoFile(id: id) }
            NotificationCenter.default.post(name: NoteReadViewModel.vaultChanged, object: nil)
            self?.showToast(InboxCopy.changesUndone)
        }
    }

    /// Files and links in one go (the File sheet with notes chosen).
    func link(
        _ item: InboxItemRecord,
        to notes: [InboxLinkChoice],
        folder: String,
        tags: [String],
        imageMode: InboxImageMode
    ) async {
        let id = item.id
        let now = localNow()
        let target: String? = folder.isEmpty ? nil : folder
        if item.isBinary {
            guard let owner = notes.first else { return }
            let ownerId: String? = if let existing = owner.noteId {
                existing
            } else {
                await newNote(owner.title, folder: target)
            }
            guard let ownerId else {
                trackFiled("linked", ok: false)
                return
            }
            // An image lands inside the first note; desktop's link mode puts a
            // file in the sidebar, which this phone cannot write (§6 IB025).
            guard let name = await attach(item, toNote: ownerId, notePath: nil) else {
                trackFiled("linked", ok: false)
                if owner.noteId == nil { await discard(ownerId) }
                return
            }
            if imageMode == .link, item.itemType == "image" { showToast(InboxCopy.embedFellBackToLink) }
            let path = "attachments/\(ownerId)/\(name)"
            let marked = await writeRemoving([id]) { try $0.markFiled(id: id, filedTo: path, action: "linked") }
            trackFiled("linked", ok: marked != nil)
            if marked != nil { NotificationCenter.default.post(name: NoteReadViewModel.vaultChanged, object: nil) }
            if imageMode != .link || item.itemType != "image" { showToast(InboxCopy.linkedToNotes(notes.count)) }
            return
        }
        let targets = notes.map { InboxLinkTarget(noteId: $0.noteId, newTitle: $0.noteId == nil ? $0.title : nil) }
        let linked = await writeRemoving([id], {
            try $0.linkToNotes(id: id, targets: targets, tags: tags, folder: target, localNow: now)
        }) != nil
        trackFiled("linked", ok: linked)
        guard linked else { return }
        NotificationCenter.default.post(name: NoteReadViewModel.vaultChanged, object: nil)
        forgetReminderNotifications(for: item)
        showToast(InboxCopy.linkedToNotes(notes.count))
    }

    /// Bulk File (desktop: folder only, no note links).
    func file(_ ids: [String], to folder: String, tags: [String]) async {
        let now = localNow()
        let targets = ids.compactMap { item($0) }
        let target: String? = folder.isEmpty ? nil : folder
        let binaries = items.filter { ids.contains($0.id) && $0.isBinary }
        let texts = ids.filter { id in !binaries.contains { $0.id == id } }
        var processed = 0
        if !texts.isEmpty, let result = await writeRemoving(texts, {
            try $0.bulkFile(ids: texts, folder: target, tags: tags, localNow: now)
        }) {
            processed += Int(result.processed)
            for record in targets where !result.failedIds.contains(record.id) {
                forgetReminderNotifications(for: record)
            }
        }
        for item in binaries where await fileBinary(item, folder: target, tags: tags, action: "folder") {
            processed += 1
        }
        trackBulk(.inboxFiled, "filed", processed: processed == 0 ? nil : processed)
        if processed > 0 { NotificationCenter.default.post(name: NoteReadViewModel.vaultChanged, object: nil) }
        let name = InboxFolderName.leaf(folder)
        showToast(processed == ids.count
            ? InboxCopy.filedItemsTo(processed, name)
            : InboxCopy.filedPartial(processed, of: ids.count))
    }

    // MARK: Convert (IB14, IB15)

    func convertToNote(_ item: InboxItemRecord) async {
        if item.isBinary {
            await file(item, to: "", tags: [], filedAction: "note")
            return
        }
        let id = item.id
        let now = localNow()
        let converted = await writeRemoving([id], { try $0.convertToNote(id: id, localNow: now) }) != nil
        trackFiled("note", ok: converted)
        guard converted else { return }
        NotificationCenter.default.post(name: NoteReadViewModel.vaultChanged, object: nil)
        forgetReminderNotifications(for: item)
        showToast(InboxCopy.convertedTo(InboxCopy.convertNote))
    }

    @discardableResult
    func convertToTask(
        _ item: InboxItemRecord,
        projectId: String?,
        dueDate: String?,
        dueTime: String?,
        priority: Int64
    ) async -> String? {
        let id = item.id
        let now = localNow()
        let filed = await writeRemoving([id]) {
            try $0.convertToTask(
                id: id, projectId: projectId, dueDate: dueDate, dueTime: dueTime, priority: priority, localNow: now
            )
        }
        trackFiled("task", ok: filed != nil)
        guard let filed else { return nil }
        forgetReminderNotifications(for: item)
        Telemetry.shared.track(
            .taskCreated, surface: .inbox, action: "created", objectType: "task", source: "inbox_conversion", result: .success
        )
        showToast(InboxCopy.convertedTo(InboxCopy.convertTask))
        return filed.targetId
    }

    func convertToReminder(_ item: InboxItemRecord, at date: Date) async {
        let id = item.id
        let now = localNow()
        let when = Int64(date.timeIntervalSince1970 * 1000)
        let converted = await writeRemoving([id], { try $0.convertToReminder(id: id, remindAtMs: when, localNow: now) }) != nil
        trackFiled("reminder", ok: converted)
        guard converted else { return }
        NotificationCenter.default.post(name: NoteReadViewModel.vaultChanged, object: nil)
        forgetReminderNotifications(for: item)
        showToast(InboxCopy.convertedTo(InboxCopy.convertReminder))
    }

    // MARK: File captures

    /// The note, the upload, the block, the filed mark. `false` when any step
    /// failed (the capture stays in the inbox).
    private func fileBinary(_ item: InboxItemRecord, folder: String?, tags: [String], action: String) async -> Bool {
        guard localFile(item.attachmentPath) != nil else {
            fail(InboxErrors.fileElsewhere)
            return false
        }
        let id = item.id
        let now = localNow()
        guard let made = await read({ try $0.createNoteForFile(id: id, folder: folder, tags: tags, localNow: now) }),
              let noteId = made.targetId
        else { return false }
        guard await attach(item, toNote: noteId, notePath: made.filedTo) != nil else {
            await discard(noteId)
            return false
        }
        return await writeRemoving([id]) { try $0.markFiled(id: id, filedTo: made.filedTo, action: action) } != nil
    }

    /// Tombstones a note made for a filing that then failed, so a retry does
    /// not leave an empty twin behind each attempt. Best effort: the failure
    /// is already on screen.
    private func discard(_ noteId: String) async {
        guard let writer else { return }
        try? await executorRun { try writer.delete(id: noteId) }
    }

    /// Puts the capture's file into a note and shows it there. The core reuses
    /// the capture's uploaded blob when it can, and the block uses the
    /// filename it answers with, since peers place the bytes by that name.
    /// - Returns: that filename, or `nil` when a step failed.
    private func attach(_ item: InboxItemRecord, toNote noteId: String, notePath _: String?) async -> String? {
        guard let filler, let writer, let file = localFile(item.attachmentPath) else {
            fail(filler == nil ? InboxErrors.offline : InboxErrors.fileElsewhere)
            return nil
        }
        let mime = InboxMeta.metadata(item)["mimeType"] as? String ?? InboxFileTypes.mime(forExtension: file.pathExtension)
        let attached: InboxFileAttachment
        do {
            attached = try await filler.attachInboxFile(
                itemId: item.id, noteId: noteId, filename: uploadName(item), mimeType: mime
            )
        } catch {
            report(error)
            return nil
        }
        let name = attached.filename
        let blockId = UUID().uuidString.lowercased()
        let kind = InboxFileTypes.blockKind(item.itemType)
        let edits: [BlockEdit] = [
            .insertBlock(kind: kind, afterBlockId: nil, text: "", newBlockId: blockId),
            .setProp(blockId: blockId, name: "url", value: "attachments/\(noteId)/\(name)"),
            .setProp(blockId: blockId, name: "name", value: name)
        ]
        do {
            try await executorRun { for edit in edits { _ = try writer.editBlock(noteId: noteId, edit: edit) } }
        } catch {
            report(error)
            return nil
        }
        return name
    }

    /// The name the file travels under: the capture's title plus the stored
    /// extension (`getFiledBinaryFilename`).
    func uploadName(_ item: InboxItemRecord) -> String {
        let ext = (item.attachmentPath as NSString?)?.pathExtension ?? ""
        let base = item.title
            .components(separatedBy: CharacterSet(charactersIn: "<>:\"/\\|?*"))
            .joined()
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let safe = base.isEmpty ? "capture" : String(base.prefix(200))
        return ext.isEmpty ? safe : "\(safe).\(ext)"
    }

    private func newNote(_ title: String, folder: String?) async -> String? {
        guard let writer else { return nil }
        do {
            return try await executorRun { try writer.create(title: title, folderPath: folder) }
        } catch {
            report(error)
            return nil
        }
    }
}

/// MIME and block kinds for file captures.
enum InboxFileTypes {
    static func blockKind(_ type: String) -> String {
        switch type {
        case "image": "image"
        case "voice": "audio"
        case "video": "video"
        default: "file"
        }
    }

    static func mime(forExtension ext: String) -> String {
        switch ext.lowercased() {
        case "jpg", "jpeg": "image/jpeg"
        case "png": "image/png"
        case "gif": "image/gif"
        case "webp": "image/webp"
        case "m4a": "audio/mp4"
        case "mp3": "audio/mpeg"
        case "wav": "audio/wav"
        case "mp4": "video/mp4"
        case "mov": "video/quicktime"
        case "pdf": "application/pdf"
        default: "application/octet-stream"
        }
    }
}
