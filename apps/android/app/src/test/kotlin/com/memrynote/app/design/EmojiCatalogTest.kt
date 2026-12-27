package com.memrynote.app.design

import java.io.File
import java.security.MessageDigest
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class EmojiCatalogTest {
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
}
