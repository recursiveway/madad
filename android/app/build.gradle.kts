import org.jetbrains.kotlin.gradle.dsl.JvmTarget
import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
}

// The server the app starts with. Set madad.serverUrl and madad.serverPassword in local.properties, and rebuild.
val local = Properties()
    .apply { rootProject.file("local.properties").takeIf { it.exists() }?.inputStream()?.use(::load) }
val serverUrl: String = local.getProperty("madad.serverUrl", "http://localhost:3000")
val serverPassword: String = local.getProperty("madad.serverPassword", "")

android {
    namespace = "com.madad.app"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.madad.app"
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "0.1"
        buildConfigField("String", "SERVER_URL", "\"$serverUrl\"")
        buildConfigField("String", "SERVER_PASSWORD", "\"$serverPassword\"")
    }

    buildTypes {
        // The app for real use, with the hosted server. phone.sh does not touch madad.release.serverUrl.
        release {
            buildConfigField("String", "SERVER_URL", "\"${local.getProperty("madad.release.serverUrl", serverUrl)}\"")
            // Anyone can read what is inside an app, so the password is typed in setup instead.
            buildConfigField("String", "SERVER_PASSWORD", "\"\"")
            // The same key as the debug app, so that either one installs over the other and keeps the family list.
            // An app store needs a key of its own.
            signingConfig = signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
    }
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity.compose)
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.material3)
    implementation(libs.coroutines.android)
    implementation(libs.okhttp)
    implementation(libs.camera.camera2)
    implementation(libs.camera.view)
    testImplementation(libs.junit)
}
