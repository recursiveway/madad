package com.madad.app

import android.Manifest
import android.accessibilityservice.AccessibilityServiceInfo
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.provider.ContactsContract.CommonDataKinds.Phone
import android.provider.Settings.ACTION_ACCESSIBILITY_SETTINGS
import android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS
import android.view.accessibility.AccessibilityManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts.RequestPermission
import androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
    private var onPicked: (Person) -> Unit = {}

    private val askForMic = registerForActivityResult(RequestPermission()) { allowed ->
        micAllowed = allowed
        micRefused = !allowed
    }

    /** Android lets us read only the one number that was picked, so no permission is needed. */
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
            val colors =
                if (isSystemInDarkTheme()) darkColorScheme() else lightColorScheme(primary = Color(0xFF1A4FBF))
            MaterialTheme(colorScheme = colors) {
                Surface(Modifier.fillMaxSize()) {
                    SetupScreen(
                        settings = settings,
                        micAllowed = micAllowed,
                        buttonOn = buttonOn,
                        onAllowMic = ::allowMic,
                        onPickContact = ::pickContact,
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
    onPickContact: (use: (Person) -> Unit) -> Unit,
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
        PeopleStep(settings, onPickContact)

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
                    "done.\n\nTo help call someone from step 2, it opens their WhatsApp chat. It never presses " +
                    "anything, so only the person holding the phone can start the call. It does not read " +
                    "banking or UPI apps.",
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
private fun PeopleStep(settings: Settings, onPickContact: (use: (Person) -> Unit) -> Unit) {
    val context = LocalContext.current
    var people by remember { mutableStateOf(settings.people) }
    var problem by remember { mutableStateOf("") }

    fun save(changed: List<Person>) {
        people = changed
        settings.people = changed.filter { it.name.isNotBlank() }.map { it.copy(name = it.name.trim()) }
    }

    Step("2. Family", done = people.any { it.name.isNotBlank() && it.canOpen }) {
        Text(
            "Add the people they call. Write the name they say out loud, such as Ashu. With a number, Madad " +
                "opens that person's WhatsApp chat by itself, and they only press the call button.",
        )
        people.forEachIndexed { index, person ->
            fun change(to: Person) = save(people.toMutableList().also { it[index] = to })

            OutlinedTextField(
                value = person.name,
                onValueChange = { change(person.copy(name = it)) },
                label = { Text("Name they say") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            OutlinedTextField(
                value = person.number,
                onValueChange = { change(person.copy(number = it)) },
                label = { Text("WhatsApp number") },
                supportingText = {
                    if (person.number.isNotBlank() && !person.canOpen) Text("This does not look like a full number.")
                },
                singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone),
                modifier = Modifier.fillMaxWidth(),
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (person.canOpen) {
                    TextButton(onClick = {
                        problem = if (person.openChat(context) == null) "WhatsApp is not on this phone." else ""
                    }) { Text("Test: open chat") }
                } else {
                    TextButton(onClick = { onPickContact { change(person.copy(number = it.number)) } }) {
                        Text("Find number")
                    }
                }
                TextButton(onClick = { save(people.toMutableList().also { it.removeAt(index) }) }) { Text("Remove") }
            }
            HorizontalDivider()
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(onClick = { onPickContact { save(people + it) } }) { Text("Add from contacts") }
            TextButton(onClick = { save(people + Person("", "")) }) { Text("Type instead") }
        }
        Text("Numbers without a country code are taken as Indian (+91). They are used only on this phone, to open the chat.")
        if (problem.isNotEmpty()) Text(problem)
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
