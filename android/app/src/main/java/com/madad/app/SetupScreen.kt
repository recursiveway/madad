package com.madad.app

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/** Five steps. The ones that are done fold up to one line, so what is left to do stands out. */
@Composable
fun SetupScreen(
    settings: Settings,
    micAllowed: Boolean,
    cameraAllowed: Boolean,
    contactsAllowed: Boolean,
    buttonOn: Boolean,
    batteryFree: Boolean,
    onAllow: () -> Unit,
    onPickContact: (use: (Person) -> Unit) -> Unit,
    onOpenAccessibility: () -> Unit,
    onOpenAppSettings: () -> Unit,
) {
    var serverWorks by remember { mutableStateOf(false) }
    var people by remember { mutableStateOf(settings.people) }
    val hasPeople = people.any { it.name.isNotBlank() && it.canOpen }

    val toKeepRunning = remember { stepsToKeepRunning(DeviceInfo.ofThisPhone().osSkin) }
    var saidKeepsRunning by remember { mutableStateOf(settings.keepsRunning) }
    // Android can tell only about the first of them, so with more the family has to say it.
    val keepsRunning = saidKeepsRunning || (batteryFree && toKeepRunning.size == 1)

    Column(
        Modifier
            .safeDrawingPadding()
            .imePadding()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 24.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(Modifier.padding(start = 4.dp, end = 4.dp, bottom = 8.dp), Arrangement.spacedBy(8.dp)) {
            val ready = serverWorks && hasPeople && micAllowed && buttonOn && keepsRunning
            Text(if (ready) "Madad is ready" else "Set up Madad", style = MaterialTheme.typography.headlineLarge)
            Text(
                if (ready) "Give the phone back. The round मदद button is all they need."
                else "Do these steps once. After that, only the round मदद button is needed.",
                style = MaterialTheme.typography.bodyLarge,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }

        if (buttonOn) ShowButtonSwitch(settings)
        AutonomousModeSwitch(settings)
        ServerStep(settings, serverWorks) { serverWorks = it }
        PeopleStep(settings, people, hasPeople, onPickContact) { people = it }

        val allAllowed = micAllowed && cameraAllowed && contactsAllowed
        Step("Microphone, camera and contacts", done = allAllowed, summary = "Allowed") {
            Text("Madad listens after the button is pressed, and after it asks a question.")
            Text(
                "The camera is for papers, such as a bill or a letter. It opens only when they ask about one, and they " +
                    "take the photo themselves. The phone does not keep it. It goes to your server and Sarvam AI to be read.",
            )
            Text(
                "With the contacts, Madad finds whom they want to call, even if the name is saved a little differently. The " +
                    "names can go to your server and Sarvam AI, so that they are heard correctly. The numbers are not sent with them.",
            )
            Button(onClick = onAllow, enabled = !allAllowed) {
                val missing = listOf("microphone" to micAllowed, "camera" to cameraAllowed, "contacts" to contactsAllowed).filter { !it.second }.map { it.first }
                Text(if (allAllowed) "Allowed" else "Allow " + if (missing.size > 1) missing.dropLast(1).joinToString(", ") + " and " + missing.last() else missing.first())
            }
        }

        Step("Help button", done = buttonOn, summary = "On") {
            Text("Turn on Madad in Accessibility settings to show the button.")
            Text(
                "During a task, Madad takes a picture of the screen at each step and reads its text and button " +
                    "names. It sends them, with what was said now and in the last hour, to your server and Sarvam AI to choose the next " +
                    "step. It also sends how the phone is set, such as the volume, and the names of the apps on it, " +
                    "without banking and UPI apps. It stops when the task is done, and it does not read banking or UPI apps.",
            )
            Text(
                "When automatic mode is on, Madad starts right away: it taps, searches and types for you. It always asks " +
                    "before sending a message, calling, booking, paying, posting or deleting, " +
                    "and never reads or touches banking/UPI apps, passwords, or links in messages.",
            )
            Text(
                "When automatic mode is off, it only shows you where to press. If a place or something to search for has " +
                    "to be written, it shows the words and writes them only after a yes. In both modes it never writes " +
                    "passwords, codes or amounts.",
            )
            Button(onClick = onOpenAccessibility) { Text(if (buttonOn) "Open settings" else "Turn on the button") }
        }

        Step("Keep it running", done = keepsRunning, summary = "Done") {
            Text("To save battery, phones stop apps that nobody opens. Then the मदद button disappears. On this phone, set:")
            toKeepRunning.forEach { Text("•  $it") }
            Text(
                "The names differ a little from phone to phone.",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(onClick = onOpenAppSettings) { Text("Open app settings") }
                if (!keepsRunning) {
                    TextButton(onClick = {
                        settings.keepsRunning = true
                        saidKeepsRunning = true
                    }) { Text("I have done this") }
                }
            }
        }
    }
}

/** What to change in the phone's page about Madad, so that this brand does not stop it. The battery comes first. */
private fun stepsToKeepRunning(osSkin: String): List<String> = when (osSkin) {
    "hyperos_or_miui" -> listOf(
        "Battery saver: No restrictions",
        "Autostart, or Background autostart: on",
        "Other permissions: allow opening new windows, or pop-up windows, while running in the background. Without it, Madad cannot open a chat by itself.",
    )
    "coloros" -> listOf(
        "Battery usage: allow background activity",
        "Auto launch, or Auto start-up: on",
        "If there is a permission for pop-up windows from the background, allow it. Without it, Madad may not open a chat by itself.",
    )
    "funtouch" -> listOf(
        "Battery: Unrestricted, or allow background power use",
        "Autostart: on. It can be under Permissions.",
        "Permissions: allow Background pop-ups. Without it, Madad may not open a chat by itself.",
    )
    else -> listOf("Battery: Unrestricted")
}

/** Lets the user choose between autonomous execution, which asks only before steps that matter, and ring-only voice guidance. */
@Composable
private fun AutonomousModeSwitch(settings: Settings) {
    var autonomous by remember { mutableStateOf(settings.autonomousMode) }
    Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.secondaryContainer)) {
        Row(
            Modifier
                .toggleable(value = autonomous, role = Role.Switch) {
                    autonomous = it
                    settings.autonomousMode = it
                }
                .padding(horizontal = 20.dp, vertical = 14.dp),
            horizontalArrangement = Arrangement.spacedBy(16.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f)) {
                Text("Operate apps automatically", style = MaterialTheme.typography.titleMedium)
                Text(
                    if (autonomous) "Starts right away. Asks first only before steps that matter or cannot be undone, such as sending, calling, booking, paying or deleting."
                    else "Guide-only mode: shows the orange ring and lets you tap every button.",
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
            Switch(checked = autonomous, onCheckedChange = null)
        }
    }
}

