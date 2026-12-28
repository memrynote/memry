package com.memrynote.app.features.notes.page

import com.memrynote.app.features.notes.NotesReading
import com.memrynote.core.BlockAttachment
import com.memrynote.core.CachedAttachment
import com.memrynote.core.FolderSummary
import com.memrynote.core.NoteBody
import com.memrynote.core.NoteDetail
import com.memrynote.core.NoteSummary
import java.io.File
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NoteCoverBandTest {
    private fun cached(id: String, localPath: String? = null) = CachedAttachment(
        attachmentId = id,
        manifest = null,
        noteRefs = emptyList(),
        remoteSize = null,
        localPath = localPath,
        downloadedAt = null,
        unmeteredOnly = true,
        pinned = false,
        filename = "cover.jpg",
        mimeType = "image/jpeg"
    )

    private class CoverFakeReader(
        private val bindings: Map<String, Map<String, BlockAttachment>> = emptyMap(),
        private val liveNotes: Set<String> = emptySet()
    ) : NotesReading {
        override suspend fun folders(): List<FolderSummary> = emptyList()

        override suspend fun list(): List<NoteSummary> = emptyList()

        override suspend fun read(id: String): NoteDetail? = if (id in liveNotes) {
            NoteDetail(
                summary = NoteSummary(id, id, null, null, null, null, null, emptyList()),
                body = NoteBody("", true)
            )
        } else {
            null
        }

        override suspend fun attachmentForBlock(id: String, url: String): BlockAttachment =
            bindings[id]?.get(url) ?: BlockAttachment.Unknown
    }

    @Test
    fun parsesDesktopCoverShapeWashProseExtensionsAndLegacy() {
        val full =
            NoteCoverValue.of(
                """{"ref":"../attachments/n1/harbour.jpg","focus":42,""" +
                    """"credit":"Ana","creditUrl":"https://unsplash.com/photos/x"}"""
            )
        assertNotNull(full)
        assertEquals(NoteCoverValue.Kind.Image("../attachments/n1/harbour.jpg"), full!!.kind)
        assertEquals(42, full.focus)
        assertEquals("Ana", full.credit)
        assertEquals("https://unsplash.com/photos/x", full.creditUrl)

        val wash = NoteCoverValue.of("""{"ref":"wash:plum"}""")
        assertEquals(NoteCoverValue.Kind.Wash(NoteCoverWash.PLUM), wash?.kind)
        assertEquals(NoteCoverValue.DEFAULT_FOCUS, wash?.focus)

        assertNull(NoteCoverValue.of("""{"ref":"Hardback"}"""))
        assertNull(NoteCoverValue.of("""{"ref":"wash:teal"}"""))
        assertNull(NoteCoverValue.of("""{"ref":""}"""))
        assertNull(NoteCoverValue.of(null))
        assertNull(NoteCoverValue.of("not json"))

        assertEquals(NoteCoverValue.Kind.Image("a/b/Photo.JPG?x=1"), NoteCoverValue.kind("a/b/Photo.JPG?x=1"))
        assertEquals(
            NoteCoverValue.Kind.Image("https://example.com/page"),
            NoteCoverValue.kind("https://example.com/page")
        )
        assertNull(NoteCoverValue.kind("attachments/n1/x.heic"))

        val legacy = NoteCoverValue.of("""{"ref":"attachments/n1/IMG_0001.heic","focus":25,"legacy":true}""")
        assertEquals(NoteCoverValue.Kind.Image("attachments/n1/IMG_0001.heic"), legacy?.kind)
        assertEquals(25, legacy?.focus)
        assertNull(NoteCoverValue.of("""{"ref":"","legacy":true}"""))
    }

    @Test
    fun creditNamesUnsplashOnlyForUnsplashHostsAndRequiresLink() {
        val noLink = NoteCoverValue.of("""{"ref":"wash:sage","credit":"Ana","creditUrl":"not a link"}""")
        assertNull(noLink?.credit)
        assertNull(noLink?.creditUrl)
        assertNull(noLink?.creditLine())

        val cases =
            listOf(
                "https://unsplash.com/@ana" to "Photo by Ana on Unsplash",
                "https://images.UNSPLASH.com/photo-1" to "Photo by Ana on Unsplash",
                "https://images%EF%BC%8Eunsplash.com./photo-1" to "Photo by Ana on Unsplash",
                "https://commons.wikimedia.org/wiki/File:Owl.jpg" to "Photo by Ana",
                "https://notunsplash.com/@ana" to "Photo by Ana",
                "https://unsplash.com.example.org/@ana" to "Photo by Ana",
                "https://unsplash.com@example.org/@ana" to "Photo by Ana",
                "https://example.org/?ref=unsplash.com" to "Photo by Ana",
                "https:///photo-1" to "Photo by Ana"
            )
        for ((url, expected) in cases) {
            val cover = NoteCoverValue.of("""{"ref":"wash:sage","credit":"Ana","creditUrl":"$url"}""")
            assertNotNull("Expected cover for $url", cover)
            assertEquals("Mismatch for $url", expected, cover!!.creditLine())
        }
    }

    @Test
    fun focusClampingAndWashesMatchDesktopHashOrder() {
        assertEquals(0, NoteCoverValue.clampFocus(-3.0))
        assertEquals(100, NoteCoverValue.clampFocus(140.0))
        assertEquals(42, NoteCoverValue.clampFocus(41.6))
        assertEquals(50, NoteCoverValue.clampFocus(Double.NaN))

        assertEquals(
            listOf("sage", "sand", "lilac", "clay", "ash", "fog", "wheat", "moss", "slate", "bark", "mist", "plum"),
            NoteCoverWash.entries.map { it.id }
        )
        assertEquals(NoteCoverWash.SAGE, NoteCoverWash.forSeed(""))
        assertEquals(NoteCoverWash.SAND, NoteCoverWash.forSeed("a"))
        assertEquals(NoteCoverWash.BARK, NoteCoverWash.forSeed("ab"))
        val longSeed = "f3a9c0".repeat(20)
        assertEquals(NoteCoverWash.forSeed(longSeed), NoteCoverWash.forSeed(longSeed))
    }

    @Test
    fun coverSourceParsesAttachmentOwnersAndRemoteUrls() {
        assertEquals(
            NoteCoverSource.Attachment(owners = listOf("n1"), url = "cover.jpg"),
            NoteCoverSource.of("attachments/n1/cover.jpg", noteId = "n1")
        )
        assertEquals(
            NoteCoverSource.Attachment(owners = listOf("other", "n1"), url = "My photo.png"),
            NoteCoverSource.of("../../attachments/other/My%20photo.png", noteId = "n1")
        )
        assertEquals(
            NoteCoverSource.Attachment(owners = listOf("images", "n1"), url = "cover.jpg"),
            NoteCoverSource.of("attachments/images/cover.jpg", noteId = "n1")
        )
        assertEquals(
            NoteCoverSource.Remote("https://example.com/c.jpg"),
            NoteCoverSource.of("https://example.com/c.jpg", noteId = "n1")
        )
    }

    @Test
    fun provisionalOwnerBindingWorkAcrossPasses() = runTest {
        val mine = BlockAttachment.Bound(cached("mine", "a/cover.jpg"))
        val theirs = BlockAttachment.Bound(cached("theirs", "b/cover.jpg"))

        // Ambiguous owner stops fallback.
        val ambiguousReader =
            CoverFakeReader(
                bindings =
                    mapOf(
                        "other" to mapOf("cover.jpg" to BlockAttachment.Ambiguous("cover.jpg")),
                        "n1" to mapOf("cover.jpg" to mine)
                    )
            )
        assertEquals(
            NoteCoverBinding(BlockAttachment.Ambiguous("cover.jpg"), provisional = false),
            NoteCoverSource.binding(listOf("other", "n1"), "cover.jpg", ambiguousReader)
        )

        // Live unsynced owner stops fallback.
        val unsyncedOwnerReader =
            CoverFakeReader(
                bindings = mapOf("n1" to mapOf("cover.jpg" to mine)),
                liveNotes = setOf("other", "n1")
            )
        assertEquals(
            NoteCoverBinding(BlockAttachment.Unknown, provisional = false),
            NoteCoverSource.binding(listOf("other", "n1"), "cover.jpg", unsyncedOwnerReader)
        )

        // Shared folder / not-yet-synced owner falls back provisionally, then rebinds when owner arrives.
        val before = CoverFakeReader(bindings = mapOf("n1" to mapOf("cover.jpg" to mine)), liveNotes = setOf("n1"))
        val after =
            CoverFakeReader(
                bindings = mapOf("other" to mapOf("cover.jpg" to theirs), "n1" to mapOf("cover.jpg" to mine)),
                liveNotes = setOf("other", "n1")
            )
        val shown = NoteCoverSource.binding(listOf("other", "n1"), "cover.jpg", before)
        assertTrue(shown.provisional)
        assertFalse(
            NoteCoverSource.reloadsAfterPass(
                shown = NoteCoverPicture.Local(File("a")),
                provisional = shown,
                ref = "attachments/other/cover.jpg",
                noteId = "n1",
                reader = before
            )
        )
        assertTrue(
            NoteCoverSource.reloadsAfterPass(
                shown = NoteCoverPicture.Local(File("a")),
                provisional = shown,
                ref = "attachments/other/cover.jpg",
                noteId = "n1",
                reader = after
            )
        )
        assertEquals(
            NoteCoverBinding(theirs, provisional = false),
            NoteCoverSource.binding(listOf("other", "n1"), "cover.jpg", after)
        )

        // Settle keeps shown picture on reload failure and converts Pending -> Waiting.
        assertEquals(NoteCoverPicture.Missing to null, NoteCoverRead.settle(null, null, null))
        assertEquals(NoteCoverPicture.Waiting to shown, NoteCoverRead.settle(null, NoteCoverPicture.Pending, shown))
        val local = NoteCoverPicture.Local(File("a"))
        assertEquals(local to shown, NoteCoverRead.settle(null, local, shown))
    }

    @Test
    fun coverToneSwitchesStatusBarIconsForDarkVsLightWashes() {
        val darkWash = NoteCoverTone.fromWash(NoteCoverWash.SLATE)
        val lightWash = NoteCoverTone.fromWash(NoteCoverWash.SAND)
        val darkLum = darkWash.luminance(
            stripPx = 40f,
            scrolledPx = 0f,
            bandWidthPx = 400f,
            bandHeightPx = 200f,
            focus = 50
        )
        val lightLum = lightWash.luminance(
            stripPx = 40f,
            scrolledPx = 0f,
            bandWidthPx = 400f,
            bandHeightPx = 200f,
            focus = 50
        )

        assertEquals(false, NoteCoverTone.prefersLightStatusBarAppearance(darkLum, underStatusBar = true))
        assertEquals(true, NoteCoverTone.prefersLightStatusBarAppearance(lightLum, underStatusBar = true))
        assertNull(NoteCoverTone.prefersLightStatusBarAppearance(darkLum, underStatusBar = false))
    }
}
