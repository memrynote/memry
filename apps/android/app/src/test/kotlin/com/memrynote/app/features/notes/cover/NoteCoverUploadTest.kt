package com.memrynote.app.features.notes.cover

import com.memrynote.app.features.notes.cover.NoteCoverUpload.Plan
import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class NoteCoverUploadTest {
    @Test
    fun onlyDesktopFormatsPassThrough() {
        for (ext in listOf("png", "jpg", "gif", "webp")) {
            assertEquals(Plan.Keep(ext), NoteCoverUpload.plan(ext.uppercase()))
        }
        assertEquals(Plan.Keep("jpg"), NoteCoverUpload.plan("JpEg"))
        for (ext in listOf(null, "", "heic", "tiff", "avif")) {
            assertEquals(Plan.Reencode, NoteCoverUpload.plan(ext))
        }
    }

    @Test
    fun simultaneousPicksGetFreshUtcNames() {
        val at = Instant.parse("2025-02-03T04:05:06Z")
        val stamp = NoteCoverUpload.stamp(at)
        assertTrue(stamp.matches(Regex("20250203T040506-[a-f0-9]{6}")))
        assertNotEquals(stamp, NoteCoverUpload.stamp(at))
    }
}
