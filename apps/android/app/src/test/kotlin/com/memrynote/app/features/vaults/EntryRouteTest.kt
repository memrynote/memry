package com.memrynote.app.features.vaults

import com.memrynote.app.app.EntryRoute
import com.memrynote.core.AuthState
import org.junit.Assert.assertEquals
import org.junit.Test

class EntryRouteTest {
    @Test
    fun everyAuthStateAndInputCombinationRoutesAsSpecified() {
        val nonSignedOutStates =
            listOf(
                AuthState.AwaitingOtp("user@example.com"),
                AuthState.AwaitingProviderToken("google"),
                AuthState.SetupPending,
                AuthState.SetupExpired,
                AuthState.Registered,
                AuthState.Refreshing,
                AuthState.SessionExpired,
                AuthState.Revoked
            )

        for (state in nonSignedOutStates) {
            for (welcomeSeen in listOf(false, true)) {
                for (wantsSignIn in listOf(false, true)) {
                    for (localId in listOf(null, "local-1")) {
                        assertEquals(
                            "state=$state welcomeSeen=$welcomeSeen wantsSignIn=$wantsSignIn localId=$localId",
                            EntryRoute.SignIn(canGoBack = false),
                            EntryRoute.decide(state, welcomeSeen, wantsSignIn, localId)
                        )
                    }
                }
            }
        }

        // SignedOut: wantsSignIn takes precedence over local vault and welcome state.
        for (welcomeSeen in listOf(false, true)) {
            for (localId in listOf(null, "local-1")) {
                assertEquals(
                    EntryRoute.SignIn(canGoBack = true),
                    EntryRoute.decide(AuthState.SignedOut, welcomeSeen, wantsSignIn = true, localVaultId = localId)
                )
            }
        }

        // SignedOut without wantsSignIn: local vault takes precedence over welcome/choice.
        for (welcomeSeen in listOf(false, true)) {
            assertEquals(
                EntryRoute.Local("local-1"),
                EntryRoute.decide(AuthState.SignedOut, welcomeSeen, wantsSignIn = false, localVaultId = "local-1")
            )
        }

        // SignedOut without wantsSignIn or local vault: choice iff welcomeSeen, else welcome.
        assertEquals(
            EntryRoute.Welcome,
            EntryRoute.decide(AuthState.SignedOut, welcomeSeen = false, wantsSignIn = false, localVaultId = null)
        )
        assertEquals(
            EntryRoute.Choice,
            EntryRoute.decide(AuthState.SignedOut, welcomeSeen = true, wantsSignIn = false, localVaultId = null)
        )
    }
}
