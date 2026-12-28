package com.memrynote.app.features.auth

import com.memrynote.app.core.ThisDevice
import com.memrynote.core.ApiException
import com.memrynote.core.DeviceFormFactor
import com.memrynote.core.DevicePlatform
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.fail
import org.junit.Test

class AuthCompositionTest {
    @Test
    fun mapsPhoneAndTabletFormFactorsWithNullVaultIdAndAndroidPlatform() {
        val phone =
            AuthComposition.device(
                versionName = "0.1.0",
                thisDevice = ThisDevice(isTablet = false),
                model = "Pixel 9",
                release = "15"
            )
        assertEquals("Pixel 9", phone.name)
        assertEquals(DevicePlatform.ANDROID, phone.platform)
        assertEquals(DeviceFormFactor.PHONE, phone.formFactor)
        assertEquals("15", phone.osVersion)
        assertEquals("0.1.0", phone.appVersion)
        assertNull(phone.vaultId)

        val tablet =
            AuthComposition.device(
                versionName = "1.2.3",
                thisDevice = ThisDevice(isTablet = true),
                model = "Pixel Tablet",
                release = "16"
            )
        assertEquals(DeviceFormFactor.TABLET, tablet.formFactor)
        assertNull(tablet.vaultId)
    }

    @Test
    fun fallsBackToAndroidWhenModelIsBlankAndCapsLengthAt255() {
        val blank =
            AuthComposition.device(
                versionName = "0.1.0",
                thisDevice = ThisDevice(isTablet = false),
                model = "   ",
                release = "15"
            )
        assertEquals("Android", blank.name)

        val longModel = "M".repeat(300)
        val capped =
            AuthComposition.device(
                versionName = "0.1.0",
                thisDevice = ThisDevice(isTablet = false),
                model = longModel,
                release = "15"
            )
        assertEquals(255, capped.name.length)
    }

    @Test
    fun rejectsMalformedOrSuffixedAppVersion() {
        for (bad in listOf("1.2.3-beta", "", "0.1")) {
            try {
                AuthComposition.device(
                    versionName = bad,
                    thisDevice = ThisDevice(isTablet = false),
                    model = "Pixel 9",
                    release = "15"
                )
                fail("expected InvalidClientIdentity for '$bad'")
            } catch (_: ApiException.InvalidClientIdentity) {
                // expected
            }
        }
    }
}
