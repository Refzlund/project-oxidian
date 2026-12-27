<!--
	Settings → Project Oxidian → Calendar: this device's reminders and clock (plugin
	settings), then the vault-wide settings in the Calendars note.
-->
<script lang="ts">
	import type { App } from 'obsidian'
	import Dropdown from '../../../ui/Dropdown.svelte'
	import SettingItem from '../../../ui/SettingItem.svelte'
	import Slider from '../../../ui/Slider.svelte'
	import type { CalendarPluginSettings, ClockMode, DeadlineStyle, RemindMode } from '../../../settings/settings'
	import type { SettingsStore } from '../../../settings/settings-store.svelte'
	import CalendarsEditor from './CalendarsEditor.svelte'
	import { remindMode, setRemindMode } from '../reminders/device-choice'

	interface Props {
		app: App
		settings: SettingsStore
	}

	let { app, settings }: Props = $props()

	const calendar = $derived(settings.data.calendar)
	/** Per device (local storage), not synced: see reminders/device-choice.ts. */
	let deviceMode = $state(remindMode(app, settings.data.calendar.remindOnThisDevice))

	function set<K extends keyof CalendarPluginSettings>(key: K, value: CalendarPluginSettings[K]) {
		settings.data.calendar[key] = value
		settings.changed()
	}

	const remindOptions: { value: RemindMode; label: string }[] = [
		{ value: 'always', label: 'Always' },
		{ value: 'phone-quiet', label: "Only when my phone isn't reminding me" },
		{ value: 'never', label: 'Never' }
	]

	const clockOptions: { value: ClockMode; label: string }[] = [
		{ value: 'auto', label: "Follow Obsidian's language" },
		{ value: '24h', label: '24-hour (14:30)' },
		{ value: '12h', label: '12-hour (2:30 PM)' }
	]

	const deadlineOptions: { value: DeadlineStyle; label: string }[] = [
		{ value: 'bars', label: 'Bars' },
		{ value: 'rings', label: 'Rings' }
	]
</script>

<SettingItem
	name="How it works"
	description="Events are notes with a Start property. A Calendar view shows them in a base, by day, week, month or schedule; New event and Quick add event make them."
/>

<SettingItem
	name="Remind me on this device"
	description={deviceMode === 'phone-quiet'
		? 'Stays quiet while your phone app has said (within the last day, through sync) that its reminders are on and planned that far. For the reminders a calendar\'s rules give, the phone must have said that it rings that calendar\'s; when it can\'t be sure that it has them all, both ring. Without sync, or when the server can\'t be reached, this device rings.'
		: 'Reminders show as notifications while Obsidian is running. The phone app rings even when it is closed.'}
>
	<Dropdown label="Remind me on this device" options={remindOptions} value={deviceMode} onchange={(v) => { deviceMode = v; setRemindMode(app, v) }} />
</SettingItem>

<SettingItem name="Snooze" description="How long Snooze waits before reminding again (on this device only).">
	<Slider label="Snooze" min={1} max={60} step={1} value={calendar.snoozeMinutes} format={(v) => `${v} min`} onchange={(v) => set('snoozeMinutes', v)} />
</SettingItem>

<SettingItem name="Clock" description="How the calendar shows times.">
	<Dropdown label="Clock" options={clockOptions} value={calendar.clock} onchange={(v) => set('clock', v)} />
</SettingItem>

<SettingItem name="Deadlines in the Schedule sidebar" description="Bars show the three most pressing deadlines, the rest folded into “+N more”. Rings show them all in one row.">
	<Dropdown label="Deadlines in the Schedule sidebar" options={deadlineOptions} value={calendar.deadlineStyle} onchange={(v) => set('deadlineStyle', v)} />
</SettingItem>

<CalendarsEditor {app} />