/** The same choice as "छिपाएँ" under the button itself. */
@Composable
private fun ShowButtonSwitch(settings: Settings) {
    var hidden by remember { mutableStateOf(settings.buttonHidden) }
    Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.primaryContainer)) {
        Row(
            Modifier
                .toggleable(value = !hidden, role = Role.Switch) {
                    hidden = !it
                    settings.buttonHidden = hidden
                }
                .padding(horizontal = 20.dp, vertical = 14.dp),
            horizontalArrangement = Arrangement.spacedBy(16.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f)) {
                Text("Show the मदद button", style = MaterialTheme.typography.titleMedium)
                Text(
                    if (hidden) "Hidden. A small मदद tab at the edge brings it back." else "They can also hide it with छिपाएँ under the button.",
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
            Switch(checked = !hidden, onCheckedChange = null)
        }
    }
}

@Composable
private fun ServerStep(settings: Settings, works: Boolean, onWorks: (Boolean) -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var url by rememberSaveable { mutableStateOf(settings.serverUrl) }
    var password by rememberSaveable { mutableStateOf(settings.serverPassword) }
    var status by remember { mutableStateOf("") }
    var checking by remember { mutableStateOf(false) }

    suspend fun check() {
        checking = true
        onWorks(false)
        try {
            status = "Connecting…"
            ServerSetup.check(settings)
            status = "Connected. Downloading Madad's voice…"
            ServerSetup.downloadPhrases(context, settings)
            status = ""
            onWorks(true)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            status = "That did not work: ${e.message}"
        } finally {
            checking = false
        }
    }
    // The address usually comes with the app, so most of the time there is nothing to do here.
    LaunchedEffect(Unit) { check() }

    fun changed() {
        onWorks(false)
        status = ""
    }

    Step("Server", done = works, summary = if (checking) status else "Connected") {
        Text("Usually this is already filled in. An address like http://192.168.1.5:3000 only works on the same Wi-Fi as the server.")
        OutlinedTextField(
            value = url,
            onValueChange = { url = it; changed() },
            label = { Text("Server address") },
            singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, autoCorrectEnabled = false),
            modifier = Modifier.fillMaxWidth(),
        )
        OutlinedTextField(
            value = password,
            onValueChange = { password = it; changed() },
            label = { Text("Server password") },
            supportingText = { Text("Leave it empty if the server has none.") },
            singleLine = true,
            visualTransformation = PasswordVisualTransformation(),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
            modifier = Modifier.fillMaxWidth(),
        )
        if (status.isNotEmpty()) Text(status)
        Button(
            enabled = !checking && url.isNotBlank(),
            onClick = {
                when {
                    !settings.saveServerUrl(url) -> status = "That is not a web address. It should look like http://192.168.1.5:3000"
                    !settings.saveServerPassword(password) -> status = "A password can have only English letters, digits and signs, without spaces."
                    else -> {
                        url = settings.serverUrl
                        scope.launch { check() }
                    }
                }
            },
        ) { Text(if (checking) "Checking…" else "Save and check") }
    }
}

