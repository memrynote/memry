package com.memrynote.app.design

import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class HugeIconCatalogTest {
    private lateinit var archiveBytes: ByteArray

    @Before
    fun setUp() {
        val asset = locateAsset()
        archiveBytes = asset.readBytes()
        HugeIconCatalog.loadBytesForTesting(archiveBytes)
    }

    @After
    fun tearDown() {
        HugeIconCatalog.clearCache()
    }

    @Test
    fun realArchiveDecodesAll5779IconsAcross91ChunksWithExpectedCounts() {
        val archive = HugeIconArchive(archiveBytes)
        assertEquals(EXPECTED_ICON_COUNT, archive.iconCount)
        assertEquals(EXPECTED_CHUNK_COUNT, archive.chunkCount)
        val names = archive.allNames()
        assertEquals(EXPECTED_ICON_COUNT, names.size)
        assertEquals(
            names,
            names.sortedWith { a, b ->
                val ab = a.toByteArray(Charsets.UTF_8)
                val bb = b.toByteArray(Charsets.UTF_8)
                val n = minOf(ab.size, bb.size)
                for (i in 0 until n) {
                    val diff = (ab[i].toInt() and 0xFF) - (bb[i].toInt() and 0xFF)
                    if (diff != 0) return@sortedWith diff
                }
                ab.size - bb.size
            }
        )

        var totalPrimitives = 0
        var strokeCount = 0
        var fillCount = 0
        var fillAndStrokeCount = 0
        var customStrokeCount = 0
        for (chunkIndex in 0 until archive.chunkCount) {
            val chunkBytes = archive.decompressChunk(chunkIndex)
            val start = chunkIndex * archive.chunkSize
            val countInChunk = minOf(archive.chunkSize, archive.iconCount - start)
            for (localIndex in 0 until countInChunk) {
                val primitives = archive.decodePrimitives(chunkBytes, chunkIndex, localIndex)
                assertTrue("Icon ${names[start + localIndex]} has no primitives", primitives.isNotEmpty())
                totalPrimitives += primitives.size
                for (primitive in primitives) {
                    assertTrue(primitive.path.isNotEmpty())
                    assertTrue(primitive.strokeWidth > 0f)
                    if (primitive.strokeWidth != 1.5f) customStrokeCount += 1
                    when (primitive.mode) {
                        HugeIconArchive.PaintMode.STROKE -> strokeCount += 1
                        HugeIconArchive.PaintMode.FILL -> fillCount += 1
                        HugeIconArchive.PaintMode.FILL_AND_STROKE -> fillAndStrokeCount += 1
                    }
                }
            }
        }
        assertEquals(EXPECTED_PRIMITIVE_COUNT, totalPrimitives)
        assertTrue(strokeCount > 0)
        assertTrue(fillCount > 0)
        assertTrue(customStrokeCount > 0)
        assertTrue(fillAndStrokeCount >= 0)
    }

    @Test
    fun lookupHandlesKnownFirstLastAndMissingNames() {
        val names = HugeIconCatalog.allNames()
        assertEquals(EXPECTED_ICON_COUNT, names.size)
        assertTrue(HugeIconCatalog.hasIcon(names.first()))
        assertTrue(HugeIconCatalog.hasIcon(names.last()))
        assertTrue(HugeIconCatalog.hasIcon("Home01Icon"))
        assertFalse(HugeIconCatalog.hasIcon(""))
        assertFalse(HugeIconCatalog.hasIcon("NonExistentIcon999"))
        assertFalse(HugeIconCatalog.hasIcon("icon:Home01Icon"))
        assertNotNull(HugeIconCatalog.rawPrimitives(names.first()))
        assertNotNull(HugeIconCatalog.rawPrimitives(names.last()))
        assertNull(HugeIconCatalog.rawPrimitives("DoesNotExist"))
    }

    @Test
    fun displayNameSplitsCamelAcronymsAndDigitsMatchingIos() {
        assertEquals("Home 01", HugeIconCatalog.displayName("Home01Icon"))
        assertEquals("AI Brain 02", HugeIconCatalog.displayName("AIBrain02Icon"))
        assertEquals("USB Connected 01", HugeIconCatalog.displayName("USBConnected01Icon"))
        assertEquals("Folder", HugeIconCatalog.displayName("FolderIcon"))
        assertEquals("Icon", HugeIconCatalog.displayName("Icon"))
        assertEquals("3 D View", HugeIconCatalog.displayName("3DViewIcon"))
    }

    @Test
    fun searchMatchesMultiWordQueriesCaseInsensitivelyAndReturnsAllOnBlank() {
        assertEquals(EXPECTED_ICON_COUNT, HugeIconCatalog.search("").size)
        assertEquals(EXPECTED_ICON_COUNT, HugeIconCatalog.search("   ").size)
        val homeResults = HugeIconCatalog.search("home 01")
        assertTrue("Expected Home01Icon in $homeResults", "Home01Icon" in homeResults)
        val arrowUp = HugeIconCatalog.search("ARROW up")
        assertTrue(arrowUp.isNotEmpty())
        assertTrue(
            arrowUp.all {
                val label = HugeIconCatalog.displayName(it).lowercase()
                label.contains("arrow") && label.contains("up")
            }
        )
        assertTrue(HugeIconCatalog.search("zzzyyyxxxnotanicon").isEmpty())
    }

    @Test
    fun concurrentLookupsAcrossChunksAreThreadSafe() {
        val names = HugeIconCatalog.allNames()
        val sampled = (0 until 64).map { idx -> names[(idx * 89) % names.size] }
        val pool = Executors.newFixedThreadPool(8)
        try {
            val tasks =
                (0 until 16).map { worker ->
                    Callable {
                        for (i in sampled.indices) {
                            val name = sampled[(i + worker) % sampled.size]
                            val primitives = HugeIconCatalog.rawPrimitives(name)
                            assertNotNull(primitives)
                            assertTrue(primitives!!.isNotEmpty())
                        }
                    }
                }
            for (future in pool.invokeAll(tasks)) {
                future.get()
            }
        } finally {
            pool.shutdownNow()
        }
    }

    @Test
    fun archiveRejectsMalformedHeadersAndCorruptPayloads() {
        assertThrows(HugeIconArchiveException.FileTooSmall::class.java) {
            HugeIconArchive(ByteArray(10))
        }

        val badMagic = archiveBytes.copyOf()
        badMagic[0] = 'X'.code.toByte()
        assertThrows(HugeIconArchiveException.InvalidMagic::class.java) {
            HugeIconArchive(badMagic)
        }

        val badReserved = archiveBytes.copyOf()
        ByteBuffer.wrap(badReserved, 20, 4).order(ByteOrder.LITTLE_ENDIAN).putInt(1)
        assertThrows(HugeIconArchiveException.InvalidHeader::class.java) {
            HugeIconArchive(badReserved)
        }

        val truncated = archiveBytes.copyOf(100)
        assertThrows(HugeIconArchiveException.TruncatedSection::class.java) {
            HugeIconArchive(truncated)
        }

        val badOffsets = archiveBytes.copyOf()
        ByteBuffer.wrap(badOffsets, 24, 4).order(ByteOrder.LITTLE_ENDIAN).putInt(7)
        assertThrows(HugeIconArchiveException.InvalidNameOffsets::class.java) {
            HugeIconArchive(badOffsets)
        }

        val corruptPayload = archiveBytes.copyOf()
        for (i in corruptPayload.size - 32 until corruptPayload.size) {
            corruptPayload[i] = (corruptPayload[i].toInt() xor 0xFF).toByte()
        }
        val corruptArchive = HugeIconArchive(corruptPayload)
        assertThrows(HugeIconArchiveException.DecompressionFailed::class.java) {
            corruptArchive.decompressChunk(corruptArchive.chunkCount - 1)
        }
    }

    private fun locateAsset(): File {
        val candidates =
            listOf(
                File("src/main/assets/hugeicons.bin"),
                File("app/src/main/assets/hugeicons.bin")
            )
        return candidates.firstOrNull { it.isFile }
            ?: error("Could not locate hugeicons.bin from ${File(".").absolutePath}")
    }

    private companion object {
        const val EXPECTED_ICON_COUNT = 5779
        const val EXPECTED_CHUNK_COUNT = 91
        const val EXPECTED_PRIMITIVE_COUNT = 19570
    }
}
