package com.memrynote.app.seams

import com.memrynote.app.BuildConfig
import com.memrynote.core.ApiException
import com.memrynote.core.DevicePlatform

object ClientIdentity {
    const val CLIENT_PLATFORM = "android"
    val devicePlatform: DevicePlatform = DevicePlatform.ANDROID

    private val VERSION_PATTERN = Regex("""^\d+\.\d+\.\d+$""")

    fun appVersion(versionName: String = BuildConfig.VERSION_NAME): String {
        if (!VERSION_PATTERN.matches(versionName)) {
            throw ApiException.InvalidClientIdentity("the build carries no usable version name")
        }
        return versionName
    }
}
