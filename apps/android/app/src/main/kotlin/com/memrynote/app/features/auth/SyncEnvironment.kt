package com.memrynote.app.features.auth

enum class SyncEnvironment(val wireName: String, val baseUrl: String) {
    STAGING("staging", "https://sync-staging.memrynote.com"),
    PRODUCTION("production", "https://sync.memrynote.com"),
    LOCAL("local", "http://10.0.2.2:8787");

    companion object {
        fun fromWireName(name: String): SyncEnvironment? = entries.firstOrNull { it.wireName == name }
    }
}

enum class SyncEnvironmentFault {
    UNRECOGNISED_NAME,
    PRODUCTION_NOT_SELECTABLE,
    NOT_CONFIGURED
}

sealed interface SyncEnvironmentChoice {
    data class Resolved(val env: SyncEnvironment) : SyncEnvironmentChoice

    data class Misconfigured(val fault: SyncEnvironmentFault) : SyncEnvironmentChoice
}

object SyncEnvironmentResolver {
    fun resolve(configuredName: String?, override: String?, isDebugBuild: Boolean): SyncEnvironmentChoice = when {
        override != null -> resolveOverride(override)

        configuredName.isNullOrBlank() ->
            if (isDebugBuild) {
                SyncEnvironmentChoice.Resolved(SyncEnvironment.STAGING)
            } else {
                SyncEnvironmentChoice.Misconfigured(SyncEnvironmentFault.NOT_CONFIGURED)
            }

        else -> resolveConfigured(configuredName, isDebugBuild)
    }

    private fun resolveOverride(override: String): SyncEnvironmentChoice {
        val named = SyncEnvironment.fromWireName(override)
        return when (named) {
            null -> SyncEnvironmentChoice.Misconfigured(SyncEnvironmentFault.UNRECOGNISED_NAME)

            SyncEnvironment.PRODUCTION ->
                SyncEnvironmentChoice.Misconfigured(SyncEnvironmentFault.PRODUCTION_NOT_SELECTABLE)

            SyncEnvironment.STAGING, SyncEnvironment.LOCAL -> SyncEnvironmentChoice.Resolved(named)
        }
    }

    private fun resolveConfigured(configuredName: String, isDebugBuild: Boolean): SyncEnvironmentChoice {
        val named = SyncEnvironment.fromWireName(configuredName)
        return when {
            named == null -> SyncEnvironmentChoice.Misconfigured(SyncEnvironmentFault.UNRECOGNISED_NAME)

            named == SyncEnvironment.PRODUCTION && isDebugBuild ->
                SyncEnvironmentChoice.Misconfigured(SyncEnvironmentFault.PRODUCTION_NOT_SELECTABLE)

            else -> SyncEnvironmentChoice.Resolved(named)
        }
    }
}
