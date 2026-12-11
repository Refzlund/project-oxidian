package com.uidini.oxidian.companion.reminders

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.util.Log
import com.uidini.oxidian.calendar.planReminders
import com.uidini.oxidian.companion.core.CalendarModel
import com.uidini.oxidian.companion.core.Core
import com.uidini.oxidian.companion.core.DeviceState
import com.uidini.oxidian.companion.core.Store
import com.uidini.oxidian.companion.core.long
import com.uidini.oxidian.companion.work.Background
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.ZoneId

/** How reminders stand: what the status and the server report say. */
data class ReminderPlan(
    /** Reminders can ring: paired, fetched at least once, and notifications allowed. */
    val on: Boolean,
    /** How far ahead reminders are planned, ms since epoch; null when nothing could be planned. */
    val plannedUntil: Long?,
    /** How many alarms are set right now (snoozes included). */
    val scheduled: Int,
)

/*
	──────────────────────────────
	      Planning reminders
	──────────────────────────────
	Reminders are planned on the phone from the local copy with the calendar engine, and set as exact
	alarms; nothing is ever sent from the server at reminder time.

	→ KEY: the next 14 days or the next 100 reminders, whichever comes first, planned again after every
	  fetch, at midnight, after a restart, and after a time, zone or permission change.
	→ KEY: a reminder rings once. Its key goes into `shown` when it rings, so planning again (or a reboot)
	  never rings it a second time; one up to an hour late (the phone was off) still shows, marked missed.
	→ GOTCHA: alarms are wiped by a reboot and by an app update, so the stored set is the plan, not proof
	  that an alarm exists; `replan` sets every alarm again rather than only the new ones.
*/
object ReminderPlanner {
    private const val TAG = "OxidianCompanion"
    const val HORIZON_DAYS = 14
    const val LIMIT = 100
    /** A reminder this late still shows (marked missed); a later one is dropped. */
    const val LATE_MS = 3_600_000L
    /** A reminder at most this late isn't "missed": its alarm may just not have been delivered yet. */
    private const val GRACE_MS = 2 * 60_000L
    /** `shown` keys are forgotten after this long (their reminders are long past). */
    private const val SHOWN_KEEP_MS = 3 * 86_400_000L

    private val lock = Any()

    /**
     * @description Plans every reminder again from the local copy: sets the alarms, cancels ones no longer
     * wanted, shows ones up to an hour late, and records the plan.
     * @returns the plan's summary
     */
    fun replan(context: Context): ReminderPlan = synchronized(lock) { plan(context) }

    /** @description `replan`'s body, run under the lock. */
    private fun plan(context: Context): ReminderPlan {
        val store = Core.store
        if (Core.pairing() == null) {
            cancelAll(context)
            return ReminderPlan(false, null, 0)
        }
        val fetched = store.readJson(Store.STATE)?.long("lastSync") != null
        val alarms = store.readJson(Store.ALARMS) ?: JSONObject()
        val now = Instant.now()
        val zone = ZoneId.systemDefault()
        val model = CalendarModel.load()

        val planned = planReminders(
            items = model.events,
            event = { it.event },
            now = now.minusMillis(LATE_MS),
            horizonDays = HORIZON_DAYS + 1,
            zone = zone,
            defaults = model.settings.defaultReminders,
            limit = LIMIT + 50,
        )
        val horizonEnd = now.plusMillis(HORIZON_DAYS * 86_400_000L)
        val shown = alarms.optJSONObject("shown") ?: JSONObject()
        val keys = planned.map { reminderKey(it.item.fileId, it.occurrence.original, it.reminder) }
        val codes = assignCodes(keys)

        val future = ArrayList<Ring>()
        val late = ArrayList<Ring>()
        planned.forEachIndexed { i, p ->
            val key = keys[i]
            if (shown.has(key) || p.at.isAfter(horizonEnd)) return@forEachIndexed
            val ring = Ring(
                key = key,
                code = codes.getValue(key),
                at = p.at.toEpochMilli(),
                startsAt = p.startsAt.toEpochMilli(),
                title = p.item.event.title,
                fileId = p.item.fileId,
                original = if (p.item.event.rule != null) p.occurrence.original.toString() else null,
                allDay = p.occurrence.allDay,
            )
            when {
                // Due a moment ago (its alarm may simply not have been delivered yet): ring it now, normally.
                p.at.isBefore(now) && !p.at.isBefore(now.minusMillis(GRACE_MS)) -> late.add(ring)
                p.at.isBefore(now) -> late.add(ring.copy(missed = true))
                future.size < LIMIT -> future.add(ring)
            }
        }

        val manager = context.getSystemService(AlarmManager::class.java)
        val exact = DeviceState.exactAlarms(context)
        val wanted = future.map { it.code }.toSet()
        for (old in rings(alarms.optJSONArray("scheduled"))) if (old.code !in wanted) cancel(context, old.code)
        for (ring in future) set(context, manager, ring, exact)
        val snoozes = rings(alarms.optJSONArray("snoozes")).filter { it.at > now.toEpochMilli() - LATE_MS }
        for (ring in snoozes) set(context, manager, ring, exact)

        // Late ones ring now, once.
        val nowMs = now.toEpochMilli()
        for (ring in late) {
            shown.put(ring.key, nowMs)
            Notifier.show(context, ring)
        }
        val keep = JSONObject()
        for (key in shown.keys()) shown.long(key)?.takeIf { nowMs - it < SHOWN_KEEP_MS }?.let { keep.put(key, it) }

        val plannedUntil = if (future.size >= LIMIT) future.last().at else horizonEnd.toEpochMilli()
        val on = fetched && DeviceState.notifications(context)
        store.writeJson(
            Store.ALARMS,
            JSONObject()
                .put("scheduled", JSONArray(future.map { it.toJson() }))
                .put("snoozes", JSONArray(snoozes.map { it.toJson() }))
                .put("shown", keep)
                .put("plannedUntil", if (fetched) plannedUntil else JSONObject.NULL)
                .put("exact", exact),
        )
        Background.scheduleMidnight(context)
        return ReminderPlan(on, if (fetched) plannedUntil else null, future.size + snoozes.size)
    }

