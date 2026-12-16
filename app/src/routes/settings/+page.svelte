<!--
	Settings and reminder health: the paired vault and the folders it lets this phone see, the
	reminders' status with a fix button for each missing permission, alarm-style reminders, warnings
	when pushes are delayed or the app is asleep, the event defaults (the Calendars note's default
	reminders, colour and colour-by property, edited with set-properties), this phone's own choices,
	Updates and Donate (direct APK only), About.
-->
<script lang="ts">
	import { goto } from '$app/navigation'
	import { defaultRemindersFor, formatReminder, parts } from '@oxidian/calendar'
	import { dayText, relativeDayText, timeText } from '#lib/calendar/format.ts'
	import { lastWakeText } from '#lib/settings/push-timing.ts'
	import { dayOfDate } from '#lib/calendar/now.ts'
	import Button from '#lib/components/Button.svelte'
	import ChoiceSheet from '#lib/components/ChoiceSheet.svelte'
	import Row from '#lib/components/Row.svelte'
	import Segmented from '#lib/components/Segmented.svelte'
	import Toggle from '#lib/components/Toggle.svelte'
	import TopBar from '#lib/components/TopBar.svelte'
	import { DONATE_URL } from '#lib/links.ts'
	import { call } from '#lib/native/index.ts'
	import type { NativeMethods, Prefs, WidgetKind } from '#lib/native/contract.ts'
	import { commandErrorText, notices } from '#lib/notices.svelte.ts'
	import { defaultsCommand, defaultsOf, type CalendarDefaults } from '#lib/settings/defaults.ts'
	import DefaultsSheet from '#lib/settings/DefaultsSheet.svelte'
	import { progressText, updateLine } from '#lib/settings/updates.ts'
	import { updates } from '#lib/settings/updates.svelte.ts'
	import { widgetTitle } from '#lib/settings/widget-options.ts'
	import { app } from '#lib/state.svelte.ts'

	type Permission = NativeMethods['requestPermission']['args']['kind']

	const status = $derived(app.status)
	const health = $derived(status?.reminders)
	const thisYear = $derived(parts(app.today).y)

	/** "Reminders on · planned until Fri 19 Dec" or what's in the way. */
	const reminderLine = $derived.by(() => {
		if (!health) return { text: 'Checking…', tone: 'normal' as const }
		if (!health.notifications) return { text: 'Reminders are off: notifications aren’t allowed', tone: 'danger' as const }
		if (!health.exactAlarms) return { text: 'Reminders may come late: exact alarms aren’t allowed', tone: 'warning' as const }
		if (!health.fullScreen) return { text: 'Reminders won’t wake a locked phone: full screen isn’t allowed', tone: 'warning' as const }
		if (health.plannedUntil === null) return { text: 'Reminders on · nothing planned yet', tone: 'normal' as const }
		return { text: `Reminders on · planned until ${dayText(dayOfDate(new Date(health.plannedUntil)), thisYear)} (${health.scheduled} planned)`, tone: 'normal' as const }
	})

	const update = $derived(updateLine(updates.info))
	/** The release's notes, as plain lines: the first few, for a glance. */
	const releaseNotes = $derived(updates.info?.latest?.notes.split('\n').slice(0, 8).join('\n').trim() ?? '')

	// What the updater knows (it asks GitHub at most once a day by itself), and again on coming back from
	// Android's "Install unknown apps" page, so the screen says whether installing is allowed now.
	$effect(() => {
		void updates.check(false)
		const back = () => document.visibilityState === 'visible' && void updates.check(false)
		document.addEventListener('visibilitychange', back)
		return () => document.removeEventListener('visibilitychange', back)
	})

	let editingDefaults = $state(false)
	let confirmUnpair = $state(false)
	let snoozeOpen = $state(false)

	async function ask(kind: Permission) {
		try {
			app.status = await call('requestPermission', { kind })
		} catch (error) {
			// REPORT: Android's screen didn't open; say so.
			console.error('[oxidian-companion] requestPermission failed', error)
			notices.show('Android’s settings screen couldn’t be opened.', { tone: 'error' })
		}
	}

	/** The widgets, in the order the picker lists them. */
	const WIDGETS: { kind: WidgetKind; label: string }[] = [
		{ kind: 'month', label: 'Month' },
		{ kind: 'day', label: 'Day' },
		{ kind: 'list', label: 'List' },
		{ kind: 'note', label: 'Note' },
		{ kind: 'strip', label: 'Deadline strip' }
	]

	/** The widgets on the home screen now, each a way to its settings (needed where a widget has no Settings). */
	let placed = $state<{ widgetId: number; kind: WidgetKind }[]>([])
	async function loadPlaced() {
		try {
			placed = (await call('placedWidgets', {})).widgets
		} catch (e) {
			// REPORT: the list stays as it was; the widgets themselves are unaffected.
			console.error('[oxidian-companion] placedWidgets failed', e)
		}
	}
	// On opening, and on coming back (a widget may have been placed or removed meanwhile).
	$effect(() => {
		void loadPlaced()
		const shown = () => {
			if (document.visibilityState === 'visible') void loadPlaced()
		}
		document.addEventListener('visibilitychange', shown)
		return () => document.removeEventListener('visibilitychange', shown)
	})

	/** Asks the home screen to place a widget; says so when this home screen can't. */
	async function addWidget(kind: WidgetKind) {
		try {
			const { asked } = await call('addWidget', { kind })
			if (!asked) notices.show('This home screen can’t add widgets for apps. Long-press the home screen and choose Widgets instead.')
		} catch (error) {
			// REPORT: the request failed; say so.
			console.error('[oxidian-companion] addWidget failed', error)
			notices.show('The widget couldn’t be added.', { tone: 'error' })
		}
	}

	async function setPrefs(prefs: Partial<Prefs>) {
		try {
			await app.setPrefs(prefs)
		} catch (error) {
			// REPORT: the choice wasn't stored; the switch shows the stored value again.
			console.error('[oxidian-companion] setPrefs failed', error)
			notices.show('That setting couldn’t be saved.', { tone: 'error' })
		}
	}

	async function setAlarms(on: boolean) {
		await setPrefs({ alarms: on })
		if (on && status && !status.reminders.fullScreen) await ask('fullScreen')
	}

	/** Writes the defaults into the Calendars note, guarded by what this phone last saw. */
	async function saveDefaults(defaults: CalendarDefaults) {
		editingDefaults = false
		const fileId = app.calendarsFileId
		if (!fileId) {
			notices.show('This vault has no Calendars note yet. Open Obsidian’s calendar settings once to create it.', { tone: 'error' })
			return
		}
		const result = await app.send(defaultsCommand(fileId, defaults, app.snapshot.calendars))
		if (result.ok) notices.show('Defaults saved')
		else notices.show(result.error === 'changed' ? 'The defaults were changed on another device. They’re up to date now; make your change again.' : commandErrorText(result.error), { tone: 'error' })
	}

	/** A kind's default reminders in words. */
	const remindersText = (allDay: boolean) => defaultRemindersFor(app.settings.defaultReminders, allDay).map(formatReminder).join(', ') || 'None'

	async function unpair() {
		confirmUnpair = false
		try {
			app.status = await call('unpair', {})
			await app.reload(false)
			await goto('/pair', { replace: true })
		} catch (error) {
			// REPORT: shown plainly; the phone stays paired.
			console.error('[oxidian-companion] unpair failed', error)
			notices.show(`Couldn’t unpair: ${error instanceof Error ? error.message : String(error)}`, { tone: 'error' })
		}
	}

	const lastSync = $derived(status?.lastSync ? `${relativeDayText(dayOfDate(new Date(status.lastSync)), app.today)} ${timeText(new Date(status.lastSync).getHours() * 60 + new Date(status.lastSync).getMinutes(), app.clock)}` : 'Never')
