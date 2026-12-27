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
}