@Composable
private fun PeopleStep(
    settings: Settings,
    people: List<Person>,
    done: Boolean,
    onPickContact: (use: (Person) -> Unit) -> Unit,
    onChange: (List<Person>) -> Unit,
) {
    /** Which person is open for editing, or -1. */
    var open by rememberSaveable { mutableIntStateOf(-1) }

    fun save(changed: List<Person>) {
        onChange(changed)
        settings.people = changed.filter { it.name.isNotBlank() }.map { it.copy(name = it.name.trim()) }
    }
    fun add(person: Person) {
        save(people + person)
        open = people.size
    }

    val names = people.map { it.name.trim() }.filter { it.isNotEmpty() }
    Step("Who should Madad call for help?", done, summary = names.joinToString()) {
        Text(
            if (people.isEmpty()) "Add up to five close people. If a message looks like fraud, or Madad cannot help, it offers to phone them."
            else "If a message looks like fraud, or Madad cannot help, it offers to phone the first five people here.",
        )
        Text("Add the names they say, such as पोता or छोटू, so that Madad knows whom they mean.")
        people.forEachIndexed { index, person ->
            if (index > 0) HorizontalDivider()
            PersonRow(
                person = person,
                isOpen = open == index,
                nameTaken = people.withIndex().any { (i, other) ->
                    i != index && person.name.isNotBlank() && other.name.trim().equals(person.name.trim(), ignoreCase = true)
                },
                onToggle = { open = if (open == index) -1 else index },
                onChange = { save(people.toMutableList().also { list -> list[index] = it }) },
                onRemove = {
                    open = -1
                    save(people.toMutableList().also { it.removeAt(index) })
                },
                onPickContact = onPickContact,
            )
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(onClick = { onPickContact(::add) }) { Text("Add from contacts") }
            TextButton(onClick = { add(Person("", "")) }) { Text("Type instead") }
        }
    }
}

