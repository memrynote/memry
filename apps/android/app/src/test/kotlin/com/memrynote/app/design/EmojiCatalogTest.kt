package com.memrynote.app.design

import java.io.File
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class EmojiCatalogTest {
    @Before
    fun resetCacheBefore() {
        EmojiCatalog.clearCacheForTest()
    }

    @After
    fun resetCacheAfter() {
        EmojiCatalog.clearCacheForTest()
    }
    private val sampleCategories =
        listOf(
            EmojiCategory(
                id = "nature",
                entries =
                    listOf(
                        EmojiCategory.Entry(emoji = "\uD83C\uDF31", searchText = "seedling plant sprout"),
                        EmojiCategory.Entry(emoji = "\uD83D\uDC31", searchText = "cat face pet")
                    )
            ),
            EmojiCategory(
                id = "foods",
                entries =
                    listOf(
                        EmojiCategory.Entry(emoji = "\uD83C\uDF4E", searchText = "red apple fruit")
                    )
            )
        )

    @Test
    fun searchMatchesAllWordsCaseInsensitively() {
        assertEquals(listOf("\uD83C\uDF31"), EmojiCatalog.search("plant", sampleCategories))
        assertEquals(listOf("\uD83C\uDF4E"), EmojiCatalog.search("Red   fruit", sampleCategories))
        assertTrue(EmojiCatalog.search("cat apple", sampleCategories).isEmpty())
        assertTrue(EmojiCatalog.search("   ", sampleCategories).isEmpty())
    }

    @Test
    fun parseFiltersUnsupportedEmojiWithGlyphCheck() {
        val raw =
            """
            [
              {"id":"people","emojis":[["😀","grinning"],["🫠","melting"]]},
              {"id":"flags","emojis":[["🏁","checkered"]]}
            ]
            """.trimIndent()
        val parsed = EmojiCatalog.parse(raw) { glyph -> glyph != "🫠" && glyph != "🏁" }
        assertEquals(listOf("people"), parsed.map { it.id })
        assertEquals(listOf("😀"), parsed.single().entries.map { it.emoji })
    }

    @Test
    fun bundledAndroidAssetMatchesIosSha256AndCategoryOrder() {
        val repoRoot = findRepoRoot()
        val androidAsset = File(repoRoot, "apps/android/app/src/main/assets/emoji.json")
        val iosAsset = File(repoRoot, "apps/ios/Memry/Resources/emoji.json")
        assertTrue("Missing Android emoji.json at ${androidAsset.path}", androidAsset.isFile)
        assertTrue("Missing iOS emoji.json at ${iosAsset.path}", iosAsset.isFile)

        assertArrayEquals(
            "Android and iOS emoji.json must have identical SHA-256",
            sha256(iosAsset),
            sha256(androidAsset)
        )

        val categories = EmojiCatalog.parse(androidAsset.readText())
        assertEquals(
            listOf("people", "nature", "foods", "activity", "places", "objects", "symbols", "flags"),
            categories.map { it.id }
        )
        assertTrue(categories.sumOf { it.entries.size } > 1500)
    }

    private fun findRepoRoot(): File {
        var dir: File? = File(System.getProperty("user.dir") ?: ".").absoluteFile
        while (dir != null) {
            if (File(dir, "apps/ios/Memry/Resources/emoji.json").isFile) return dir
            dir = dir.parentFile
        }
        error("Could not locate repository root from ${System.getProperty("user.dir")}")
    }

    private fun sha256(file: File): ByteArray = MessageDigest.getInstance("SHA-256").digest(file.readBytes())

    @Test
    fun loadCachedDeduplicatesRepeatAndConcurrentLoadsAndExposesSyncCache() = runTest {
        assertNull(EmojiCatalog.cached())
        val loads = AtomicInteger(0)
        val started = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()

        val jobs =
            List(8) {
                async {
                    EmojiCatalog.loadCached(compatReady = { true }) {
                        loads.incrementAndGet()
                        started.complete(Unit)
                        release.await()
                        sampleCategories
                    }
                }
            }
        started.await()
        release.complete(Unit)
        val results = jobs.awaitAll()

        assertEquals(1, loads.get())
        assertSame(sampleCategories, EmojiCatalog.cached())
        for (result in results) {
            assertSame(sampleCategories, result)
        }

        // Repeat calls hit cache without invoking loader again.
        repeat(10) {
            assertSame(
                sampleCategories,
                EmojiCatalog.loadCached(compatReady = { true }) {
                    loads.incrementAndGet()
                    sampleCategories
                }
            )
        }
        assertEquals(1, loads.get())
    }

    @Test
    fun loadCachedReloadsWhenEmojiCompatBecomesReadyAndNeverDowngrades() = runTest {
        val preCompat = listOf(sampleCategories.first())
        val postCompat = sampleCategories
        var compatReady = false
        val loads = AtomicInteger(0)

        val first =
            EmojiCatalog.loadCached(compatReady = { compatReady }) {
                loads.incrementAndGet()
                preCompat
            }
        assertSame(preCompat, first)
        assertSame(preCompat, EmojiCatalog.cached())
        assertEquals(1, loads.get())

        // Transition EmojiCompat from unloaded -> loaded.
        compatReady = true
        // Synchronous Frame-1 cache still provides the prior non-empty catalog immediately.
        assertSame(preCompat, EmojiCatalog.cached())

        val reloaded =
            EmojiCatalog.loadCached(compatReady = { compatReady }) {
                loads.incrementAndGet()
                postCompat
            }
        assertSame(postCompat, reloaded)
        assertSame(postCompat, EmojiCatalog.cached())
        assertEquals(2, loads.get())

        // Subsequent calls while EmojiCompat is ready hit cache.
        val cachedHit =
            EmojiCatalog.loadCached(compatReady = { compatReady }) {
                loads.incrementAndGet()
                emptyList()
            }
        assertSame(postCompat, cachedHit)
        assertEquals(2, loads.get())
    }

    @Test
    fun loadCachedDoesNotCacheEmptyFailureAndRecoversWhenLeaderCancels() = runTest {
        val loads = AtomicInteger(0)
        val failed =
            EmojiCatalog.loadCached(compatReady = { true }) {
                loads.incrementAndGet()
                emptyList()
            }
        assertTrue(failed.isEmpty())
        assertNull(EmojiCatalog.cached())
        assertEquals(1, loads.get())

        // Leader cancels mid-load; waiter retries cleanly and succeeds.
        val leaderStarted = CompletableDeferred<Unit>()
        val blockLeader = CompletableDeferred<Unit>()
        val leader =
            launch {
                EmojiCatalog.loadCached(compatReady = { true }) {
                    loads.incrementAndGet()
                    leaderStarted.complete(Unit)
                    blockLeader.await()
                    sampleCategories
                }
            }
        leaderStarted.await()

        val waiter =
            async {
                EmojiCatalog.loadCached(compatReady = { true }) {
                    loads.incrementAndGet()
                    sampleCategories
                }
            }
        testScheduler.runCurrent()
        leader.cancel()
        val waiterResult = waiter.await()
        assertSame(sampleCategories, waiterResult)
        assertSame(sampleCategories, EmojiCatalog.cached())
        assertEquals(3, loads.get())
    }
}
