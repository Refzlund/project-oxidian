package com.uidini.oxidian.companion.widgets

import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.datastore.preferences.core.Preferences
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.LocalContext
import androidx.glance.LocalGlanceId
import androidx.glance.action.ActionParameters
import androidx.glance.action.actionParametersOf
import androidx.glance.action.clickable
import androidx.glance.appwidget.CheckBox
import androidx.glance.appwidget.CheckboxDefaults
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetManager
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.action.ToggleableStateKey
import androidx.glance.appwidget.action.ActionCallback
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.lazy.LazyColumn
import androidx.glance.appwidget.lazy.items
import androidx.glance.appwidget.provideContent
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextDecoration
import androidx.glance.text.TextStyle
import com.uidini.oxidian.companion.R
import com.uidini.oxidian.companion.core.CalendarModel
import com.uidini.oxidian.companion.core.Core
import com.uidini.oxidian.companion.core.Launches
import com.uidini.oxidian.companion.core.str
import com.uidini.oxidian.companion.vault.KnownVault
import org.json.JSONObject

/*
	──────────────────────────────
	        The Note widget
	──────────────────────────────
	One chosen note in a minimal form: its title (tap: open in Obsidian), then headings, lists, to-dos and
	text. `- [ ]` to-dos tick (`toggle-task`); plain bullets don't. + adds a to-do through a small native
	input screen (`AddTaskActivity`), which is quicker than opening the whole app for one line.

	→ KEY: what it shows. It's placed with nothing picked and shows a "Pick a note" button (the app's note
	  picker, Launch `pick-note`, which calls `setNoteWidget`). Its Settings (long-press) can pick another
	  note, clear it, or show today's daily note by a pattern (`DailyNote`, `setNoteWidgetSource`). A daily
	  note that doesn't exist yet offers to make it in Obsidian.
	→ A note that's deleted or made private shows "This note isn't available" instead of old content.
*/

/** The Note widget. */
class NoteWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Exact

    /** @description Draws the widget from the local copy. */
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        Core.init(context)
        provideContent { NoteContent(preview = false) }
    }

    /** @description The widget picker's preview: a made-up shopping list. */
    override suspend fun providePreview(context: Context, widgetCategory: Int) {
        Core.init(context)
        provideContent { NoteContent(preview = true) }
    }
}

/** The Note widget's receiver; forgets a widget's note when the widget is removed. */
class NoteWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = NoteWidget()

    /** @description Android's own update (every 30 minutes, and when placed): also fetches, when due. */
    override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
        super.onUpdate(context, appWidgetManager, appWidgetIds)
        Widgets.shown(context)
    }

    /** @description Forgets the removed widgets' notes (their subscriptions go with the next fetch). */
    override fun onDeleted(context: Context, appWidgetIds: IntArray) {
        super.onDeleted(context, appWidgetIds)
        Core.init(context)
        Core.forgetWidgets(appWidgetIds)
    }
}

/** A to-do's box was ticked or unticked. */
class ToggleTodo : ActionCallback {
    /** @description Sends `toggle-task` (queued when offline) and redraws. */
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        Core.init(context)
        val fileId = parameters[FILE] ?: return
        val n = parameters[N] ?: return
        val done = parameters[ToggleableStateKey] ?: return
        val cmd = JSONObject().put("t", "toggle-task").put("fileId", fileId).put("n", n).put("done", done)
        parameters[EXPECT]?.let { cmd.put("expect", it) }
        // Sent (or queued) and shown at once; the fetch runs as background work, also after a refusal.
        Core.command(cmd, fetchAfter = false)
    }

    companion object {
        val FILE = ActionParameters.Key<String>("fileId")
        val N = ActionParameters.Key<Int>("n")
        val EXPECT = ActionParameters.Key<String>("expect")
    }
}

