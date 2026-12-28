package com.memrynote.app.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertSame
import org.junit.Assert.assertThrows
import org.junit.Test

class ScreenStoresTest {
    private class TrackedStore : AutoCloseable {
        var closeCount: Int = 0
            private set

        override fun close() {
            closeCount += 1
        }
    }

    @Test
    fun reusesStoreForSameOwnerAndKeyAndSeparatesOwners() {
        val stores = ScreenStores()
        val ownerA = Any()
        val ownerB = Any()
        var creations = 0

        val first = stores.get(ownerA, "note:1") {
            creations += 1
            TrackedStore()
        }
        val second = stores.get(ownerA, "note:1") {
            creations += 1
            TrackedStore()
        }
        val otherOwner = stores.get(ownerB, "note:1") {
            creations += 1
            TrackedStore()
        }

        assertSame(first, second)
        assertNotSame(first, otherOwner)
        assertEquals(2, creations)
    }

    @Test
    fun releaseClosesOnlyThatOwnersStoresAndAllowsRecreating() {
        val stores = ScreenStores()
        val ownerA = Any()
        val ownerB = Any()

        val storeA = stores.get(ownerA, "note:1") { TrackedStore() }
        val storeB = stores.get(ownerB, "note:1") { TrackedStore() }

        stores.release(ownerA)

        assertEquals(1, storeA.closeCount)
        assertEquals(0, storeB.closeCount)

        val recreated = stores.get(ownerA, "note:1") { TrackedStore() }
        assertNotSame(storeA, recreated)
        assertEquals(0, recreated.closeCount)
    }

    @Test
    fun releaseOfUnknownOwnerIsANoOp() {
        val stores = ScreenStores()
        val owner = Any()
        val held = stores.get(owner, "search") { TrackedStore() }

        stores.release(Any())

        assertEquals(0, held.closeCount)
    }

    @Test
    fun closeClosesAllStoresAndRejectsSubsequentGets() {
        val stores = ScreenStores()
        val storeA = stores.get(Any(), "note:1") { TrackedStore() }
        val storeB = stores.get(Any(), "note:2") { TrackedStore() }

        stores.close()

        assertEquals(1, storeA.closeCount)
        assertEquals(1, storeB.closeCount)

        val error =
            assertThrows(IllegalStateException::class.java) {
                stores.get(Any(), "note:3") { TrackedStore() }
            }
        assertEquals("screen stores closed", error.message)
    }
}
