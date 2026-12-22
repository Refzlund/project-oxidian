import java.util.Properties
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    // Jetpack Glance (the home-screen widgets) is written as Compose.
    id("org.jetbrains.kotlin.plugin.compose")
    id("rust")
}

val tauriProperties = Properties().apply {
    val propFile = file("tauri.properties")
    if (propFile.exists()) {
        propFile.inputStream().use { load(it) }
    }
}

/**
 * A build setting from a Gradle property (`-POXIDIAN_X=…` or gradle.properties) or, failing that, the
 * environment. CI passes secrets as environment variables; a developer can keep them in
 * ~/.gradle/gradle.properties. Never committed.
 */
fun setting(name: String): String? =
    providers.gradleProperty(name).orNull?.takeIf { it.isNotBlank() }
        ?: providers.environmentVariable(name).orNull?.takeIf { it.isNotBlank() }

/** A Java string literal for a BuildConfig field (quotes and backslashes escaped). */
fun quoted(value: String?): String = "\"" + (value ?: "").replace("\\", "\\\\").replace("\"", "\\\"") + "\""

// `play` (Google Play, paid, no donate link) or `direct` (the free APK). A BuildConfig field rather than a
// product flavour: the Rust plugin already owns the only flavour dimension (`abi`), and Tauri's CLI runs
// tasks by their `universal…` names, which a second dimension would rename.
val flavorName = (setting("OXIDIAN_FLAVOR") ?: "direct").also {
    require(it == "play" || it == "direct") { "OXIDIAN_FLAVOR must be 'play' or 'direct', not '$it'" }
}

