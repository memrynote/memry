package com.memrynote.app.features.notes.portal

import com.memrynote.app.features.notes.portal.PortalAncestry.Refusal
import com.memrynote.app.features.notes.portal.PortalTarget.Blocks
import com.memrynote.app.features.notes.portal.PortalTarget.Note
import com.memrynote.app.features.notes.portal.PortalTarget.Search
import com.memrynote.core.InlineRun
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PortalFenceTest {
    @Test
    fun noteTargetWhenBlocksAreAbsentOrEmpty() {
        assertEquals(Note("n1"), PortalFence.read("""{"v":1,"note":"n1"}"""))
        assertEquals(Note("n1"), PortalFence.read("""{"v":1,"note":"n1","blocks":[]}"""))
    }

    @Test
    fun blocksTargetKeepsRootsInOrderAndReadsAbsentVAsOne() {
        val roots = Blocks("n1", listOf("sib1", "ch02"))
        assertEquals(roots, PortalFence.read("""{"note":"n1","blocks":["sib1","ch02"]}"""))
    }

    @Test
    fun openStateAndUnknownKeysDoNotChangeTheTarget() {
        val text = """{"note":"n1","blocks":["par1"],"open":{"par1":{"show":["ch02"]}},"layout":{"future":true}}"""
        assertEquals(Blocks("n1", listOf("par1")), PortalFence.read(text))
    }

    @Test
    fun rootsThatAreNotAnchorsAreDroppedAndRepeatsCollapse() {
        val text = """{"note":"n1","blocks":["par1","Bad","x","par1",1234,null]}"""
        assertEquals(Blocks("n1", listOf("par1")), PortalFence.read(text))
        assertEquals(Note("n1"), PortalFence.read("""{"note":"n1","blocks":["Bad"]}"""))
    }

    @Test
    fun oldHiddenAndBlockKeysAreIgnored() {
        assertEquals(Note("n1"), PortalFence.read("""{"note":"n1","block":"chl-7f2a","hidden":["b9x1"]}"""))
    }

    @Test
    fun noteTargetReadsItsHideList() {
        val text = """{"note":"n1","blocks":["Bad"],"hide":["par1","Bad",7,"par1","ch01"]}"""
        assertEquals(Note("n1", listOf("par1", "ch01")), PortalFence.read(text))
    }

    @Test
    fun hideDoesNotApplyToABlocksTarget() {
        val text = """{"note":"n1","blocks":["par1"],"hide":["ch01"]}"""
        assertEquals(Blocks("n1", listOf("par1")), PortalFence.read(text))
    }

    @Test
    fun hideDoesNotChangeCycleRefusal() {
        assertEquals(Refusal.CYCLE, PortalAncestry().withHost("host").refusal(Note("host", listOf("abcd"))))
    }

    @Test
    fun searchTargetNeedsTextOrTag() {
        val text = """{"search":{"text":"exam","tag":"bio","limit":50},"note":"n1"}"""
        assertEquals(Search("exam", "bio"), PortalFence.read(text))
        assertNull(PortalFence.read("""{"search":{"limit":5}}"""))
        assertNull(PortalFence.read("""{"search":{"text":" ","tag":42},"note":"n1"}"""))
    }

    @Test
    fun unreadableDefinitionsHaveNoTarget() {
        for (text in listOf("", "not json", "[]", """{"note":"  "}""", """{"note":true}""", """{"other":1}""")) {
            assertNull(PortalFence.read(text))
        }
    }

    @Test
    fun anchorGrammar() {
        for (valid in listOf("abcd", "a-b-1", "1".repeat(32))) assertTrue(PortalFence.isAnchor(valid))
        for (invalid in listOf("abc", "Abcd", "-abc", "a".repeat(33))) assertFalse(PortalFence.isAnchor(invalid))
    }

    @Test
    fun noteTargetLoopsAgainstAnyFrameOnThatNote() {
        val ancestry = PortalAncestry().withHost("host")
        assertEquals(Refusal.CYCLE, ancestry.refusal(Note("host")))
        assertNull(ancestry.refusal(Note("other")))
    }

    @Test
    fun blockOfTheHostNoteIsAllowedUntilItsWindowRepeats() {
        val host = PortalAncestry().withHost("host")
        val target = Blocks("host", listOf("abcd"))
        assertNull(host.refusal(target))
        assertEquals(Refusal.CYCLE, host.descending(target).withHost("host").refusal(target))
    }

    @Test
    fun blocksTargetLoopsOnlyWhenAWindowSharesARoot() {
        val inside = PortalAncestry().descending(Blocks("a", listOf("par1", "sib1")))
        assertEquals(Refusal.CYCLE, inside.refusal(Blocks("a", listOf("sib1", "zzzz"))))
        assertNull(inside.refusal(Blocks("a", listOf("other"))))
        assertNull(inside.refusal(Blocks("b", listOf("sib1"))))
        assertEquals(Refusal.CYCLE, inside.refusal(Note("a")))
        assertNull(PortalAncestry().descending(Note("a")).refusal(Blocks("a", listOf("par1"))))
    }

    @Test
    fun hostFrameIsNotRepeatedInsideItsOwnWindow() {
        val inside = PortalAncestry().descending(Note("a"))
        assertEquals(inside, inside.withHost("a"))
    }

    @Test
    fun windowsStopAtThreeLevels() {
        var ancestry = PortalAncestry().withHost("host")
        for (id in listOf("a", "b", "c")) {
            assertNull(ancestry.refusal(Note(id)))
            ancestry = ancestry.descending(Note(id))
        }
        assertEquals(Refusal.TOO_DEEP, ancestry.refusal(Note("d")))
        assertEquals(Refusal.CYCLE, ancestry.refusal(Note("a")))
    }

    @Test
    fun searchNeverDescendsOrRefuses() {
        val ancestry = PortalAncestry().withHost("host")
        val query = Search("x", null)
        assertEquals(ancestry, ancestry.descending(query))
        assertNull(ancestry.refusal(query))
    }

    private fun run(text: String) = InlineRun(text, emptyList(), emptyMap(), null)

    @Test
    fun trailingAnchorIsHidden() {
        for (text in listOf("Parent ^par1", "Parent\t^par1  ", "Parent\u00a0^par1\r\n")) {
            assertEquals(listOf(run("Parent")), strippedAnchor(listOf(run(text))))
        }
        assertTrue(strippedAnchor(listOf(run("^par1"))).isEmpty())
    }

    @Test
    fun anchorAcrossInlineRunsIsHiddenAndMarksKept() {
        val bold = run("Bold ").copy(marks = listOf("bold"))
        val link = InlineRun("𝄞tail ^ru", listOf("link"), mapOf("href" to "a"), "a")
        val runs = strippedAnchor(listOf(bold, link, run("n01")))
        assertEquals(listOf(bold, link.copy(text = "𝄞tail")), runs)
    }

    @Test
    fun midLineAndInWordCaretsAreText() {
        for (text in listOf("Mid ^mid1 more", "glue^glue1", "x ^abc", "x\u2003^par1", "x ^par1\u2003")) {
            assertEquals(listOf(run(text)), strippedAnchor(listOf(run(text))))
        }
    }
}