/** @description The widget's whole content. */
@Composable
private fun NoteContent(preview: Boolean) {
    val context = LocalContext.current
    val state = widgetState()
    state[VERSION]
    val widgetId = if (preview) 0 else GlanceAppWidgetManager(context).getAppWidgetId(LocalGlanceId.current)
    // What it shows: a picked note, today's daily note (by its pattern), or nothing yet.
    val daily = if (preview) null else Core.dailyNoteWidgets()[widgetId]?.let { (folder, format) -> Core.dailyNote(folder, format) }
    val fileId = when {
        preview -> "preview"
        daily != null -> daily.second?.str("fileId")
        else -> Core.noteWidgets()[widgetId]
    }
    val item = when {
        preview -> JSONObject().put("fileId", "preview").put("path", "Lists/Groceries.md").put("text", SAMPLE_NOTE)
        daily != null -> daily.second
        fileId == null -> null
        else -> Core.noteItem(fileId)
    }
    val title = (item?.str("path") ?: daily?.first)?.let(CalendarModel::noteName) ?: "Note"
    // Obsidian would open an empty folder in the vault's place: the app shows the note instead.
    val vaultGone = !preview && KnownVault.goneFrom(context) != null

    Column(modifier = GlanceModifier.fillMaxSize().background(WidgetOptions.card(WidgetOptions.opacity(state))).cornerRadius(20.dp).padding(horizontal = 12.dp, vertical = 6.dp)) {
        Row(modifier = GlanceModifier.fillMaxWidth().height(36.dp), verticalAlignment = Alignment.CenterVertically) {
            val titleModifier = GlanceModifier.defaultWeight()
            Text(
                text = if (fileId == null && daily == null) "Note" else title,
                modifier = if (item != null && !preview) titleModifier.clickable(if (vaultGone && fileId != null) openApp(context, Launches.note(fileId)) else actionStartActivity(obsidianIntent(item.str("path").orEmpty()))) else titleModifier,
                style = TextStyle(color = WidgetColors.of(WidgetColors.text), fontSize = 16.sp, fontWeight = FontWeight.Bold),
                maxLines = 1,
            )
            if (item != null && fileId != null && !preview) {
                IconButton(R.drawable.ic_add, "Add a to-do", actionStartActivity(AddTaskActivity.intent(context, fileId, title)))
            }
        }
        when {
            !preview && Core.pairing() == null -> NotPaired(context)
            daily != null && item == null && vaultGone -> Message("No daily note for today yet.", openApp(context, Launches.pickNote(widgetId)))
            daily != null && item == null -> Message("No daily note for today yet. Tap to make it in Obsidian.", actionStartActivity(obsidianDailyIntent()))
            fileId == null -> PickButton(openApp(context, Launches.pickNote(widgetId)))
            item == null -> Message("This note isn’t available", openApp(context, Launches.pickNote(widgetId)))
            else -> NoteBody(item, fileId)
        }
    }
}

/** @description The `obsidian://open` intent for a note in the paired vault. */
private fun obsidianIntent(path: String): Intent {
    val vault = Core.pairing()?.vaultName
    val url = StringBuilder("obsidian://open?")
    if (vault != null) url.append("vault=").append(Uri.encode(vault)).append('&')
    url.append("file=").append(Uri.encode(path))
    return Intent(Intent.ACTION_VIEW, Uri.parse(url.toString())).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
}

/** @description `obsidian://daily`: Obsidian opens today's daily note in the paired vault, making it if needed. */
private fun obsidianDailyIntent(): Intent {
    val vault = Core.pairing()?.vaultName
    val url = "obsidian://daily" + (vault?.let { "?vault=" + Uri.encode(it) } ?: "")
    return Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
}

/** @description The empty widget's one clear action: a button that opens the note picker. */
@Composable
private fun PickButton(onClick: androidx.glance.action.Action) {
    Box(modifier = GlanceModifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        Box(
            modifier = GlanceModifier.background(androidx.compose.ui.graphics.Color(0xFF4F6BED)).cornerRadius(20.dp).padding(horizontal = 20.dp, vertical = 10.dp).clickable(onClick),
            contentAlignment = Alignment.Center,
        ) {
            Text("Pick a note", style = TextStyle(color = WidgetColors.of(WidgetColors.text), fontSize = 15.sp, fontWeight = FontWeight.Bold))
        }
    }
}

