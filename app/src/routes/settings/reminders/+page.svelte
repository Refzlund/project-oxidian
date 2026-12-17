<!--
	Settings · Reminders: what Android allows (each with its fix while refused), how long a snooze lasts, and
	whether reminders ring with the alarm sound.
-->
<script lang="ts">
	import { dayText, timeText } from '#lib/calendar/format.ts'
	import { dayOfDate } from '#lib/calendar/now.ts'
	import Toggle from '#lib/components/Toggle.svelte'
	import { askPermission, savePrefs } from '#lib/settings/actions.ts'
	import SettingRow from '#lib/settings/ui/SettingRow.svelte'
	import SettingsGroup from '#lib/settings/ui/SettingsGroup.svelte'
	import SettingsPage from '#lib/settings/ui/SettingsPage.svelte'
	import Slider from '#lib/settings/ui/Slider.svelte'
	import StatusRow from '#lib/settings/ui/StatusRow.svelte'
	import { app } from '#lib/state.svelte.ts'
	import { parts } from '@oxidian/calendar'

	const status = $derived(app.status)
	const health = $derived(status?.reminders)

	/** The snooze lengths offered, in minutes. */
	const SNOOZES = [5, 10, 15, 30, 60]

	/** The stop being dragged to, before it's let go and saved; null when not dragging. */
	let dragging = $state<number | null>(null)
	/** The stop of the saved length (the nearest one, for a length saved some other way). */
	const savedStop = $derived(SNOOZES.reduce((best, m, i) => (Math.abs(m - app.prefs.snoozeMinutes) < Math.abs(SNOOZES[best] - app.prefs.snoozeMinutes) ? i : best), 0))
	const snooze = $derived(SNOOZES[dragging ?? savedStop])

	/** "Snoozing a reminder at 12:31 rings it again at 12:36": the length, said with the time now. */
	const snoozeHint = $derived(`Snoozing a reminder at ${timeText(app.nowMinutes, app.clock)} rings it again at ${timeText((app.nowMinutes + snooze) % 1440, app.clock)}.`)

	async function saveSnooze(stop: number) {
		await savePrefs({ snoozeMinutes: SNOOZES[stop] })
		dragging = null
	}

	/** Alarm-style reminders show full screen on a locked phone, so turning them on asks for that too. */
	async function setAlarms(on: boolean) {
		const saved = await savePrefs({ alarms: on })
		if (saved && on && status && !status.reminders.fullScreen) await askPermission('fullScreen')
	}

	/** What's planned, under the permissions: until when, and how many; nothing while the status loads. */
	const planned = $derived.by(() => {
		if (!health) return null
		if (health.plannedUntil === null) return 'Nothing planned yet'
		const until = dayText(dayOfDate(new Date(health.plannedUntil)), parts(app.today).y)
		return `Planned until ${until} · ${health.scheduled} ${health.scheduled === 1 ? 'reminder' : 'reminders'}`
	})
</script>

<SettingsPage title="Reminders">
	{#if health && status}
		<SettingsGroup title="What Android allows" footer={planned}>
			<StatusRow
				label="Full-screen reminders"
				ok={health.fullScreen}
				detail={health.fullScreen ? 'Allowed: reminders wake a locked phone' : 'Not allowed: a locked phone only gets a notification'}
				action="Allow"
				onaction={() => void askPermission('fullScreen')}
			/>
			<StatusRow
				label="Notifications"
				ok={health.notifications}
				detail={health.notifications ? 'Allowed' : 'Not allowed: reminders can’t show'}
				action="Allow"
				onaction={() => void askPermission('notifications')}
			/>
			<StatusRow
				label="Exact alarms"
				ok={health.exactAlarms}
				detail={health.exactAlarms ? 'Allowed: reminders ring on the minute' : 'Not allowed: reminders can be minutes late'}
				action="Allow"
				onaction={() => void askPermission('exactAlarm')}
			/>
			<StatusRow
				label="Running in the background"
				ok={!status.sleeping}
				detail={status.sleeping ? 'Restricted: the app is put to sleep' : 'Unrestricted'}
				action="Fix"
				onaction={() => void askPermission('unrestricted')}
			/>
		</SettingsGroup>
	{/if}

	<SettingsGroup title="How they ring">
		<SettingRow label="Snooze length">
			{#snippet trailing()}<span class="value">{snooze} minutes</span>{/snippet}
			<Slider
				label="Snooze length"
				min={0}
				max={SNOOZES.length - 1}
				step={1}
				value={dragging ?? savedStop}
				valueText="{snooze} minutes"
				marks={SNOOZES.map(String)}
				oninput={(stop) => (dragging = stop)}
				onchange={(stop) => void saveSnooze(stop)}
			/>
			<p class="hint">{snoozeHint}</p>
		</SettingRow>
		<SettingRow label="Alarm-style reminders" detail="Ring with the alarm sound">
			{#snippet trailing()}<Toggle checked={app.prefs.alarms} label="Alarm-style reminders" onchange={(on) => void setAlarms(on)} />{/snippet}
		</SettingRow>
	</SettingsGroup>
</SettingsPage>

<style>
	.value {
		font-size: 15px;
		color: var(--primary);
	}
	.hint {
		margin: 6px 0 0;
		font-size: 13px;
		color: var(--muted);
	}
</style>
