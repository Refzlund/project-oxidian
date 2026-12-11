package com.uidini.oxidian.companion.widgets

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import com.uidini.oxidian.companion.core.Core
import kotlinx.coroutines.launch
import org.json.JSONObject

/**
 * The Note widget's +: a small dialog over the home screen with one line for the new to-do. Sends
 * `add-task` (queued when offline), which the server puts after the note's last to-do.
 *
 * → WHY a native dialog rather than the app's note screen: adding one line to a list should not wait for
 *   the whole web app to start.
 */
class AddTaskActivity : AppCompatActivity() {
    /** @description Shows the dialog for the note in the intent. */
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Core.init(this)
        val fileId = intent.getStringExtra(EXTRA_FILE)
        if (fileId == null) {
            finish()
            return
        }
        val input = EditText(this).apply {
            hint = "New to-do"
            isSingleLine = true
            imeOptions = EditorInfo.IME_ACTION_DONE
            setPadding(48, 32, 48, 32)
        }
        val dialog = AlertDialog.Builder(this)
            .setTitle(intent.getStringExtra(EXTRA_TITLE) ?: "Add a to-do")
            .setView(input)
            .setPositiveButton("Add") { _, _ -> add(fileId, input.text.toString()) }
            .setNegativeButton("Cancel") { _, _ -> finish() }
            .setOnCancelListener { finish() }
            .create()
        input.setOnEditorActionListener { _, action, _ ->
            if (action == EditorInfo.IME_ACTION_DONE) {
                dialog.dismiss()
                add(fileId, input.text.toString())
                true
            } else false
        }
        dialog.window?.setSoftInputMode(android.view.WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE)
        dialog.show()
        input.requestFocus()
    }

    /** @description Queues the to-do (sent right after by background work), then closes. */
    private fun add(fileId: String, text: String) {
        val task = text.trim()
        if (task.isEmpty()) {
            finish()
            return
        }
        lifecycleScope.launch {
            val result = Core.command(JSONObject().put("t", "add-task").put("fileId", fileId).put("text", task), fetchAfter = false)
            // Queued and shown on the widget at once; it's sent right after (or when the phone is back online).
            if (!result.optBoolean("ok")) Toast.makeText(applicationContext, "Couldn’t add it (${result.optString("error")})", Toast.LENGTH_SHORT).show()
            finish()
        }
    }

    companion object {
        private const val EXTRA_FILE = "com.uidini.oxidian.companion.FILE_ID"
        private const val EXTRA_TITLE = "com.uidini.oxidian.companion.TITLE"

        /** @description The intent that opens this dialog for a note. */
        fun intent(context: Context, fileId: String, title: String): Intent =
            Intent(context, AddTaskActivity::class.java)
                .setData(android.net.Uri.parse("oxidian-companion://add-task/" + android.net.Uri.encode(fileId)))
                .putExtra(EXTRA_FILE, fileId)
                .putExtra(EXTRA_TITLE, "Add to $title")
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
    }
}
