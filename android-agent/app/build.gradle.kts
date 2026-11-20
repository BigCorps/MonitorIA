plugins { id("com.android.application"); id("org.jetbrains.kotlin.android") }
android {
    buildFeatures { buildConfig = true }
    namespace = "cam.monitoria.agent"
    compileSdk = 36
    defaultConfig {
        applicationId = "cam.monitoria.agent.privatepilot"
        minSdk = 33
        targetSdk = 35
        versionCode = 15
        versionName = "0.2.13-private"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }
    val signingPath = providers.environmentVariable("MONITORIA_ANDROID_SIGNING_STORE").orNull
    if (signingPath != null) signingConfigs.create("persistentPrivate") {
        storeFile = file(signingPath)
        storePassword = providers.environmentVariable("MONITORIA_ANDROID_STORE_PASSWORD").get()
        keyAlias = providers.environmentVariable("MONITORIA_ANDROID_KEY_ALIAS").get()
        keyPassword = providers.environmentVariable("MONITORIA_ANDROID_KEY_PASSWORD").get()
        enableV1Signing = false
        enableV2Signing = true
        enableV3Signing = true
    }
    buildTypes {
        release {
            isDebuggable = false
            isMinifyEnabled = false
            if (signingPath != null) signingConfig = signingConfigs.getByName("persistentPrivate")
        }
    }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    kotlinOptions { jvmTarget = "17" }
    testOptions { unitTests.isReturnDefaultValues = true }
    lint { abortOnError = true; checkReleaseBuilds = true }
    packaging { resources.excludes += "META-INF/versions/9/OSGI-INF/MANIFEST.MF" }
}
dependencies {
    implementation("androidx.media3:media3-exoplayer:1.11.1")
    implementation("androidx.media3:media3-exoplayer-rtsp:1.11.1")
    implementation("org.bouncycastle:bcprov-jdk18on:1.83")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20250517")
    testImplementation("com.squareup.okhttp3:mockwebserver:4.12.0")
    androidTestImplementation("androidx.test:runner:1.6.2")
    androidTestImplementation("androidx.test.ext:junit:1.2.1")
}

dependencyLocking { lockAllConfigurations() }
tasks.register("licenseInventory") {
    doLast {
        val artifacts = configurations.getByName("releaseRuntimeClasspath").resolvedConfiguration.resolvedArtifacts
        val output = layout.buildDirectory.file("reports/release-components.tsv").get().asFile
        output.parentFile.mkdirs()
        output.writeText(artifacts.sortedBy { it.moduleVersion.id.toString() }.joinToString("\n", postfix = "\n") {
            "${it.moduleVersion.id.group}\t${it.moduleVersion.id.name}\t${it.moduleVersion.id.version}\t${it.file.absolutePath}"
        })
    }
}
