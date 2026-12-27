package com.memrynote.app.features.auth

import org.junit.Assert.assertEquals
import org.junit.Test

class SyncEnvironmentResolverTest {
    @Test
    fun resolvesConfiguredValuesForDebugAndReleaseBuilds() {
        assertEquals(
            SyncEnvironmentChoice.Resolved(SyncEnvironment.STAGING),
            SyncEnvironmentResolver.resolve("staging", override = null, isDebugBuild = true)
        )
        assertEquals(
            SyncEnvironmentChoice.Resolved(SyncEnvironment.LOCAL),
            SyncEnvironmentResolver.resolve("local", override = null, isDebugBuild = true)
        )
        assertEquals(
            SyncEnvironmentChoice.Resolved(SyncEnvironment.STAGING),
            SyncEnvironmentResolver.resolve("staging", override = null, isDebugBuild = false)
        )
        assertEquals(
            SyncEnvironmentChoice.Resolved(SyncEnvironment.PRODUCTION),
            SyncEnvironmentResolver.resolve("production", override = null, isDebugBuild = false)
        )
    }

    @Test
    fun handlesMissingBlankAndUnknownConfiguredValues() {
        assertEquals(
            SyncEnvironmentChoice.Resolved(SyncEnvironment.STAGING),
            SyncEnvironmentResolver.resolve(null, override = null, isDebugBuild = true)
        )
        assertEquals(
            SyncEnvironmentChoice.Resolved(SyncEnvironment.STAGING),
            SyncEnvironmentResolver.resolve("   ", override = null, isDebugBuild = true)
        )
        assertEquals(
            SyncEnvironmentChoice.Misconfigured(SyncEnvironmentFault.NOT_CONFIGURED),
            SyncEnvironmentResolver.resolve(null, override = null, isDebugBuild = false)
        )
        assertEquals(
            SyncEnvironmentChoice.Misconfigured(SyncEnvironmentFault.NOT_CONFIGURED),
            SyncEnvironmentResolver.resolve("", override = null, isDebugBuild = false)
        )
        assertEquals(
            SyncEnvironmentChoice.Misconfigured(SyncEnvironmentFault.UNRECOGNISED_NAME),
            SyncEnvironmentResolver.resolve("qa", override = null, isDebugBuild = true)
        )
        assertEquals(
            SyncEnvironmentChoice.Misconfigured(SyncEnvironmentFault.UNRECOGNISED_NAME),
            SyncEnvironmentResolver.resolve("qa", override = null, isDebugBuild = false)
        )
    }

    @Test
    fun refusesProductionOnDebugBuildAndOnAnyOverride() {
        assertEquals(
            SyncEnvironmentChoice.Misconfigured(SyncEnvironmentFault.PRODUCTION_NOT_SELECTABLE),
            SyncEnvironmentResolver.resolve("production", override = null, isDebugBuild = true)
        )
        assertEquals(
            SyncEnvironmentChoice.Misconfigured(SyncEnvironmentFault.PRODUCTION_NOT_SELECTABLE),
            SyncEnvironmentResolver.resolve("staging", override = "production", isDebugBuild = true)
        )
        assertEquals(
            SyncEnvironmentChoice.Misconfigured(SyncEnvironmentFault.PRODUCTION_NOT_SELECTABLE),
            SyncEnvironmentResolver.resolve("production", override = "production", isDebugBuild = false)
        )
    }

    @Test
    fun overrideWinsOverConfiguredNameAndRejectsUnknownOrBlank() {
        assertEquals(
            SyncEnvironmentChoice.Resolved(SyncEnvironment.LOCAL),
            SyncEnvironmentResolver.resolve("staging", override = "local", isDebugBuild = true)
        )
        assertEquals(
            SyncEnvironmentChoice.Resolved(SyncEnvironment.STAGING),
            SyncEnvironmentResolver.resolve("production", override = "staging", isDebugBuild = false)
        )
        assertEquals(
            SyncEnvironmentChoice.Misconfigured(SyncEnvironmentFault.UNRECOGNISED_NAME),
            SyncEnvironmentResolver.resolve("staging", override = "unknown", isDebugBuild = true)
        )
        assertEquals(
            SyncEnvironmentChoice.Misconfigured(SyncEnvironmentFault.UNRECOGNISED_NAME),
            SyncEnvironmentResolver.resolve("staging", override = "", isDebugBuild = true)
        )
    }

    @Test
    fun baseUrlsHaveNoTrailingSlashAndLocalTargetsEmulatorHost() {
        assertEquals("https://sync-staging.memrynote.com", SyncEnvironment.STAGING.baseUrl)
        assertEquals("https://sync.memrynote.com", SyncEnvironment.PRODUCTION.baseUrl)
        assertEquals("http://10.0.2.2:8787", SyncEnvironment.LOCAL.baseUrl)
    }
}
