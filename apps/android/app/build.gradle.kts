import java.time.Duration
import org.gradle.api.tasks.testing.Test

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.ktlint)
    alias(libs.plugins.detekt)
}

android {
    namespace = "com.memrynote.app"
    compileSdk { version = release(libs.versions.compileSdk.get().toInt()) }
    ndkVersion = libs.versions.ndk.get()

    defaultConfig {
        applicationId = "com.memrynote.app"
        minSdk { version = release(libs.versions.minSdk.get().toInt()) }
        targetSdk { version = release(libs.versions.targetSdk.get().toInt()) }
        versionName = "0.1.0"
        versionCode = 1
        buildConfigField(
            "String",
            "MEMRY_GOOGLE_SERVER_CLIENT_ID",
            "\"218961876160-j77b1m4hi95giiei9c14s5021s5b9hah.apps.googleusercontent.com\""
        )
        ndk { abiFilters += listOf("arm64-v8a", "x86_64") }
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_21
        targetCompatibility = JavaVersion.VERSION_21
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    androidResources {
        generateLocaleConfig = true
        localeFilters +=
            listOf(
                "ar",
                "cs",
                "da",
                "de",
                "el",
                "en",
                "es",
                "fi",
                "b+fil",
                "fr",
                "iw",
                "hr",
                "hu",
                "in",
                "it",
                "ja",
                "ko",
                "ms",
                "nb",
                "nl",
                "pl",
                "pt",
                "ro",
                "ru",
                "sk",
                "sv",
                "th",
                "tr",
                "uk",
                "vi",
                "b+zh+Hans",
                "b+zh+Hant",
                "en-rXA",
                "ar-rXB"
            )
    }

    packaging {
        jniLibs {
            useLegacyPackaging = false
        }
    }

    signingConfigs.getByName("debug") {
        storeFile = rootProject.file("debug.keystore")
    }

    buildTypes {
        getByName("debug") {
            applicationIdSuffix = ".debug"
            buildConfigField("String", "MEMRY_SYNC_ENVIRONMENT", "\"staging\"")
            isPseudoLocalesEnabled = true
        }
        getByName("release") {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
            buildConfigField("String", "MEMRY_SYNC_ENVIRONMENT", "\"production\"")
        }
        create("staging") {
            initWith(getByName("release"))
            applicationIdSuffix = ".staging"
            signingConfig = signingConfigs.getByName("debug")
            matchingFallbacks += "release"
            buildConfigField("String", "MEMRY_SYNC_ENVIRONMENT", "\"staging\"")
        }
    }

    val versionPattern = Regex("""^\d+\.\d+\.\d+$""")
    val configuredVersion = defaultConfig.versionName.orEmpty()
    require(versionPattern.matches(configuredVersion)) {
        "versionName '$configuredVersion' must match major.minor.patch (chapter 11 §11.2)"
    }
    buildTypes.configureEach {
        require(versionNameSuffix == null) {
            "buildType '$name' must not set versionNameSuffix (chapter 11 §11.2)"
        }
    }

    sourceSets.getByName("staging").kotlin.directories.add("src/release/kotlin")
    sourceSets.getByName("androidTest").assets.directories.add(
        rootProject.file("../../packages/contracts/test-vectors").path
    )

    testBuildType = "debug"

    testOptions {
        execution = "ANDROIDX_TEST_ORCHESTRATOR"
        animationsDisabled = true
    }

    lint {
        warningsAsErrors = true
        abortOnError = true
        checkDependencies = true
        // Renovate owns dependency updates; version-availability checks make builds non-reproducible.
        // ChromeOsAbiSupport false-positives on :memry-core's `val coreAbis` (which includes x86_64).
        disable +=
            listOf(
                "AndroidGradlePluginVersion",
                "GradleDependency",
                "NewerVersionAvailable",
                "ChromeOsAbiSupport"
            )
    }
}

kotlin {
    jvmToolchain(21)
    compilerOptions {
        allWarningsAsErrors.set(true)
    }
}

ktlint {
    version.set(libs.versions.ktlint.get())
    android.set(true)
}

detekt {
    config.setFrom(rootProject.file("config/detekt/detekt.yml"))
    buildUponDefaultConfig = true
    source.setFrom(
        files(
            "src/main/kotlin",
            "src/debug/kotlin",
            "src/release/kotlin",
            "src/test/kotlin",
            "src/androidTest/kotlin"
        )
    )
}

// Type-resolved rules (UnsafeCallOnNullableType, ForbiddenMethodCall, ElseCaseInsteadOfExhaustiveWhen)
// require variant-scoped detekt tasks in addition to the syntax-only :app:detekt task.
tasks.named("detekt").configure {
    dependsOn("detektDebug", "detektRelease")
}

tasks.withType<Test>().configureEach {
    timeout.set(Duration.ofMinutes(10))
}

dependencies {
    implementation(project(":memry-core"))
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui.asProvider())
    implementation(libs.androidx.compose.ui.tooling.preview)
    debugImplementation(libs.androidx.compose.ui.tooling)
    debugImplementation(libs.androidx.compose.ui.test.manifest)
    implementation(libs.androidx.compose.material3)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.credentials)
    implementation(libs.androidx.credentials.play.services.auth)
    implementation(libs.androidx.emoji2)
    implementation(libs.googleid)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.lifecycle.process)
    implementation(libs.androidx.datastore.preferences)
    implementation(libs.androidx.navigation3.runtime)
    implementation(libs.androidx.navigation3.ui)
    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.kotlinx.serialization.core)
    implementation(libs.kotlinx.serialization.json)
    implementation(libs.okhttp)
    implementation(libs.androidx.camera.camera2)
    implementation(libs.androidx.camera.lifecycle)
    implementation(libs.androidx.camera.compose)
    implementation(libs.androidx.camera.mlkit.vision)
    implementation(libs.mlkit.barcode.scanning)
    implementation(libs.androidx.work.runtime.ktx)
    implementation(libs.sh.calvin.reorderable)

    testImplementation(libs.junit)
    testImplementation(libs.kotlinx.coroutines.test)
    testImplementation(libs.okhttp.mockwebserver)

    androidTestImplementation(platform(libs.androidx.compose.bom))
    androidTestImplementation(libs.androidx.test.runner)
    androidTestImplementation(libs.androidx.test.core)
    androidTestImplementation(libs.androidx.test.rules)
    androidTestImplementation(libs.androidx.test.ext.junit)
    // Compose ui-test pulls espresso-core 3.5.0, which crashes on API 37 (InputManager.getInstance removed).
    androidTestImplementation(libs.androidx.test.espresso.core)
    androidTestImplementation(libs.androidx.compose.ui.test.junit4)
    androidTestImplementation(libs.kotlinx.serialization.json)
    androidTestImplementation(libs.junit)
    androidTestImplementation(libs.okhttp.mockwebserver)
    androidTestImplementation(libs.okhttp.tls)
    androidTestImplementation(libs.zxing.core)
    androidTestUtil(libs.androidx.test.orchestrator)
}