</script>

<TopBar title="Settings" onback={() => (history.length > 1 ? history.back() : void goto('/'))} />

<main class="settings">
	{#if status?.push.delayed || status?.sleeping}
		<section class="warnings" aria-label="Warnings">
			{#if status.sleeping}
				<div class="warning">
					<p><strong>The app is asleep.</strong> Android (or Samsung’s battery saver) has put it to sleep, so reminders and widgets can go stale. Set it to “Never sleeping” / “Unrestricted”.</p>
					<Button variant="tonal" onclick={() => void ask('unrestricted')}>Fix</Button>
				</div>
			{/if}
			{#if status.push.delayed}
				<div class="warning">
					<p><strong>Google is delaying updates.</strong> Changes made on your computer can reach this phone late. The app also checks every 15 minutes; letting it run unrestricted helps.</p>
					<Button variant="tonal" onclick={() => void ask('unrestricted')}>Fix</Button>
				</div>
			{/if}
		</section>
	{/if}

	<section aria-labelledby="h-vault">
		<h2 id="h-vault">Paired vault</h2>
		{#if status?.pairing}
			<Row icon="phone" label={status.pairing.deviceName} detail="{status.pairing.personName} · {status.pairing.server.replace(/^https?:\/\//, '')}" />
			<Row icon="refresh" label="Last synced {lastSync}" detail={status.syncError ? `Problem: ${commandErrorText(status.syncError)}` : status.queued ? `${status.queued} change${status.queued === 1 ? '' : 's'} waiting to be sent` : status.syncing ? 'Syncing…' : null} tone={status.syncError ? 'danger' : 'normal'} onclick={() => void app.refresh().then(() => notices.show('Up to date'), (e) => notices.show(String(e), { tone: 'error' }))} />
			{@const wakeLine = lastWakeText(status.push.lastWake)}
			{#if wakeLine}
				<p class="note">{wakeLine}</p>
			{/if}
			<h3>Folders this phone can see</h3>
			{#each status.pairing.folders as folder (folder)}
				<Row icon="folder" label={folder} />
			{:else}
				<p class="note">None yet.</p>
			{/each}
			<p class="note">To change them, open Obsidian on your computer: Settings → Project Oxidian → Sync → this phone. Notes outside these folders can’t be shown here or on a widget.</p>
			<div class="buttons">
				<Button variant="outline" onclick={() => (confirmUnpair = true)}>Unpair this phone</Button>
			</div>
		{/if}
	</section>

	<section aria-labelledby="h-reminders">
		<h2 id="h-reminders">Reminders</h2>
		<Row icon="bell" label={reminderLine.text} tone={reminderLine.tone} />
		{#if health}
			<Row label="Notifications" detail={health.notifications ? 'Allowed' : 'Not allowed: reminders can’t show'} tone={health.notifications ? 'normal' : 'danger'}>
				{#snippet trailing()}{#if !health.notifications}<Button variant="tonal" onclick={() => void ask('notifications')}>Allow</Button>{/if}{/snippet}
			</Row>
			<Row label="Exact alarms" detail={health.exactAlarms ? 'Allowed: reminders ring on the minute' : 'Not allowed: reminders can be minutes late'} tone={health.exactAlarms ? 'normal' : 'warning'}>
				{#snippet trailing()}{#if !health.exactAlarms}<Button variant="tonal" onclick={() => void ask('exactAlarm')}>Allow</Button>{/if}{/snippet}
			</Row>
			<Row label="Full-screen reminders" detail={health.fullScreen ? 'Allowed: reminders wake a locked phone' : 'Not allowed: reminders show only as notifications and don’t wake the screen'} tone={health.fullScreen ? 'normal' : 'warning'}>
				{#snippet trailing()}{#if !health.fullScreen}<Button variant="tonal" onclick={() => void ask('fullScreen')}>Allow</Button>{/if}{/snippet}
			</Row>
			<Row label="Running in the background" detail={status?.sleeping ? 'Restricted: the app is put to sleep' : 'Unrestricted'} tone={status?.sleeping ? 'warning' : 'normal'}>
				{#snippet trailing()}{#if status?.sleeping}<Button variant="tonal" onclick={() => void ask('unrestricted')}>Fix</Button>{/if}{/snippet}
			</Row>
		{/if}
		<Row icon="clock" label="Snooze length" detail="{app.prefs.snoozeMinutes} minutes" onclick={() => (snoozeOpen = true)} />
		<Row label="Alarm-style reminders" detail="With the alarm sound, on this phone">
			{#snippet trailing()}<Toggle checked={app.prefs.alarms} label="Alarm-style reminders" onchange={(on) => void setAlarms(on)} />{/snippet}
		</Row>
	</section>

	<section aria-labelledby="h-defaults">
		<h2 id="h-defaults">Event defaults</h2>
		<p class="note">For events whose notes don’t say. Kept in the vault’s Calendars note, so Obsidian and this phone use the same ones.</p>
		<Row icon="bell" label="Reminders" detail={remindersText(false)} onclick={() => (editingDefaults = true)} />
		<Row icon="bell" label="All-day reminders" detail={remindersText(true)} onclick={() => (editingDefaults = true)} />
		<Row dot={app.settings.defaultColor} label="Colour" detail={app.settings.colorBy ? `By ${app.settings.colorBy}; this one when an event has none` : 'The same for every event without its own'} onclick={() => (editingDefaults = true)} />
		{#if !app.calendarsFileId}<p class="note warn">This vault has no Calendars note yet, so these are the defaults. Obsidian creates the note when you open its calendar settings.</p>{/if}
	</section>

	<section aria-labelledby="h-phone">
		<h2 id="h-phone">On this phone</h2>
		<div class="choice">
			<span>Week starts on</span>
			<Segmented label="Week starts on" options={[{ value: 1 as const, label: 'Monday' }, { value: 7 as const, label: 'Sunday' }]} value={app.prefs.weekStart} onchange={(weekStart) => void setPrefs({ weekStart })} />
		</div>
		<div class="choice">
			<span>Clock</span>
			<Segmented label="Clock" options={[{ value: 'auto' as const, label: 'Phone' }, { value: '24h' as const, label: '24-hour' }, { value: '12h' as const, label: '12-hour' }]} value={app.prefs.clock} onchange={(clock) => void setPrefs({ clock })} />
		</div>
	</section>

	{#if placed.length}
		<section aria-labelledby="h-placed">
			<h2 id="h-placed">Your widgets</h2>
			<p class="note">Each one’s look, and what it shows. On Android 12 and later you can also long-press a widget and choose Settings.</p>
			{#each placed as widget (widget.widgetId)}
				{@const same = placed.filter((w) => w.kind === widget.kind)}
				{@const nth = same.length > 1 ? ` ${same.indexOf(widget) + 1}` : ''}
				<Row icon="settings" label={widgetTitle(widget.kind) + nth} onclick={() => void goto(`/widget-settings?widget=${widget.widgetId}`)} />
			{/each}
		</section>
	{/if}

	<section aria-labelledby="h-widgets">
		<h2 id="h-widgets">Add a widget</h2>
		<p class="note">Puts a widget on your home screen. You can also long-press the home screen and choose Widgets.</p>
		<div class="buttons">
			{#each WIDGETS as widget (widget.kind)}
				<Button variant="outline" onclick={() => void addWidget(widget.kind)}>{widget.label}</Button>
			{/each}
		</div>
	</section>

	{#if updates.info?.enabled}
		<section aria-labelledby="h-updates" id="updates">
			<h2 id="h-updates">Updates</h2>
			<Row icon={update.tone === 'available' ? 'info' : 'refresh'} label={update.text} tone={update.tone === 'warning' ? 'warning' : 'normal'} />
			{#if updates.info.latest}
				{@const latest = updates.info.latest}
				{#if releaseNotes}<p class="note release-notes">{releaseNotes}</p>{/if}
				{#if updates.progress}<p class="note" role="status">{progressText(updates.progress)}</p>{/if}
				{#if updates.askedForPermission && !updates.info.canInstall}
					<p class="note warning">Allow “Install unknown apps” for this app in the screen that opened, then come back and tap Install again.</p>
				{/if}
				<div class="buttons">
					<Button disabled={updates.busy} onclick={() => void updates.install()}>{updates.busy ? 'Downloading…' : `Install ${latest.version}`}</Button>
					<Button variant="text" onclick={() => void updates.openPage(latest.page)}>See it on GitHub</Button>
				</div>
			{:else}
				<div class="buttons">
					<Button variant="outline" icon="refresh" disabled={updates.busy} onclick={() => void updates.check(true)}>{updates.busy ? 'Checking…' : 'Check for updates'}</Button>
				</div>
			{/if}
			<p class="note">Updates come from the app’s public releases on GitHub. The first time, Android asks you to allow installing from this app; after that it shows its own Update screen.</p>
		</section>
	{/if}

	{#if status?.flavor === 'direct'}
		<section aria-labelledby="h-donate">
			<h2 id="h-donate">Support the app</h2>
			<p class="note">This free version is donation-ware. If it’s useful to you, a donation keeps it going.</p>
			<div class="buttons"><Button icon="heart" onclick={() => void call('openUrl', { url: DONATE_URL })}>Donate</Button></div>
		</section>
	{/if}

	<section aria-labelledby="h-about" class="about">
		<h2 id="h-about">About</h2>
		<p><strong>Project Oxidian Companion App</strong> {status?.version ?? ''}</p>
		<p>Released by Uidini · for Obsidian</p>
		<p class="note">Obsidian is a trademark of Dynalist Inc. This app is not made by Obsidian.</p>
	</section>
</main>

<DefaultsSheet open={editingDefaults} defaults={defaultsOf(app.settings)} onsave={(defaults) => void saveDefaults(defaults)} onclose={() => (editingDefaults = false)} />

<ChoiceSheet
	open={snoozeOpen}
	title="Snooze length"
	choices={[5, 10, 15, 30, 60].map((m) => ({ value: m, label: `${m} minutes`, selected: app.prefs.snoozeMinutes === m }))}
	onpick={(snoozeMinutes) => {
		snoozeOpen = false
		void setPrefs({ snoozeMinutes })
	}}
	onclose={() => (snoozeOpen = false)}
/>

<ChoiceSheet
	open={confirmUnpair}
	title="Unpair this phone?"
	message="The phone forgets the vault and its copy of your notes. Reminders and widgets stop until you pair again."
	choices={[
		{ value: true, label: 'Unpair', icon: 'close' },
		{ value: false, label: 'Keep it paired', icon: 'check' }
	]}
	onpick={(yes) => (yes ? void unpair() : (confirmUnpair = false))}
	onclose={() => (confirmUnpair = false)}
/>

<style>
	.settings {
		max-width: 720px;
		margin: 0 auto;
		padding: 0 8px calc(40px + var(--safe-bottom));
	}
	section {
		margin-bottom: 20px;
	}
	h2 {
		margin: 16px 16px 4px;
		font-size: 14px;
		font-weight: 700;
		color: var(--primary);
	}
	h3 {
		margin: 12px 16px 0;
		font-size: 13px;
		font-weight: 700;
		color: var(--muted);
	}
	.note {
		margin: 4px 16px 8px;
		font-size: 13px;
		color: var(--muted);
	}
	.note.warn {
		color: var(--warning);
	}
	.release-notes {
		white-space: pre-wrap;
	}
	.note.warning {
		color: var(--warning, inherit);
	}
	.buttons {
		display: flex;
		gap: 8px;
		padding: 8px 16px;
	}
	.warnings {
		display: flex;
		flex-direction: column;
		gap: 8px;
		margin-top: 8px;
	}
	.warning {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 8px;
		padding: 14px 16px;
		border-radius: var(--radius-m);
		background: var(--warning-container);
		color: var(--warning);
	}
	.warning p {
		margin: 0;
	}
	.choice {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 8px 16px;
	}
	.choice span {
		font-size: 14px;
		color: var(--muted);
	}
	.about p {
		margin: 4px 16px;
	}
</style>
