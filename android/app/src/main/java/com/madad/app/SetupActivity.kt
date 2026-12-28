package com.madad.app

import android.Manifest
import android.accessibilityservice.AccessibilityServiceInfo
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.os.PowerManager
import android.provider.ContactsContract.CommonDataKinds.Phone
import android.provider.Settings.ACTION_ACCESSIBILITY_SETTINGS
import android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS
import android.view.accessibility.AccessibilityManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts.RequestMultiplePermissions
import androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color

/** Where a family member sets Madad up, once. It is in English because the grandparent never sees it. */
class SetupActivity : ComponentActivity() {
    private var micAllowed by mutableStateOf(false)
    private var cameraAllowed by mutableStateOf(false)
    private var contactsAllowed by mutableStateOf(false)
    private var buttonOn by mutableStateOf(false)
    private var batteryFree by mutableStateOf(false)
    private var refused = false
    private var onPicked: (Person) -> Unit = {}

    private val askForPermissions = registerForActivityResult(RequestMultiplePermissions()) { answers ->
        refused = answers.containsValue(false)
        lookAtPermissions()
    }

    /** Android lets us read only the one number that was picked, so this works without the permission for the contacts. */
    private val contactPicker = registerForActivityResult(StartActivityForResult()) { result ->
        val picked = result.data?.data ?: return@registerForActivityResult
        contentResolver.query(picked, arrayOf(Phone.DISPLAY_NAME, Phone.NUMBER), null, null, null)?.use {
            if (it.moveToFirst()) onPicked(Person(it.getString(0).orEmpty(), it.getString(1).orEmpty()))
        }
    }

    private fun pickContact(use: (Person) -> Unit) {
        onPicked = use
        contactPicker.launch(Intent(Intent.ACTION_PICK, Phone.CONTENT_URI))
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val settings = Settings(this)
        setContent {
            MaterialTheme(colorScheme = if (isSystemInDarkTheme()) DARK else LIGHT) {
                Surface(Modifier.fillMaxSize()) {
                    SetupScreen(
                        settings = settings,
                        micAllowed = micAllowed,
                        cameraAllowed = cameraAllowed,
                        contactsAllowed = contactsAllowed,
                        buttonOn = buttonOn,
                        batteryFree = batteryFree,
                        onAllow = ::allow,
                        onPickContact = ::pickContact,
                        onOpenAccessibility = { startActivity(Intent(ACTION_ACCESSIBILITY_SETTINGS)) },
                        onOpenAppSettings = ::openAppSettings,
                    )
                }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        lookAtPermissions()
        buttonOn = getSystemService(AccessibilityManager::class.java)
            .getEnabledAccessibilityServiceList(AccessibilityServiceInfo.FEEDBACK_ALL_MASK)
            .any { it.resolveInfo.serviceInfo.packageName == packageName }
        batteryFree = getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(packageName)
    }

    private fun isAllowed(permission: String) = checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

    private fun lookAtPermissions() {
        micAllowed = isAllowed(Manifest.permission.RECORD_AUDIO)
        cameraAllowed = isAllowed(Manifest.permission.CAMERA)
        contactsAllowed = isAllowed(Manifest.permission.READ_CONTACTS)
    }

    private fun allow() {
        val missing = listOf(Manifest.permission.RECORD_AUDIO, Manifest.permission.CAMERA, Manifest.permission.READ_CONTACTS)
            .filterNot(::isAllowed)
        // After two refusals Android stops showing the question, so open the app's settings instead.
        if (refused && missing.none(::shouldShowRequestPermissionRationale)) {
            openAppSettings()
        } else {
            askForPermissions.launch(missing.toTypedArray())
        }
    }

    private fun openAppSettings() =
        startActivity(Intent(ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)))

    private companion object {
        val LIGHT = lightColorScheme(
            primary = Color(0xFF1A4FBF),
            onPrimary = Color.White,
            primaryContainer = Color(0xFFDCE5FB),
            onPrimaryContainer = Color(0xFF12306E),
            secondaryContainer = Color(0xFFDCE5FB),
            onSecondaryContainer = Color(0xFF12306E),
            surface = Color(0xFFF6F8FC),
            onSurface = Color(0xFF161B26),
            onSurfaceVariant = Color(0xFF4A5468),
            surfaceContainerLow = Color.White,
            surfaceContainerHighest = Color(0xFFE6EBF5),
            outline = Color(0xFF747F95),
            outlineVariant = Color(0xFFD5DCE9),
        )
        val DARK = darkColorScheme(
            primary = Color(0xFFAFC6FF),
            onPrimary = Color(0xFF0B2A6B),
            primaryContainer = Color(0xFF24428A),
            onPrimaryContainer = Color(0xFFDCE5FB),
            secondaryContainer = Color(0xFF24428A),
            onSecondaryContainer = Color(0xFFDCE5FB),
            surface = Color(0xFF10141D),
            onSurface = Color(0xFFE3E8F2),
            onSurfaceVariant = Color(0xFFB4BED0),
            surfaceContainerLow = Color(0xFF191F2B),
            surfaceContainerHighest = Color(0xFF2A3242),
            outline = Color(0xFF8792A8),
            outlineVariant = Color(0xFF353E50),
        )
    }
}
