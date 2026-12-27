package com.memrynote.app.app.shell

import kotlinx.serialization.Serializable
import kotlinx.serialization.modules.SerializersModule
import kotlinx.serialization.modules.plus
import kotlinx.serialization.modules.polymorphic
import kotlinx.serialization.modules.subclass
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ShellRoutesTest {
    @Serializable
    private data class FutureRoute(val id: String) : ShellRoute

    @Test
    fun encodesAndDecodesRegisteredPageRootRoutes() {
        val stack = VaultTab.SHELL_PAGES.map { PageRoot(it) }
        val encoded = ShellRoutes.encodeStack(stack)
        assertEquals(stack, ShellRoutes.decodeStack(encoded))
    }

    @Test
    fun stackContainingUnknownRouteClassDecodesAsUnreadable() {
        val futureModule =
            ShellRoutes.module +
                SerializersModule {
                    polymorphic(ShellRoute::class) {
                        subclass(FutureRoute::class)
                    }
                }
        val futureJson = ShellRoutes.jsonWith(futureModule)
        val encoded = ShellRoutes.encodeStack(listOf(PageRoot(VaultTab.NOTES), FutureRoute("f-1")), json = futureJson)

        assertNull(ShellRoutes.decodeStack(encoded))
        assertNull(ShellRoutes.decodeStack("[]"))
        assertNull(ShellRoutes.decodeStack("not-json"))
    }
}
