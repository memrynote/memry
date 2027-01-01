package com.memrynote.app.features.notes.cover

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.core.graphics.createBitmap
import com.memrynote.app.design.LocalWebFetch
import com.memrynote.app.design.MemryTheme
import com.memrynote.app.features.notes.NotesReading
import com.memrynote.app.features.notes.page.NoteCoverBand
import com.memrynote.app.features.notes.page.NoteCoverValue
import com.memrynote.app.seams.PageHeadResult
import com.memrynote.app.seams.WebFetching
import com.memrynote.app.testing.ScratchDir
import com.memrynote.core.BlockAttachment
import com.memrynote.core.CachedAttachment
import com.memrynote.core.FolderSummary
import com.memrynote.core.NoteDetail
import com.memrynote.core.NoteSummary
import java.io.ByteArrayOutputStream
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

class NoteCoverRenderingTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @get:Rule val scratch = ScratchDir()

    private val reader = object : NotesReading {
        var owner: BlockAttachment = BlockAttachment.Unknown
        override suspend fun folders() = emptyList<FolderSummary>()
        override suspend fun list() = emptyList<NoteSummary>()
        override suspend fun read(id: String): NoteDetail? = null
        override suspend fun attachmentForBlock(id: String, url: String) =
            if (id == "owner") owner else binding("fallback.png")
    }

    private fun binding(path: String) = BlockAttachment.Bound(
        CachedAttachment(path, null, emptyList(), null, path, null, true, false, "cover.png", "image/png")
    )

    private fun picture(top: Int, bottom: Int): ByteArray {
        val bitmap = createBitmap(64, 256)
        bitmap.eraseColor(top)
        Canvas(bitmap).drawRect(0f, 128f, 64f, 256f, Paint().apply { color = bottom })
        val bytes = ByteArrayOutputStream()
        bitmap.compress(Bitmap.CompressFormat.PNG, 100, bytes)
        return bytes.toByteArray()
    }

    private fun center(): Int {
        val pixels = compose.onNodeWithTag("note.cover").captureToImage().toPixelMap()
        return pixels[pixels.width / 2, pixels.height / 2].toArgb()
    }

    @Test
    fun remoteCropFollowsFocusWithoutChangingUrl() {
        var focus by mutableIntStateOf(0)
        val fetch = object : WebFetching {
            override suspend fun pageHead(url: String, limit: Int): PageHeadResult? = null
            override suspend fun image(url: String, maxBytes: Int) = picture(Color.RED, Color.BLUE)
        }
        val cover = requireNotNull(NoteCoverValue.of("""{"ref":"https://example.org/tall.png"}"""))
        compose.setContent {
            MemryTheme {
                CompositionLocalProvider(LocalWebFetch provides fetch) {
                    NoteCoverBand(cover.copy(focus = focus), "note", reader, null, null, null, 0)
                }
            }
        }
        compose.waitUntil(5000) { center() == Color.RED }
        compose.runOnIdle { focus = 100 }
        compose.waitUntil(5000) { center() == Color.BLUE }
    }

    @Test
    fun peerManifestKeepsFallbackUntilOwnersBytesLand() {
        var pass by mutableIntStateOf(0)
        File(scratch.root, "fallback.png").writeBytes(picture(Color.RED, Color.RED))
        val cover = requireNotNull(NoteCoverValue.of("""{"ref":"attachments/owner/cover.png"}"""))
        compose.setContent {
            MemryTheme {
                NoteCoverBand(cover, "note", reader, null, null, scratch.root, pass)
            }
        }
        compose.waitUntil(5000) { center() == Color.RED }
        compose.runOnIdle {
            reader.owner = binding("peer.png")
            pass++
        }
        compose.waitForIdle()
        assertEquals(Color.RED, center())
        File(scratch.root, "peer.png").writeBytes(picture(Color.BLUE, Color.BLUE))
        compose.runOnIdle { pass++ }
        compose.waitUntil(5000) { center() == Color.BLUE }
    }
}
