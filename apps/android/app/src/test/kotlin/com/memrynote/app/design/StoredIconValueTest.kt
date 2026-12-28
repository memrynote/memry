package com.memrynote.app.design

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class StoredIconValueTest {
    @Test
    fun emojiDetectsNonAsciiValuesAndRejectsAsciiNames() {
        assertEquals("\uD83C\uDF31", StoredIconValue.emoji("\uD83C\uDF31"))
        assertEquals("\u2764\uFE0F", StoredIconValue.emoji("\u2764\uFE0F"))
        assertNull(StoredIconValue.emoji(null))
        assertNull(StoredIconValue.emoji(""))
        assertNull(StoredIconValue.emoji("Folder"))
        assertNull(StoredIconValue.emoji("icon:Home"))
        assertNull(StoredIconValue.emoji("custom:abc"))
        assertNull(StoredIconValue.emoji("\u0000\u007F"))
        assertEquals("\u0080", StoredIconValue.emoji("\u0080"))
        assertEquals("abc\uD83C\uDF31", StoredIconValue.emoji("abc\uD83C\uDF31"))
        assertEquals("\u2605", StoredIconValue.emoji("\u2605"))
        val familyZwj = "\uD83D\uDC68\u200D\uD83D\uDC69\u200D\uD83D\uDC67\u200D\uD83D\uDC66"
        assertEquals(familyZwj, StoredIconValue.emoji(familyZwj))
    }

    @Test
    fun isCustomMatchesCustomPrefixOnly() {
        assertTrue(StoredIconValue.isCustom("custom:avatar-1"))
        assertTrue(StoredIconValue.isCustom("custom:"))
        assertFalse(StoredIconValue.isCustom(null))
        assertFalse(StoredIconValue.isCustom(""))
        assertFalse(StoredIconValue.isCustom("Folder"))
        assertFalse(StoredIconValue.isCustom("\uD83C\uDF31"))
    }

    @Test
    fun storedIconKindParsesEmojiKnownHugeIconCustomAndFallsBackToNone() {
        val known = setOf("Home01Icon", "Folder01Icon")
        assertEquals(
            StoredIconKind.Emoji("\uD83C\uDF31"),
            StoredIconKind.parse("\uD83C\uDF31") { it in known }
        )
        assertEquals(
            StoredIconKind.HugeIcon("Home01Icon"),
            StoredIconKind.parse("icon:Home01Icon") { it in known }
        )
        assertEquals(
            StoredIconKind.None,
            StoredIconKind.parse("icon:UnknownIcon") { it in known }
        )
        assertEquals(
            StoredIconKind.None,
            StoredIconKind.parse("icon:") { it in known }
        )
        assertEquals(
            StoredIconKind.Custom("badge-1"),
            StoredIconKind.parse("custom:badge-1") { it in known }
        )
        assertEquals(
            StoredIconKind.None,
            StoredIconKind.parse("custom:") { it in known }
        )
        assertEquals(
            StoredIconKind.None,
            StoredIconKind.parse("Folder") { it in known }
        )
        assertEquals(
            StoredIconKind.None,
            StoredIconKind.parse(null) { it in known }
        )

        assertEquals("Home 01", StoredIconKind.HugeIcon("Home01Icon").accessibilityLabel)
        assertEquals("\uD83C\uDF31", StoredIconKind.Emoji("\uD83C\uDF31").accessibilityLabel)
        assertNull(StoredIconKind.Custom("x").accessibilityLabel)
        assertNull(StoredIconKind.None.accessibilityLabel)
    }

    @Test
    fun savedTextFieldIconPreservesUntouchedDesktopIconByteForByte() {
        assertEquals("icon:Home01Icon", StoredIconValue.savedTextFieldIcon("icon:Home01Icon", ""))
        assertEquals("custom:abc", StoredIconValue.savedTextFieldIcon("custom:abc", ""))
        assertEquals("Folder", StoredIconValue.savedTextFieldIcon("Folder", ""))
        assertEquals("\uD83D\uDD25", StoredIconValue.savedTextFieldIcon("icon:Home01Icon", "\uD83D\uDD25"))
        assertNull(StoredIconValue.savedTextFieldIcon("\uD83D\uDD25", ""))
        assertEquals("\uD83D\uDD25", StoredIconValue.savedTextFieldIcon("\uD83D\uDD25", "\uD83D\uDD25"))
    }
}
