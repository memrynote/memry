import org.gradle.work.DisableCachingByDefault

plugins {
    alias(libs.plugins.android.library)
}

val coreAbis = listOf("arm64-v8a", "x86_64")

android {
    namespace = "com.memrynote.core"
    compileSdk { version = release(libs.versions.compileSdk.get().toInt()) }
    ndkVersion = libs.versions.ndk.get()

    defaultConfig {
        minSdk { version = release(libs.versions.minSdk.get().toInt()) }
        ndk { abiFilters += coreAbis }
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        consumerProguardFiles("consumer-rules.pro")
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_21
        targetCompatibility = JavaVersion.VERSION_21
    }

    sourceSets["androidTest"].assets.srcDir(rootProject.file("../../packages/contracts/test-vectors"))
}

kotlin {
    jvmToolchain(21)
}

dependencies {
    // The Maven JAR omits Android's libjnidispatch.so; the AAR bundles it per ABI.
    api("net.java.dev.jna:jna:${libs.versions.jna.get()}@aar")
    api(libs.coroutines)
    implementation(libs.androidx.annotation)
    androidTestImplementation(libs.androidx.test.runner)
    androidTestImplementation(libs.androidx.test.ext.junit)
    androidTestImplementation(libs.junit)
}

@DisableCachingByDefault(because = "Asserts local native inputs without generating files")
abstract class RequireMemryCoreInputs : DefaultTask() {
    @get:InputFiles
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val required: ConfigurableFileCollection

    @get:Input
    abstract val rebuild: Property<String>

    @TaskAction
    fun verify() {
        val missing = required.files.filterNot { it.isFile && it.length() > 0 }.sortedBy { it.path }
        if (missing.isNotEmpty()) {
            throw GradleException(
                "Missing or empty MemryCore native inputs:\n" +
                    missing.joinToString("\n") { "  ${it.path}" } +
                    "\nrun ${rebuild.get()}",
            )
        }
    }
}

val verifyMemryCoreJni = tasks.register<RequireMemryCoreInputs>("verifyMemryCoreJni") {
    required.from(coreAbis.map { layout.projectDirectory.file("src/main/jniLibs/$it/libmemry_core.so") })
    rebuild.set("crates/memry-core/build-android.sh")
}

// Compiling, lint and JVM unit tests do not need the native libraries; packaging does.
tasks.matching { it.name.startsWith("merge") && it.name.endsWith("JniLibFolders") }.configureEach {
    dependsOn(verifyMemryCoreJni)
}