android {
    compileSdk = 37
    namespace = "com.uidini.oxidian.companion"
    defaultConfig {
        manifestPlaceholders["usesCleartextTraffic"] = "false"
        applicationId = "com.uidini.oxidian.companion"
        // java.time (the calendar engine) needs 26.
        minSdk = 26
        targetSdk = 37
        versionCode = tauriProperties.getProperty("tauri.android.versionCode", "1").toInt()
        versionName = tauriProperties.getProperty("tauri.android.versionName", "1.0")

        buildConfigField("String", "FLAVOR_NAME", quoted(flavorName))
        // Which launcher entry the manifest enables (AndroidManifest.xml's two aliases): the look the build starts
        // with, as LauncherIcon.wantsGold has it when nothing was switched. The paid Play build is gold from the
        // install on, so it never has to disable the entry Play put on the home screen (which would remove that icon).
        manifestPlaceholders["purpleIconEnabled"] = (flavorName == "direct").toString()
        manifestPlaceholders["goldIconEnabled"] = (flavorName == "play").toString()
        // The free APK updates itself from this public repository's GitHub releases (update/Updater.kt).
        val updateRepo = if (flavorName == "direct") setting("OXIDIAN_UPDATE_REPO") ?: "Refzlund/oxidian-companion" else ""
        buildConfigField("String", "UPDATE_REPO", quoted(updateRepo))
        // Also written into the free APK's manifest, so scripts/release-apk.ts can refuse to publish an APK
        // that checks another repository than the one it is published to (aapt2 can't read BuildConfig).
        manifestPlaceholders["updateRepo"] = updateRepo
        buildConfigField("String", "UPDATE_API", quoted("https://api.github.com"))
        buildConfigField("String", "UPDATE_DOWNLOADS", quoted("https://github.com"))
        // Firebase is configured from these instead of google-services.json, so the repository holds no
        // project config; all four empty means this build has no push and relies on the 15-minute refresh.
        buildConfigField("String", "FCM_PROJECT_ID", quoted(setting("OXIDIAN_FCM_PROJECT_ID")))
        buildConfigField("String", "FCM_APP_ID", quoted(setting("OXIDIAN_FCM_APP_ID")))
        buildConfigField("String", "FCM_API_KEY", quoted(setting("OXIDIAN_FCM_API_KEY")))
        buildConfigField("String", "FCM_SENDER_ID", quoted(setting("OXIDIAN_FCM_SENDER_ID")))
    }
    val keystore = setting("OXIDIAN_KEYSTORE")
    signingConfigs {
        if (keystore != null) {
            create("release") {
                storeFile = file(keystore)
                storePassword = setting("OXIDIAN_KEYSTORE_PASSWORD")
                keyAlias = setting("OXIDIAN_KEY_ALIAS") ?: "oxidian"
                // A PKCS12 keystore (keytool's default) has one password for the file and the key inside it,
                // so the key's is only needed for an older JKS keystore that gave the key its own.
                keyPassword = setting("OXIDIAN_KEY_PASSWORD") ?: setting("OXIDIAN_KEYSTORE_PASSWORD")
            }
        }
    }
    buildTypes {
        getByName("debug") {
            applicationIdSuffix = ".debug"
            // Test builds only: a stand-in for GitHub, to try the updater without publishing. A release build
            // always uses GitHub itself, whatever is set.
            setting("OXIDIAN_UPDATE_API")?.let { buildConfigField("String", "UPDATE_API", quoted(it)) }
            setting("OXIDIAN_UPDATE_DOWNLOADS")?.let { buildConfigField("String", "UPDATE_DOWNLOADS", quoted(it)) }
            manifestPlaceholders["usesCleartextTraffic"] = "true"
            isDebuggable = true
            isJniDebuggable = true
            isMinifyEnabled = false
            packaging {
                jniLibs.keepDebugSymbols.add("*/arm64-v8a/*.so")
                jniLibs.keepDebugSymbols.add("*/armeabi-v7a/*.so")
                jniLibs.keepDebugSymbols.add("*/x86/*.so")
                jniLibs.keepDebugSymbols.add("*/x86_64/*.so")
            }
        }
        getByName("release") {
            if (keystore != null) signingConfig = signingConfigs.getByName("release")
            optimization {
               enable = true
            }
            proguardFiles(
                *fileTree(".") {
                  include("**/*.pro")
                  exclude("build/**")
                }.files.toTypedArray()
            )
        }
    }
    compileOptions {
        // Glance, WorkManager and Firebase ship inline functions compiled for 11+; 1.8 can't inline them.
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures {
        buildConfig = true
    }
    // The free APK's updater needs "install unknown apps" (REQUEST_INSTALL_PACKAGES). Google Play restricts
    // that permission, so only the direct build's manifest asks for it: merged in through the build types,
    // since the flavour is a BuildConfig field rather than a product flavour (see flavorName).
    if (flavorName == "direct") {
        sourceSets.getByName("debug").manifest.srcFile("src/direct/AndroidManifest.xml")
        sourceSets.getByName("release").manifest.srcFile("src/direct/AndroidManifest.xml")
    }
    // The build's own updater (update/StoreUpdates.kt): one `FlavorUpdates`, from src/direct/java (GitHub releases)
    // or src/play/java (Google Play's In-App Updates), so the free APK never carries the Play library.
    sourceSets.getByName("main").java.srcDir("src/$flavorName/java")
    testOptions {
        unitTests.isReturnDefaultValues = false
    }
}

// A release of the free APK must have push. Without the four Firebase settings it still builds, silently
// without push, and nothing after the build can tell (aapt2 can't read BuildConfig): 0.1.0 shipped that way.
// So a release build of it stops instead. Test builds and the JVM unit tests still run without them.
val missingPushSettings = listOf("OXIDIAN_FCM_PROJECT_ID", "OXIDIAN_FCM_APP_ID", "OXIDIAN_FCM_API_KEY", "OXIDIAN_FCM_SENDER_ID")
    .filter { setting(it) == null }
val checkReleasePush = tasks.register("checkReleasePush") {
    description = "Stops a release of the free APK that would have no push (an OXIDIAN_FCM_* setting is missing)."
    // Worked out here, so the action holds only this list: the configuration cache can't keep the script.
    val missing = if (flavorName == "direct") missingPushSettings else emptyList()
    doLast {
        if (missing.isNotEmpty()) {
            throw GradleException(
                "A release of the free APK needs push: set ${missing.joinToString()} (Companion App (setup), section 4). " +
                    "Without them the app has no push and only refreshes every 15 minutes."
            )
        }
    }
}
// Each release variant's first task, so the build stops before anything is compiled.
tasks.configureEach {
    if (name.startsWith("pre") && name.endsWith("ReleaseBuild")) dependsOn(checkReleasePush)
}

kotlin {
    compilerOptions {
        jvmTarget = JvmTarget.JVM_17
    }
}

rust {
    rootDirRel = "../../../"
}

dependencies {
    implementation(project(":calendar"))
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("androidx.core:core-ktx:1.17.0")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.lifecycle:lifecycle-process:2.10.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    // `await()` on Firebase's Tasks.
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-play-services:1.10.2")
    implementation("androidx.work:work-runtime-ktx:2.11.2")
    // "Confirm it's you" before installing the vault or making a join link (core/IdentityCheck.kt).
    implementation("androidx.biometric:biometric:1.1.0")
    implementation("androidx.glance:glance-appwidget:1.2.0")
    implementation("androidx.glance:glance-material3:1.2.0")
    implementation("com.google.firebase:firebase-messaging:25.1.3")
    // GoogleApiAvailability: whether the phone has Play services (pushes need them).
    implementation("com.google.android.gms:play-services-base:18.11.1")
    // Ed25519 for the device key (Android's own providers only have it from API 33, and not on every phone).
    implementation("org.bouncycastle:bcprov-jdk18on:1.87")
    // Google Play's In-App Updates, for the Play build only (src/play/java/…/update/FlavorUpdates.kt).
    if (flavorName == "play") implementation("com.google.android.play:app-update:2.1.0")
    // Tauri's plugin API (JSObject, Invoke, Plugin); the generated tauri.build.gradle.kts adds it as well.
    implementation(project(":tauri-android"))

    testImplementation("junit:junit:4.13.2")
    // Android's org.json is a stub in JVM unit tests; the real one is put first on the test classpath.
    testImplementation("org.json:json:20250517")
    androidTestImplementation("androidx.test.ext:junit:1.1.4")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.5.0")
}

apply(from = file("tauri.build.gradle.kts"))
