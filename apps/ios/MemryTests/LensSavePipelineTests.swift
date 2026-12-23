import Foundation
import MemryCore
import SwiftUI
import Synchronization
import Testing
import UIKit

@testable import Memry

// Lens step 04 (#5977). Verifies the 4-mode x 5-destination save matrix,
// partial-failure rollback, validation refusals, disabled-module visibility,
// note-picker filtering, picker seeding, and real-vault adapters.

extension KeyWindowSuites {
    @MainActor
    @Suite("Lens save pipeline", .serialized)
    struct LensSavePipelineTests {
        nonisolated static let allCells: [(LensOutputMode, LensDestination.Kind)] = LensOutputMode.allCases
            .flatMap { mode in LensDestination.Kind.allCases.map { (mode, $0) } }

        @Test("4 output modes x 5 destinations upload, order blocks, sync, and route receipts", arguments: allCells)
        func matrixCell(mode: LensOutputMode, kind: LensDestination.Kind) async throws {
            let harness = LensHarness()
            let payload = LensHarness.payload(for: mode)
            let receipt = try await harness.pipeline.save(payload, to: LensHarness.destination(for: kind)).get()
            let attCount = mode.includesAttachments ? payload.attachments.count : 0
            let paraCount = mode.includesText ? payload.nonEmptyParagraphs.count : 0
            let attKind = mode == .images ? "image" : "file"
            let expectedTexts = mode.includesText ? ["First", "Second"] : []

            #expect(harness.syncs == 1 && harness.reindexes == 1 && receipt.attachmentIds.count == attCount)
            switch kind {
            case .currentNote:
                let live = try #require(harness.live)
                #expect(live.uploads.count == attCount && live.inserted.count == attCount + paraCount)
                #expect(live.inserted.prefix(attCount).allSatisfy { $0.kind == attKind })
                #expect(live.inserted.dropFirst(attCount).map(\.detail) == expectedTexts)
                #expect(live.inserted.dropFirst().allSatisfy { $0.after != nil })
                #expect(receipt.captureReceipt == CaptureReceipt(kind: .note, id: "cur-1", message: receipt.message))
            case .existingNote, .newNote:
                let state = harness.notes.state.withLock { $0 }
                let targetId = kind == .newNote ? "new-note-1" : "ext-9"
                if kind == .newNote {
                    #expect(state.created.first == LensCreatedNote(id: "new-note-1", title: "Invoice", folder: "Finance"))
                }
                #expect(state.uploads.count == attCount && state.uploads.allSatisfy { $0.noteId == targetId })
                let blocks = lensBlockKindsAndOrder(state.edits.map(\.edit))
                #expect(blocks.count == attCount + paraCount)
                #expect(blocks.prefix(attCount).allSatisfy { $0.kind == attKind })
                #expect(blocks.dropFirst(attCount).map(\.detail) == expectedTexts)
                #expect(blocks.dropFirst().allSatisfy { $0.after != nil })
                #expect(receipt.captureReceipt == CaptureReceipt(kind: .note, id: targetId, message: receipt.message))
            case .journal:
                let state = harness.journal.state.withLock { $0 }
                let dayMatches = state.uploads.allSatisfy { $0.noteId == "legacy-desktop-day-42" }
                #expect(state.uploads.count == attCount && dayMatches)
                #expect(state.edits.allSatisfy { $0.date == "2099-06-15" })
                let blocks = lensBlockKindsAndOrder(state.edits.map(\.edit))
                #expect(blocks.count == attCount + paraCount && blocks.prefix(attCount).allSatisfy { $0.kind == attKind })
                #expect(state.finishedDates == ["2099-06-15"] && harness.journalNotifies == 1)
                let expectedReceipt = CaptureReceipt(kind: .journal, id: "2099-06-15", message: receipt.message)
                #expect(receipt.captureReceipt == expectedReceipt)
            case .inbox:
                #expect(harness.inbox.files.count == attCount && harness.inbox.files.allSatisfy { $0.source == "lens" })
                #expect(harness.inbox.texts.count == (mode == .ocrText ? 1 : 0))
                if mode == .ocrText {
                    let expected = LensInboxTextCall(text: "First\n\nSecond", source: "lens", force: true)
                    #expect(harness.inbox.texts[0] == expected)
                }
                if mode == .documentAndText { #expect(harness.inbox.contents.first?.content == "First\n\nSecond") }
                if mode == .images { #expect(receipt.message == "Added 2 items to Inbox") }
                #expect(receipt.captureReceipt.kind == .inbox && receipt.captureReceipt.id == receipt.targetId)
            }
        }

        @Test("currentNote falls back to note-id append when no matching live editor is bound")
        func currentNoteFallbackWithoutLiveEditor() async throws {
            let harness = LensHarness(liveNoteId: "other-note")
            let receipt = try await harness.pipeline.save(
                LensHarness.payload(for: .searchablePDF), to: .currentNote(id: "cur-1", title: "Current")
            ).get()
            let state = harness.notes.state.withLock { $0 }
            #expect(state.uploads.count == 1 && state.uploads[0].noteId == "cur-1")
            #expect(harness.live?.uploads.isEmpty == true && receipt.targetId == "cur-1")
        }

        @Test("newNote resolves blank title, default folder, and explicit vault-root folder")
        func newNoteTitleAndFolderResolution() async throws {
            let harness = LensHarness()
            let blank = LensPreparedPayload(mode: .ocrText, attachments: [], paragraphs: ["Hi"], suggestedTitle: "  ")
            _ = try await harness.pipeline.save(blank, to: .newNote(title: "  ", folderPath: nil)).get()
            _ = try await harness.pipeline.save(blank, to: .newNote(title: "Root", folderPath: "")).get()
            let created = harness.notes.state.withLock(\.created)
            #expect(created[0].title == "Untitled Scan" && created[0].folder == "Scans")
            #expect(created[1].title == "Root" && created[1].folder == nil)
        }

        @Test("upload refusal detaches earlier uploads, removes fresh targets, and inserts zero blocks")
        func uploadFailureRollsBackAcrossDestinations() async {
            let images = LensHarness.payload(for: .images)
            let liveHarness = LensHarness()
            liveHarness.live?.failUploadAt = 1
            let liveRes = await liveHarness.pipeline.save(images, to: .currentNote(id: "cur-1", title: "C"))
            guard case let .failure(liveErr) = liveRes else { Issue.record("expected live failure"); return }
            #expect(liveErr.code == ErrorMapping.locked.code && liveHarness.live?.detached == ["live-att-1"])
            #expect(liveHarness.live?.inserted.isEmpty == true && liveHarness.syncs == 0 && liveHarness.reindexes == 0)

            let newHarness = LensHarness()
            newHarness.notes.state.withLock { $0.failUploadAt = 1 }
            let newRes = await newHarness.pipeline.save(images, to: .newNote(title: "T", folderPath: nil))
            guard case .failure = newRes else { Issue.record("expected new-note failure"); return }
            let noteState = newHarness.notes.state.withLock { $0 }
            #expect(noteState.detached == ["note-att-1"] && noteState.deleted == ["new-note-1"])
            #expect(noteState.edits.isEmpty && newHarness.syncs == 0 && newHarness.reindexes == 0)

            let jrnlHarness = LensHarness(journalDayId: nil)
            jrnlHarness.journal.state.withLock { $0.failUploadAt = 1 }
            let jrnlRes = await jrnlHarness.pipeline.save(images, to: .journal(date: "2099-06-16"))
            guard case .failure = jrnlRes else { Issue.record("expected journal failure"); return }
            let jState = jrnlHarness.journal.state.withLock { $0 }
            #expect(jState.detached == ["jrnl-att-1"] && jState.deletedDates == ["2099-06-16"])
            #expect(jState.finishedDates.isEmpty && jrnlHarness.journalNotifies == 0 && jrnlHarness.syncs == 0)
        }

        @Test("mid-batch block insert failure detaches only uninserted uploads")
        func midBatchInsertFailurePreservesInsertedAttachment() async {
            let images = LensHarness.payload(for: .images)
            let liveHarness = LensHarness()
            liveHarness.live?.failInsertAt = 1
            let liveRes = await liveHarness.pipeline.save(images, to: .currentNote(id: "cur-1", title: "C"))
            guard case .failure = liveRes else { Issue.record("expected live insert failure"); return }
            #expect(liveHarness.live?.detached == ["live-att-2"] && liveHarness.syncs == 0)

            let noteHarness = LensHarness()
            // Image 1 uses 1 insertBlock + 3 setProps (indices 0..3); index 4 is image 2's insertBlock.
            noteHarness.notes.state.withLock { $0.failEditAt = 4 }
            let noteRes = await noteHarness.pipeline.save(images, to: .existingNote(id: "ext-9", title: "E"))
            guard case .failure = noteRes else { Issue.record("expected note edit failure"); return }
            #expect(noteHarness.notes.state.withLock(\.detached) == ["note-att-2"] && noteHarness.syncs == 0)
        }

        @Test("setProp failure deletes partial attachment block and detaches uploaded blob in note and journal")
        func setPropFailureRollsBackPartialAttachmentBlock() async throws {
            let pdf = LensHarness.payload(for: .searchablePDF)

            let noteHarness = LensHarness()
            // Index 0 is insertBlock; index 1 is setProp("url", ...).
            noteHarness.notes.state.withLock { $0.failEditAt = 1 }
            let noteRes = await noteHarness.pipeline.save(pdf, to: .existingNote(id: "ext-9", title: "E"))
            guard case .failure = noteRes else { Issue.record("expected note setProp failure"); return }
            let noteState = noteHarness.notes.state.withLock { $0 }
            let insertedNoteBlockId = try #require(lensFirstInsertedBlockId(noteState.edits.map(\.edit)))
            #expect(noteState.detached == ["note-att-1"])
            #expect(noteState.edits.contains { $0.edit == .delete(blockId: insertedNoteBlockId) })
            #expect(noteHarness.syncs == 0 && noteHarness.reindexes == 0)

            let jrnlHarness = LensHarness(journalDayId: "existing-day-1")
            jrnlHarness.journal.state.withLock { $0.failEditAt = 1 }
            let jrnlRes = await jrnlHarness.pipeline.save(pdf, to: .journal(date: "2099-06-19"))
            guard case .failure = jrnlRes else { Issue.record("expected journal setProp failure"); return }
            let jrnlState = jrnlHarness.journal.state.withLock { $0 }
            let insertedJrnlBlockId = try #require(lensFirstInsertedBlockId(jrnlState.edits.map(\.edit)))
            #expect(jrnlState.detached == ["jrnl-att-1"])
            #expect(jrnlState.edits.contains { $0.edit == .delete(blockId: insertedJrnlBlockId) })
            #expect(jrnlState.finishedDates.isEmpty && jrnlHarness.syncs == 0)
        }

        @Test("inbox rolls back earlier captured items on mid-batch captureFile or setContent failure")
        func inboxFailureRollsBackCapturedItems() async {
            let batchHarness = LensHarness()
            batchHarness.inbox.failFileAt = 1
            let batchRes = await batchHarness.pipeline.save(LensHarness.payload(for: .images), to: .inbox)
            guard case .failure = batchRes else { Issue.record("expected mid-batch inbox failure"); return }
            #expect(batchHarness.inbox.deletedIds == ["inbox-file-1"])
            #expect(batchHarness.syncs == 0 && batchHarness.reindexes == 0)

            let contentHarness = LensHarness()
            contentHarness.inbox.failSetContent = true
            let contentRes = await contentHarness.pipeline.save(LensHarness.payload(for: .documentAndText), to: .inbox)
            guard case .failure = contentRes else { Issue.record("expected setContent failure"); return }
            #expect(contentHarness.inbox.deletedIds == ["inbox-file-1"])
            #expect(contentHarness.syncs == 0 && contentHarness.reindexes == 0)
        }

        @Test("journal rollback handles new ocrText day, concurrent seed cleanup, and pre-existing partial sync")
        func journalRollbackConsistencyEdgeCases() async throws {
            // 1. New journal day created by .ocrText paragraph 1; paragraph 2 fails -> delete day.
            let newOcr = LensHarness(journalDayId: nil)
            newOcr.journal.state.withLock { $0.failEditAt = 1 }
            let newOcrRes = await newOcr.pipeline.save(
                LensHarness.payload(for: .ocrText), to: .journal(date: "2099-06-20")
            )
            guard case .failure = newOcrRes else { Issue.record("expected ocrText paragraph 2 failure"); return }
            let newOcrState = newOcr.journal.state.withLock { $0 }
            #expect(newOcrState.deletedDates == ["2099-06-20"])
            #expect(newOcrState.finishedDates.isEmpty && newOcr.journalNotifies == 0 && newOcr.syncs == 0)

            // 2. Concurrent day creation: entryId returns nil, seed edit lands on existing day (created == false),
            // then upload fails -> preserve day, detach earlier upload, and delete stray seed block.
            let concurrent = LensHarness(journalDayId: nil)
            concurrent.journal.state.withLock {
                $0.concurrentlyCreatedId = "concurrent-day-7"
                $0.failUploadAt = 1
            }
            let concurrentRes = await concurrent.pipeline.save(
                LensHarness.payload(for: .images), to: .journal(date: "2099-06-21")
            )
            guard case .failure = concurrentRes else { Issue.record("expected concurrent upload failure"); return }
            let concState = concurrent.journal.state.withLock { $0 }
            let seedBlockId = try #require(lensFirstInsertedBlockId(concState.edits.map(\.edit)))
            #expect(concState.deletedDates.isEmpty)
            #expect(concState.detached == ["jrnl-att-1"])
            #expect(concState.edits.contains { $0.edit == .delete(blockId: seedBlockId) })

            // 3. Pre-existing day with .ocrText: paragraph 1 succeeds, paragraph 2 fails -> preserve day and refresh/sync.
            let existingOcr = LensHarness(journalDayId: "existing-day-9")
            existingOcr.journal.state.withLock { $0.failEditAt = 1 }
            let existingRes = await existingOcr.pipeline.save(
                LensHarness.payload(for: .ocrText), to: .journal(date: "2099-06-22")
            )
            guard case .failure = existingRes else { Issue.record("expected existing-day paragraph 2 failure"); return }
            let existingState = existingOcr.journal.state.withLock { $0 }
            #expect(existingState.deletedDates.isEmpty)
            #expect(existingState.finishedDates == ["2099-06-22"])
            #expect(existingOcr.journalNotifies == 1 && existingOcr.syncs == 1 && existingOcr.reindexes == 1)
        }

        @Test("validation rejects empty payloads, blank note ids, and invalid journal dates")
        func validationRefusals() async {
            let harness = LensHarness()
            let emptyPdf = LensPreparedPayload(mode: .searchablePDF, attachments: [], paragraphs: [], suggestedTitle: "")
            let emptyOcr = LensPreparedPayload(mode: .ocrText, attachments: [], paragraphs: ["  "], suggestedTitle: "")
            let validOcr = LensHarness.payload(for: .ocrText)

            #expect(await harness.pipeline.save(emptyPdf, to: .inbox) == .failure(ErrorMapping.lensEmptyPayload))
            #expect(await harness.pipeline.save(emptyOcr, to: .inbox) == .failure(ErrorMapping.lensEmptyPayload))
            let blankNote = await harness.pipeline.save(validOcr, to: .existingNote(id: "  ", title: ""))
            #expect(blankNote == .failure(ErrorMapping.lensInvalidDestination))
            let badDate = await harness.pipeline.save(validOcr, to: .journal(date: "2099-02-30"))
            #expect(badDate == .failure(ErrorMapping.lensInvalidDestination))
            #expect(harness.syncs == 0 && harness.reindexes == 0)
        }

        @Test("disabled Inbox/Journal modules hide their chips and note picker filters by title and folder")
        func visibilityAndNoteFilter() {
            let allOn = LensDestination.Kind.available(hasCurrentNote: true, isFeatureOn: { _ in true })
            #expect(allOn == [.currentNote, .newNote, .existingNote, .journal, .inbox])
            let restricted = LensDestination.Kind.available(hasCurrentNote: false, isFeatureOn: { $0 == .journal })
            #expect(restricted == [.newNote, .existingNote, .journal])
            let notesOnly = LensDestination.Kind.available(hasCurrentNote: false, isFeatureOn: { _ in false })
            #expect(notesOnly == [.newNote, .existingNote])

            let tax = NoteSummary(
                id: "1", title: "Tax Receipt", folderPath: "Finance",
                emoji: nil, createdAt: nil, modifiedAt: nil, aliases: []
            )
            let meeting = NoteSummary(
                id: "2", title: "Meeting Notes", folderPath: "Work/Q4",
                emoji: nil, createdAt: nil, modifiedAt: nil, aliases: []
            )
            #expect(LensExistingNoteSheet.filtered([tax, meeting], query: "  ").map(\.id) == ["1", "2"])
            #expect(LensExistingNoteSheet.filtered([tax, meeting], query: "receipt").map(\.id) == ["1"])
            #expect(LensExistingNoteSheet.filtered([tax, meeting], query: "q4").map(\.id) == ["2"])
        }

        @Test("real JournalStore adapter opens a new day by date, writes file + OCR blocks, and removes seed block")
        func realVaultJournalByDateSave() async throws {
            let vault = try JournalTestVault(today: "2099-06-18")
            let filler = LensRecordingFiller()
            var syncs = 0, reindexes = 0
            let pipeline = LensSavePipeline(
                notes: FakeNoteWriter(), journal: LensJournalStoreAdapter(store: vault.store, filler: filler),
                inbox: FakeInboxCapturer(), sync: { syncs += 1 }, reindex: { reindexes += 1 }
            )
            let receipt = try await pipeline.save(
                LensHarness.payload(for: .documentAndText), to: .journal(date: "2099-06-18")
            ).get()
            let dayId = try #require(try vault.journal.entryId(date: "2099-06-18"))
            #expect(filler.uploads.withLock { $0 }.map(\.noteId) == [dayId])
            let blocks = try #require(try vault.vault.notes().blocks(id: dayId))
            #expect(blocks.map(\.kind) == ["file", "paragraph", "paragraph"])
            let url = try #require(blocks[0].props.first { $0.name == "url" }?.value)
            #expect(url.wholeMatch(of: /attachments\/[^\/]+\/[0-9a-z]{6}-scan\.pdf/) != nil && url.contains(dayId))
            #expect(blocks[0].props.first { $0.name == "name" }?.value == "scan.pdf")
            #expect(vault.store.cachedDay("2099-06-18")?.id == dayId)
            #expect(receipt.targetId == "2099-06-18" && syncs == 1 && reindexes == 1)
        }

        @Test("real InboxStore rolls back earlier captured files when a multi-file batch fails mid-way")
        func realInboxMidBatchFailureRollsBackEarlierFiles() async throws {
            let vault = try InboxTestVault()
            var syncs = 0, reindexes = 0
            let pipeline = LensSavePipeline(
                notes: FakeNoteWriter(), journal: FakeJournalWriter(),
                inbox: LensInboxStoreAdapter(store: vault.store),
                sync: { syncs += 1 }, reindex: { reindexes += 1 }
            )
            let badBatch = LensPreparedPayload(
                mode: .images,
                attachments: [
                    AttachmentPayload(
                        filename: "p1.pdf", mimeType: "application/pdf", bytes: Data([0x25, 0x50, 0x44, 0x46])
                    ),
                    AttachmentPayload(
                        filename: "p2.bin", mimeType: "application/x-lens-invalid", bytes: Data([1, 2, 3])
                    )
                ],
                paragraphs: [], suggestedTitle: "Batch"
            )
            let res = await pipeline.save(badBatch, to: .inbox)
            guard case .failure = res else { Issue.record("expected mid-batch inbox failure"); return }
            #expect(vault.store.items.isEmpty)
            let inboxDir = vault.directory.appendingPathComponent("attachments/inbox", isDirectory: true)
            let remainingDirs = (try? FileManager.default.contentsOfDirectory(atPath: inboxDir.path)) ?? []
            #expect(remainingDirs.isEmpty)
            #expect(syncs == 0 && reindexes == 0)
        }

        @Test("LensDestinationPicker seeds suggestedTitle into empty newNote destination binding on appear")
        func pickerSeedsSuggestedTitleIntoEmptyNewNoteBinding() async throws {
            var destination: LensDestination = .newNote(title: "", folderPath: nil)
            let binding = Binding<LensDestination>(get: { destination }, set: { destination = $0 })
            let picker = LensDestinationPicker(
                destination: binding, currentNote: nil, suggestedTitle: "Quarterly Invoice",
                folders: [], notes: [], today: "2099-06-15", defaultFolder: nil, isFeatureOn: { _ in true }
            )
            let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
            let window = UIWindow(windowScene: scene)
            window.rootViewController = UIHostingController(rootView: picker)
            window.makeKeyAndVisible()
            defer { window.isHidden = true }

            for _ in 0 ..< 40 {
                if case .newNote(title: "Quarterly Invoice", _) = destination { break }
                try await Task.sleep(for: .milliseconds(25))
            }
            #expect(destination == .newNote(title: "Quarterly Invoice", folderPath: nil))
            let textField = lensFindTextField(in: window)
            #expect(textField?.text == "Quarterly Invoice")
        }
    }
}
