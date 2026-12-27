package com.memrynote.app.seams

import com.memrynote.app.BuildConfig
import com.memrynote.core.ApiException
import com.memrynote.core.DevicePlatform
import org.junit.Assert.assertEquals
import org.junit.Assert.fail
import org.junit.Test

class ClientIdentityTest {
    @Test
    fun acceptsPlainSemverAndBuildConfigVersion() {
        assertEquals("android", ClientIdentity.CLIENT_PLATFORM)
        assertEquals(DevicePlatform.ANDROID, ClientIdentity.devicePlatform)
        assertEquals("1.2.3", ClientIdentity.appVersion("1.2.3"))
        assertEquals(BuildConfig.VERSION_NAME, ClientIdentity.appVersion())
    }

    @Test
    fun rejectsMalformedOrSuffixedVersions() {
        for (invalid in listOf("1.2", "1.2.3-debug", "1.2.3+4", "")) {
            try {
                ClientIdentity.appVersion(invalid)
                fail("expected InvalidClientIdentity for '$invalid'")
            } catch (e: ApiException.InvalidClientIdentity) {
                assertEquals("the build carries no usable version name", e.what)
            }
        }
    }
}