/** @description A centred message that opens something when tapped. */
@Composable
private fun Message(text: String, onClick: androidx.glance.action.Action) {
    Box(modifier = GlanceModifier.fillMaxSize().clickable(onClick), contentAlignment = Alignment.Center) {
        Text(text, style = TextStyle(color = WidgetColors.of(WidgetColors.muted), fontSize = 14.sp))
    }
}

/** @description The note's lines. */
@Composable
private fun NoteBody(item: JSONObject, fileId: String) {
    val lines = noteLines(item.str("text").orEmpty())
    if (lines.isEmpty()) {
        Text("This note is empty", style = TextStyle(color = WidgetColors.of(WidgetColors.muted), fontSize = 13.sp))
        return
    }
    LazyColumn(modifier = GlanceModifier.fillMaxSize()) {
        items(lines) { line -> NoteLineRow(line, fileId) }
    }
}

/** @description One line: a heading, a to-do with its box, a bullet, a numbered item or text. */
@Composable
private fun NoteLineRow(line: NoteLine, fileId: String) {
    val text = WidgetColors.of(WidgetColors.text)
    when (line) {
        is NoteLine.Heading -> Text(
            line.text,
            modifier = GlanceModifier.padding(top = 6.dp, bottom = 2.dp),
            style = TextStyle(color = text, fontSize = (19 - line.level).coerceAtLeast(14).sp, fontWeight = FontWeight.Bold),
        )
        is NoteLine.Todo -> Row(modifier = GlanceModifier.fillMaxWidth().padding(start = (line.indent * 14).dp), verticalAlignment = Alignment.CenterVertically) {
            CheckBox(
                checked = line.done,
                onCheckedChange = actionRunCallback<ToggleTodo>(
                    actionParametersOf(ToggleTodo.FILE to fileId, ToggleTodo.N to line.n, ToggleTodo.EXPECT to line.raw),
                ),
                text = line.text,
                style = TextStyle(
                    color = if (line.done) WidgetColors.of(WidgetColors.muted) else text,
                    fontSize = 14.sp,
                    textDecoration = if (line.done) TextDecoration.LineThrough else TextDecoration.None,
                ),
                colors = CheckboxDefaults.colors(checkedColor = WidgetColors.of(WidgetColors.text), uncheckedColor = WidgetColors.of(WidgetColors.muted)),
                maxLines = 3,
            )
        }
        is NoteLine.Bullet -> Row(modifier = GlanceModifier.fillMaxWidth().padding(start = (line.indent * 14 + 6).dp, top = 2.dp, bottom = 2.dp)) {
            Text("•", style = TextStyle(color = WidgetColors.of(WidgetColors.muted), fontSize = 14.sp))
            Spacer(GlanceModifier.width(8.dp))
            Text(line.text, style = TextStyle(color = text, fontSize = 14.sp))
        }
        is NoteLine.Numbered -> Row(modifier = GlanceModifier.fillMaxWidth().padding(start = (line.indent * 14 + 2).dp, top = 2.dp, bottom = 2.dp)) {
            Text(line.marker, style = TextStyle(color = WidgetColors.of(WidgetColors.muted), fontSize = 14.sp))
            Spacer(GlanceModifier.width(6.dp))
            Text(line.text, style = TextStyle(color = text, fontSize = 14.sp))
        }
        is NoteLine.Text -> Text(
            line.text,
            modifier = GlanceModifier.padding(vertical = if (line.text.isEmpty()) 3.dp else 2.dp),
            style = TextStyle(color = text, fontSize = 14.sp),
        )
    }
}

/** The configuration intent's "no widget" id. */
internal const val NO_WIDGET = AppWidgetManager.INVALID_APPWIDGET_ID
