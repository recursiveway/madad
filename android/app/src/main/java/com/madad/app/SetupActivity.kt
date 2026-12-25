package com.madad.app

import android.Manifest
import android.accessibilityservice.AccessibilityServiceInfo
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.provider.Settings.ACTION_ACCESSIBILITY_SETTINGS
import android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS
import android.view.accessibility.AccessibilityManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts.RequestPermission
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/** Where a family member sets Madad up, once. It is in English because the grandparent never sees it. */
class SetupActivity : ComponentActivity() {
    private var micAllowed by mutableStateOf(false)
    private var buttonOn by mutableStateOf(false)
    private var micRefused by mutableStateOf(false)

    private val askForMic = registerForActivityResult(RequestPermission()) { allowed ->
        micAllowed = allowed
        micRefused = !allowed
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val settings = Settings(this)
        setContent {
            val colors =
                if (isSystemInDarkTheme()) darkColorScheme() else lightColorScheme(primary = Color(0xFF1A4FBF))
            MaterialTheme(colorScheme = colors) {
                Surface(Modifier.fillMaxSize()) {
                    SetupScreen(
                        settings = settings,
                        micAllowed = micAllowed,
                        buttonOn = buttonOn,
                        onAllowMic = ::allowMic,
                        onOpenAccessibility = { startActivity(Intent(ACTION_ACCESSIBILITY_SETTINGS)) },
                    )
                }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        micAllowed = checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        buttonOn = getSystemService(AccessibilityManager::class.java)
            .getEnabledAccessibilityServiceList(AccessibilityServiceInfo.FEEDBACK_ALL_MASK)
            .any { it.resolveInfo.serviceInfo.packageName == packageName }
    }

    private fun allowMic() {
        // After two refusals Android stops showing the question, so open the app's settings instead.
        if (micRefused && !shouldShowRequestPermissionRationale(Manifest.permission.RECORD_AUDIO)) {
            startActivity(Intent(ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)))
        } else {
            askForMic.launch(Manifest.permission.RECORD_AUDIO)
        }
    }
}

@Composable
private fun SetupScreen(
    settings: Settings,
    micAllowed: Boolean,
    buttonOn: Boolean,
    onAllowMic: () -> Unit,
    onOpenAccessibility: () -> Unit,
) {
    Column(
        Modifier
            .safeDrawingPadding()
            .verticalScroll(rememberScrollState())
            .padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Text("Set up Madad", style = MaterialTheme.typography.headlineMedium)
        Text("Do these four things once. After that, only the round मदद button is needed.")

        ServerStep(settings)
        NamesStep(settings)

        Step("3. Microphone", done = micAllowed) {
            Text("Madad listens only after the button is pressed.")
            if (!micAllowed) Button(onClick = onAllowMic) { Text("Allow microphone") }
        }

        Step("4. Help button", done = buttonOn) {
            Text(
                "Turn on Madad in Accessibility settings to show the button.\n\n" +
                    "After the button is pressed, Madad takes a picture of the screen at each step and reads its " +
                    "text and button names. It sends them, with the spoken request, to your server and Sarvam AI " +
                    "to choose the next step, and draws a ring around what to press. It stops when the task is " +
                    "done. It never presses anything, and it does not read banking or UPI apps.",
            )
            Button(onClick = onOpenAccessibility) {
                Text(if (buttonOn) "Open accessibility settings" else "Turn on the button")
            }
        }
    }
}

@Composable
private fun ServerStep(settings: Settings) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var url by rememberSaveable { mutableStateOf(settings.serverUrl) }
    var status by remember { mutableStateOf("") }
    var checking by remember { mutableStateOf(false) }
    var works by remember { mutableStateOf(false) }

    Step("1. Server", done = works) {
        Text("Usually this is already filled in. An address like http://192.168.1.5:3000 only works on the same Wi-Fi as the server.")
        OutlinedTextField(
            value = url,
            onValueChange = {
                url = it
                works = false
                status = ""
            },
            label = { Text("Server address") },
            placeholder = { Text("http://192.168.1.5:3000") },
            singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, autoCorrectEnabled = false),
            modifier = Modifier.fillMaxWidth(),
        )
        Button(
            enabled = !checking && url.isNotBlank(),
            onClick = {
                if (!settings.saveServerUrl(url)) {
                    status = "That is not a web address. It should look like http://192.168.1.5:3000"
                    return@Button
                }
                url = settings.serverUrl
                checking = true
                works = false
                scope.launch {
                    try {
                        status = "Connecting…"
                        ServerSetup.check(settings.serverUrl)
                        status = "Connected. Downloading Madad's voice…"
                        ServerSetup.downloadPhrases(context, settings.serverUrl)
                        status = "Connected, and the voice works."
                        works = true
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        status = "$status\nThat failed: ${e.message}"
                    } finally {
                        checking = false
                    }
                }
            },
        ) { Text("Save and check") }
        if (status.isNotEmpty()) Text(status)
    }
}

@Composable
private fun NamesStep(settings: Settings) {
    var names by rememberSaveable { mutableStateOf(settings.names.joinToString(", ")) }

    Step("2. Family names", done = names.isNotBlank()) {
        Text("Write the names as they are saved in WhatsApp, with commas between them. This helps Madad hear them correctly.")
        OutlinedTextField(
            value = names,
            onValueChange = {
                names = it
                settings.names = it.split(',')
            },
            label = { Text("Names") },
            placeholder = { Text("Ashu, Priya, Rohan") },
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

@Composable
private fun Step(title: String, done: Boolean, content: @Composable ColumnScope.() -> Unit) {
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(if (done) "$title ✓" else title, style = MaterialTheme.typography.titleLarge)
            content()
        }
    }
}
