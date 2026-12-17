// Isolated #4554 first-launch preparation. Only debug is enabled in this draft.
plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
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
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        ndk { abiFilters += listOf("arm64-v8a", "x86_64") }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_21
        targetCompatibility = JavaVersion.VERSION_21
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    androidResources { localeFilters += listOf("en", "en-rXA", "ar-rXB") }
    packaging { jniLibs { useLegacyPackaging = false } }

    signingConfigs.getByName("debug") {
        storeFile = rootProject.file("debug.keystore")
    }

    buildTypes.getByName("debug") {
        applicationIdSuffix = ".debug"
        buildConfigField("String", "MEMRY_SYNC_ENVIRONMENT", "\"staging\"")
        isPseudoLocalesEnabled = true
    }

    testBuildType = "debug"
    lint {
        warningsAsErrors = true
        abortOnError = true
        checkDependencies = true
    }
}

androidComponents.beforeVariants(androidComponents.selector().all()) { builder ->
    if (builder.buildType != "debug") builder.enable = false
}

kotlin {
    jvmToolchain(21)
    compilerOptions { allWarningsAsErrors.set(true) }
}

dependencies {
    implementation(project(":memry-core"))
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui.asProvider())
    implementation(libs.androidx.compose.material3)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.navigation3.runtime)
    implementation(libs.androidx.navigation3.ui)
    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.kotlinx.serialization.core)

    testImplementation(libs.junit)
    testImplementation(libs.kotlinx.coroutines.test)

    androidTestImplementation(platform(libs.androidx.compose.bom))
    androidTestImplementation(libs.androidx.compose.ui.test.junit4)
    androidTestImplementation(libs.androidx.test.runner)
    androidTestImplementation(libs.androidx.test.core)
    androidTestImplementation(libs.androidx.test.ext.junit)
    debugImplementation(libs.androidx.compose.ui.test.manifest)
}