    /** @description The current plan's summary, from what was stored when it was made. */
    fun summary(context: Context): ReminderPlan {
        val alarms = Core.store.readJson(Store.ALARMS) ?: return ReminderPlan(false, null, 0)
        val scheduled = (alarms.optJSONArray("scheduled")?.length() ?: 0) + (alarms.optJSONArray("snoozes")?.length() ?: 0)
        val until = alarms.long("plannedUntil")
        return ReminderPlan(until != null && DeviceState.notifications(context), until, scheduled)
    }

    /** @description Cancels every reminder alarm and forgets the plan (unpairing). */
    fun cancelAll(context: Context) {
        synchronized(lock) { cancelEverything(context) }
    }

    /** @description `cancelAll`'s body, run under the lock. */
    private fun cancelEverything(context: Context) {
        val alarms = Core.store.readJson(Store.ALARMS) ?: return
        for (ring in rings(alarms.optJSONArray("scheduled")) + rings(alarms.optJSONArray("snoozes"))) {
            cancel(context, ring.code)
            Notifier.cancel(context, ring)
        }
        Core.store.delete(Store.ALARMS)
    }

    /**
     * @description Records that a ring is ringing now: a planned one joins `shown`, a snooze leaves `snoozes`.
     * @returns false when it already rang (a late copy shown by planning), so the caller stays quiet
     */
    fun ringing(ring: Ring): Boolean = synchronized(lock) {
        var fresh = true
        Core.store.update(Store.ALARMS) { alarms ->
            if (ring.snoozed) {
                alarms.put("snoozes", JSONArray(rings(alarms.optJSONArray("snoozes")).filter { it.code != ring.code }.map { it.toJson() }))
            } else {
                val shown = alarms.optJSONObject("shown") ?: JSONObject().also { alarms.put("shown", it) }
                if (shown.has(ring.key)) fresh = false else shown.put(ring.key, System.currentTimeMillis())
                alarms.put("scheduled", JSONArray(rings(alarms.optJSONArray("scheduled")).filter { it.code != ring.code }.map { it.toJson() }))
            }
        }
        fresh
    }

    /**
     * @description Snoozes a reminder: one alarm on this phone, `minutes` from now; nothing is written to the note.
     * @param ring - the reminder ringing now
     * @param minutes - how long to snooze
     */
    fun snooze(context: Context, ring: Ring, minutes: Int) = synchronized(lock) {
        val again = ring.copy(code = snoozeCode(ring.key), at = System.currentTimeMillis() + minutes * 60_000L, snoozed = true, missed = false)
        Core.store.update(Store.ALARMS) { alarms ->
            val others = rings(alarms.optJSONArray("snoozes")).filter { it.key != ring.key }
            alarms.put("snoozes", JSONArray((others + again).map { it.toJson() }))
        }
        set(context, context.getSystemService(AlarmManager::class.java), again, DeviceState.exactAlarms(context))
        Notifier.cancel(context, ring)
    }

    /** @description Dismisses a reminder: its notification goes, and any snooze of it is cancelled. */
    fun dismiss(context: Context, ring: Ring) = synchronized(lock) {
        Core.store.update(Store.ALARMS) { alarms ->
            val snoozes = rings(alarms.optJSONArray("snoozes"))
            snoozes.filter { it.key == ring.key }.forEach { cancel(context, it.code) }
            alarms.put("snoozes", JSONArray(snoozes.filter { it.key != ring.key }.map { it.toJson() }))
        }
        Notifier.cancel(context, ring)
    }

    /** @description The rings in a stored array. */
    private fun rings(arr: JSONArray?): List<Ring> = if (arr == null) emptyList() else (0 until arr.length()).mapNotNull { Ring.from(arr.optJSONObject(it)) }

    /** @description The alarm's PendingIntent for a ring (or, with `create` false, the existing one or null). */
    private fun pending(context: Context, code: Int, ring: Ring?, create: Boolean): PendingIntent? {
        val intent = Intent(context, ReminderReceiver::class.java).setAction(ReminderReceiver.ACTION_RING)
        if (ring != null) intent.putExtra(Ring.EXTRA, ring.toJson().toString())
        val flags = PendingIntent.FLAG_IMMUTABLE or if (create) PendingIntent.FLAG_UPDATE_CURRENT else PendingIntent.FLAG_NO_CREATE
        return PendingIntent.getBroadcast(context, code, intent, flags)
    }

    /**
     * @description Sets one alarm: exact while idle when allowed, else inexact while idle (it can be some
     * minutes late; settings says so).
     */
    private fun set(context: Context, manager: AlarmManager, ring: Ring, exact: Boolean) {
        val intent = pending(context, ring.code, ring, create = true) ?: return
        try {
            if (exact) manager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, ring.at, intent)
            else manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, ring.at, intent)
        } catch (e: SecurityException) {
            // RECOVER: the exact-alarm permission was taken away between the check and the call.
            Log.w(TAG, "[oxidian-companion] exact alarm refused; setting an inexact one", e)
            manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, ring.at, intent)
        }
    }

    /** @description Cancels one alarm by its request code. */
    private fun cancel(context: Context, code: Int) {
        val intent = pending(context, code, null, create = false) ?: return
        context.getSystemService(AlarmManager::class.java).cancel(intent)
        intent.cancel()
    }
}
