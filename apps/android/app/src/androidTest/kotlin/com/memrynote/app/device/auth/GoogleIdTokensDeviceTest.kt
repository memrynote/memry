package com.memrynote.app.device.auth

import android.os.Bundle
import androidx.credentials.CustomCredential
import androidx.credentials.PasswordCredential
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import com.memrynote.app.seams.CredentialManagerGoogleSignIn
import com.memrynote.app.seams.FetchedGoogleCredential
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class GoogleIdTokensDeviceTest {
    @Test
    fun buildsRequestAndParsesRealAndroidCredentials() {
        val request =
            CredentialManagerGoogleSignIn.buildRequest(
                "218961876160-j77b1m4hi95giiei9c14s5021s5b9hah.apps.googleusercontent.com"
            )
        assertEquals(1, request.credentialOptions.size)

        val fakeJwt = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMjMifQ.sig"
        val built =
            GoogleIdTokenCredential.Builder()
                .setId("user@example.com")
                .setIdToken(fakeJwt)
                .build()
        assertEquals(GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL, built.type)
        assertEquals(
            FetchedGoogleCredential.IdToken(fakeJwt),
            CredentialManagerGoogleSignIn.parseCredential(built)
        )

        val emptyBundle =
            CustomCredential(GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL, Bundle())
        assertEquals(
            FetchedGoogleCredential.Unreadable,
            CredentialManagerGoogleSignIn.parseCredential(emptyBundle)
        )

        assertEquals(
            FetchedGoogleCredential.Unreadable,
            CredentialManagerGoogleSignIn.parseCredential(PasswordCredential("user", "pass"))
        )
        assertEquals(
            FetchedGoogleCredential.Unreadable,
            CredentialManagerGoogleSignIn.parseCredential(CustomCredential("com.example.OTHER", Bundle()))
        )
    }
}