/** One line for each person. Pressing it opens the fields. */
@Composable
private fun PersonRow(
    person: Person,
    isOpen: Boolean,
    nameTaken: Boolean,
    onToggle: () -> Unit,
    onChange: (Person) -> Unit,
    onRemove: () -> Unit,
    onPickContact: (use: (Person) -> Unit) -> Unit,
) {
    val context = LocalContext.current
    var problem by remember { mutableStateOf("") }

    Column(Modifier.animateContentSize()) {
        Row(
            Modifier
                .fillMaxWidth()
                .clip(MaterialTheme.shapes.small)
                .clickable(onClickLabel = if (isOpen) "Close" else "Edit", onClick = onToggle)
                .heightIn(min = 56.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f)) {
                Text(person.name.ifBlank { "New person" }, style = MaterialTheme.typography.titleMedium)
                val note = when {
                    nameTaken -> "Two people have this name"
                    !person.canOpen -> "No full number yet"
                    person.otherNames.isEmpty() -> person.number
                    else -> "Also ${person.otherNames.joinToString()}"
                }
                Text(
                    note,
                    style = MaterialTheme.typography.bodyMedium,
                    color = if (nameTaken) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Arrow(isOpen)
        }

        AnimatedVisibility(isOpen) {
            Column(Modifier.padding(vertical = 8.dp), Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(
                    value = person.name,
                    onValueChange = { onChange(person.copy(name = it)) },
                    label = { Text("Name they say") },
                    isError = nameTaken,
                    supportingText = {
                        if (nameTaken) Text("Madad could not tell them apart. Add something, such as Priya Didi.")
                    },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = person.alsoCalled,
                    onValueChange = { onChange(person.copy(alsoCalled = it)) },
                    label = { Text("Other names they use") },
                    placeholder = { Text("पोता, छोटू") },
                    supportingText = { Text("Optional, with commas between them.") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = person.number,
                    onValueChange = { onChange(person.copy(number = it)) },
                    label = { Text("WhatsApp number") },
                    isError = person.number.isNotBlank() && !person.canOpen,
                    supportingText = {
                        Text(
                            if (person.number.isNotBlank() && !person.canOpen) "This does not look like a full number."
                            else "Without a country code it is taken as Indian (+91). It stays on this phone.",
                        )
                    },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone),
                    modifier = Modifier.fillMaxWidth(),
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (person.canOpen) {
                        FilledTonalButton(onClick = {
                            problem = if (person.openChat(context) == null) "WhatsApp is not on this phone." else ""
                        }) { Text("Test: open chat") }
                    } else {
                        FilledTonalButton(onClick = { onPickContact { onChange(person.copy(number = it.number)) } }) {
                            Text("Find number")
                        }
                    }
                    TextButton(onClick = onRemove) { Text("Remove", color = MaterialTheme.colorScheme.error) }
                }
                if (problem.isNotEmpty()) Text(problem, color = MaterialTheme.colorScheme.error)
            }
        }
    }
}

/** Open while there is something to do, and one line once it is [done]. Pressing the line opens it again. */
@Composable
private fun Step(title: String, done: Boolean, summary: String, content: @Composable ColumnScope.() -> Unit) {
    // Null until they open or close it themselves. Then it no longer folds up under their fingers.
    var chosen by rememberSaveable { mutableStateOf<Boolean?>(null) }
    val isOpen = chosen ?: !done

    Card(
        Modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
    ) {
        Column(Modifier.animateContentSize()) {
            Row(
                Modifier
                    .fillMaxWidth()
                    .clickable(onClickLabel = if (isOpen) "Close" else "Open") { chosen = !isOpen }
                    .padding(horizontal = 20.dp, vertical = 16.dp),
                horizontalArrangement = Arrangement.spacedBy(14.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Mark(done)
                Column(Modifier.weight(1f)) {
                    Text(title, style = MaterialTheme.typography.titleLarge)
                    if (done && !isOpen) {
                        Text(summary, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                Arrow(isOpen)
            }
            if (isOpen) {
                Column(
                    Modifier.padding(start = 20.dp, end = 20.dp, bottom = 20.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                    content = content,
                )
            }
        }
    }
}

/** A tick in a filled circle when it is done, and an empty circle before. */
@Composable
private fun Mark(done: Boolean) {
    val colors = MaterialTheme.colorScheme
    Box(
        Modifier.size(28.dp).clip(CircleShape).background(if (done) colors.primary else colors.surfaceContainerHighest),
        contentAlignment = Alignment.Center,
    ) {
        if (done) Icon(painterResource(R.drawable.ic_check), contentDescription = "Done", Modifier.size(18.dp), tint = colors.onPrimary)
    }
}

@Composable
private fun Arrow(isOpen: Boolean) {
    val turn by animateFloatAsState(if (isOpen) 180f else 0f, label = "arrow")
    Icon(
        painterResource(R.drawable.ic_down),
        contentDescription = null,
        Modifier.rotate(turn),
        tint = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}
