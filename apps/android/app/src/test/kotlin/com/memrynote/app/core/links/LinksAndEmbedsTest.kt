package com.memrynote.app.core.links

import com.memrynote.app.core.Log
import com.memrynote.app.features.notes.blocks.AttachmentIntegrityCache
import com.memrynote.app.features.notes.blocks.YouTubeLink
import com.memrynote.app.seams.OkHttpWebFetch
import com.memrynote.core.CachedAttachment
import java.io.File
import java.net.InetAddress
import kotlinx.coroutines.test.runTest
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class LinksAndEmbedsTest {
    @get:Rule
    val tempFolder = TemporaryFolder()

    private lateinit var server: MockWebServer

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start(InetAddress.getByName("127.0.0.1"), 0)
    }

    @After
    fun tearDown() {
        server.close()
    }

    @Test
    fun youTubeLinkExtractsValidIdsAndRejectsMalformedOrForeignHosts() {
        assertEquals("dQw4w9WgXcQ", YouTubeLink.videoId("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=5"))
        assertEquals("dQw4w9WgXcQ", YouTubeLink.videoId("https://youtu.be/dQw4w9WgXcQ"))
        assertEquals("dQw4w9WgXcQ", YouTubeLink.videoId("https://youtube.com/embed/dQw4w9WgXcQ"))
        assertEquals("dQw4w9WgXcQ", YouTubeLink.videoId("https://m.youtube.com/shorts/dQw4w9WgXcQ"))
        assertNull(YouTubeLink.videoId("https://example.com/watch?v=dQw4w9WgXcQ"))
        assertNull(YouTubeLink.videoId("https://youtu.be/too-short"))
        assertNull(YouTubeLink.videoId("not a url"))
    }

    @Test
    fun externalLinksEnforcesSchemePolicy() {
        assertEquals(
            ExternalLinkAction.Browsable("https://memrynote.com"),
            ExternalLinks.classify("https://memrynote.com")
        )
        assertEquals(ExternalLinkAction.Browsable("http://example.com"), ExternalLinks.classify("http://example.com"))
        assertEquals(
            ExternalLinkAction.View("mailto:hi@memrynote.com"),
            ExternalLinks.classify("mailto:hi@memrynote.com")
        )
        assertEquals(ExternalLinkAction.View("tel:+123456"), ExternalLinks.classify("tel:+123456"))
        assertEquals(ExternalLinkAction.Refused, ExternalLinks.classify("file:///etc/passwd"))
        assertEquals(ExternalLinkAction.Refused, ExternalLinks.classify("content://com.example/1"))
        assertEquals(ExternalLinkAction.Refused, ExternalLinks.classify("javascript:alert(1)"))
        assertEquals(ExternalLinkAction.Refused, ExternalLinks.classify("data:text/html,hi"))
        assertEquals(ExternalLinkAction.Refused, ExternalLinks.classify("intent://foo"))
        assertEquals(ExternalLinkAction.Refused, ExternalLinks.classify("android-app://foo"))
        assertEquals(ExternalLinkAction.Refused, ExternalLinks.classify("   "))
    }

    @Test
    fun linkPageParsesOpenGraphTwitterBareTitleEntitiesAndRelativeUrls() {
        val html =
            """
            <html><head>
              <meta property="og:title" content="Memry &amp; Notes &quot;v2&quot;">
              <meta name="twitter:description" content="Local-first &#39;encrypted&#39; notes">
              <meta property="og:image" content="/og/hero.png">
              <meta property="og:site_name" content="MemryNote">
              <link rel="shortcut icon" href="/favicon.ico">
              <title>Fallback Title</title>
            </head></html>
            """.trimIndent()
        val page = LinkPage.read(html, "https://memrynote.com/docs/intro")
        assertEquals("Memry & Notes \"v2\"", page?.title)
        assertEquals("Local-first 'encrypted' notes", page?.description)
        assertEquals("https://memrynote.com/og/hero.png", page?.heroImage)
        assertEquals("MemryNote", page?.siteName)
        assertEquals("https://memrynote.com/favicon.ico", page?.favicon)

        // Rejects non-http hero image schemes and returns null for empty head.
        val unsafe = LinkPage.parse("""<meta property="og:image" content="javascript:alert(1)">""", "https://a.test/")
        assertNull(unsafe.heroImage)
        assertNull(LinkPage.read("<html><body>no meta</body></html>", "https://a.test/"))

        val cache = LinkPageCache(maxEntries = 2)
        cache.put("a", LinkPage(title = "A"))
        cache.put("b", LinkPage(title = "B"))
        assertEquals("A", cache.get("a")?.title)
        cache.put("c", LinkPage(title = "C"))
        assertNull(cache.get("b"))
        assertEquals("A", cache.get("a")?.title)
    }

    @Test
    fun okHttpWebFetchReadsHeadPrefixAndRejectsOversizedImages() = runTest {
        val fetch = OkHttpWebFetch(log = Log.capturing { _, _ -> })
        server.enqueue(MockResponse.Builder().code(200).body("<html><title>Hello World</title></html>").build())
        val url = server.url("/page").toString()
        val head = fetch.pageHead(url, limit = 16)
        assertEquals("<html><title>Hel", head?.html)
        assertEquals(url, head?.finalUrl)

        server.enqueue(MockResponse.Builder().code(200).body("12345").build())
        val bytes = fetch.image(server.url("/img").toString(), maxBytes = 10)
        assertArrayEquals("12345".toByteArray(), bytes)

        server.enqueue(MockResponse.Builder().code(200).body("12345678901").build())
        assertNull(fetch.image(server.url("/big").toString(), maxBytes = 5))
        assertNull(fetch.pageHead("file:///etc/hosts"))
    }

    @Test
    fun attachmentIntegrityCacheChecksExistenceAndManifestSize() {
        val dir = tempFolder.newFolder("images")
        val file = File(dir, "a.bin").apply { writeBytes(byteArrayOf(1, 2, 3, 4)) }
        val cache = AttachmentIntegrityCache()
        val intact =
            CachedAttachment(
                attachmentId = "a1",
                manifest = """{"size":4}""",
                noteRefs = listOf("n1"),
                remoteSize = 4L,
                localPath = "a.bin",
                downloadedAt = 1L,
                unmeteredOnly = false,
                pinned = false,
                filename = "a.bin",
                mimeType = "application/octet-stream"
            )
        assertEquals("a.bin", cache.verifyIntactPath(intact, dir))
        assertEquals("a.bin", cache.cachedIntactPath(intact, dir))

        // Size mismatch fails integrity and clears cached entry.
        val wrongSize = intact.copy(manifest = """{"size":99}""")
        assertNull(cache.verifyIntactPath(wrongSize, dir))

        // Missing file fails integrity.
        assertTrue(file.delete())
        cache.invalidate(intact, dir)
        assertNull(cache.verifyIntactPath(intact, dir))
    }
}
