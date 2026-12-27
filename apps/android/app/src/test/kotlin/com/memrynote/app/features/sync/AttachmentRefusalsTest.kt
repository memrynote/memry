package com.memrynote.app.features.sync

import com.memrynote.core.AttachmentRefusal
import com.memrynote.core.QueuedAttachmentNews
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AttachmentRefusalsTest {
    private fun refused(
        id: String,
        refusal: AttachmentRefusal = AttachmentRefusal.STORAGE_FULL,
        status: UShort = 413u
    ): QueuedAttachmentNews = QueuedAttachmentNews.Refused(
        attachmentId = id,
        noteId = "note-$id",
        noteTitle = "Trip",
        refusal = refusal,
        status = status
    )

    @Test
    fun refusalIsShownOncePerVaultAndClearedOnDismissOrUpload() {
        val refusals = AttachmentRefusals()
        refusals.absorb(listOf(refused("a")), vaultId = "v1")

        val shown = refusals.shown("v1")
        assertEquals("note-a", shown?.noteId)
        assertEquals(AttachmentRefusal.STORAGE_FULL, shown?.refusal)
        assertNull(refusals.shown("v2"))

        refusals.dismiss("a")
        refusals.absorb(emptyList(), vaultId = "v1")
        assertNull(refusals.shown("v1"))
    }

    @Test
    fun doubleDismissIsIdempotentAndKeepsNextQueuedRefusal() {
        val refusals = AttachmentRefusals()
        refusals.absorb(listOf(refused("a"), refused("b")), vaultId = "v1")

        refusals.dismiss("a")
        refusals.dismiss("a")
        assertEquals("b", refusals.shown("v1")?.attachmentId)
    }

    @Test
    fun sameAttachmentUpdatesInPlaceAndUploadedRemovesPendingAlert() {
        val refusals = AttachmentRefusals()
        refusals.absorb(
            listOf(refused("a", AttachmentRefusal.STORAGE_FULL), refused("a", AttachmentRefusal.NOT_ALLOWED, 403u)),
            vaultId = "v1"
        )
        assertEquals(listOf(AttachmentRefusal.NOT_ALLOWED), refusals.pending.value.map { it.refusal })

        refusals.absorb(listOf(refused("b")), vaultId = "v1")
        refusals.absorb(listOf(QueuedAttachmentNews.Uploaded(attachmentId = "a", noteId = "note-a")), vaultId = "v1")
        assertEquals(listOf("b"), refusals.pending.value.map { it.attachmentId })

        refusals.absorb(listOf(QueuedAttachmentNews.Uploaded(attachmentId = "b", noteId = "note-b")), vaultId = "v1")
        assertNull(refusals.shown("v1"))
    }

    @Test
    fun onlyStorageFullOffersFreeUpSpace() {
        val storageFull = AttachmentRefusalAlert("v", "a", "n", "Trip", AttachmentRefusal.STORAGE_FULL, 413u)
        assertTrue(storageFull.offersFreeUpSpace)

        val others =
            listOf(
                AttachmentRefusalAlert("v", "a", "n", "Trip", AttachmentRefusal.TOO_LARGE, 413u),
                AttachmentRefusalAlert("v", "a", "n", "Trip", AttachmentRefusal.NOT_ALLOWED, 403u),
                AttachmentRefusalAlert("v", "a", "n", "Trip", AttachmentRefusal.REJECTED, 402u),
                AttachmentRefusalAlert("v", "a", "n", "Trip", AttachmentRefusal.REJECTED, 0u),
                AttachmentRefusalAlert("v", "a", "n", "Trip", AttachmentRefusal.REJECTED, 400u)
            )
        for (alert in others) {
            assertFalse(alert.offersFreeUpSpace)
        }
    }
}
