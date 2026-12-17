<!--
	One home-screen widget's settings (`/widget-settings?widget=ID`), opened from the widget's own Settings
	(long-press it) or from Settings · Widgets. A live preview of the widget on top, following every change;
	then how see-through its card is, and each kind's own options: the Schedule widget's days ahead and
	deadlines, the deadline strip's and the month widget's deadlines, the Note widget's note.
-->
<script lang="ts">
	import { goto } from '$app/navigation'
	import { page } from '$app/state'
	import Button from '#lib/components/Button.svelte'
	import Toggle from '#lib/components/Toggle.svelte'
	import { noteNameOf } from '#lib/calendar/entries.ts'
	import { dayOfDate } from '#lib/calendar/now.ts'
	import { DEFAULT_DAILY_FORMAT, dailyNotePath, seesPath } from '#lib/settings/daily-note.ts'
	import WidgetPreview from '#lib/settings/previews/WidgetPreview.svelte'
	import ChoiceChips from '#lib/settings/ui/ChoiceChips.svelte'
	import LineField from '#lib/settings/ui/LineField.svelte'
	import SettingRow from '#lib/settings/ui/SettingRow.svelte'
	import SettingsGroup from '#lib/settings/ui/SettingsGroup.svelte'
	import SettingsPage from '#lib/settings/ui/SettingsPage.svelte'
	import Slider from '#lib/settings/ui/Slider.svelte'
	import Stepper from '#lib/settings/ui/Stepper.svelte'
	import {
		alwaysRingsText,
		DAY_CHOICES,
		DEADLINE_SOURCE_TEXT,
		type DeadlineSwitch,
		MAX_CHOICES,
		MONTH_STYLE_CHOICES,
		monthStyleText,
		nearestChoice,
		nearestDayChoice,
		overdueFirstText,
		STYLE_CHOICES,
		timeUsedText,
		urgencyText,
		WITHIN_CHOICES,
		widgetIdFrom,
		widgetTitle
	} from '#lib/settings/widget-options.ts'
	import { WidgetSettings } from '#lib/settings/widget-options.svelte.ts'
	import { app } from '#lib/state.svelte.ts'

	// Per widget id, not made once: with the app already open, a second widget's Settings arrives as a new
	// `?widget=` on this same page, which SvelteKit keeps; it must show and change THAT widget.
	const widgetId = $derived(widgetIdFrom(page.url))
	// A new instance only when the id changes (a number compares by value), not on every address change.
	const settings = $derived(new WidgetSettings(widgetId))
	$effect(() => {
		void settings.load()
	})

	/** The options as shown now (the slider and deadline choices run ahead of the saved ones), for the preview. */
	const shown = $derived(settings.options ? { ...settings.options, opacity: settings.opacity, deadlines: settings.deadlines } : null)

	/** The daily note's folder and date format being typed; saved when a field is left. */
	let folder = $state('')
	let format = $state('')
	$effect(() => {
		const note = settings.options?.note
		folder = note?.kind === 'daily' ? note.folder : ''
		format = note?.kind === 'daily' ? note.format : DEFAULT_DAILY_FORMAT
	})
	const SOURCES = [
		{ value: 'note' as const, label: 'A note' },
		{ value: 'daily' as const, label: 'Daily note' }
	]

	/** "Due within" with its unit on the first chip only, as the row of numbers reads ("7 days 14 30 …"). */
	const WITHIN_CHIPS = WITHIN_CHOICES.map((c, i) => ({ value: c.value as number, label: i === 0 ? `${c.label} days` : c.label }))
	const PROGRESS_CHIPS = [
		{ value: 'used' as const, label: 'Time used' },
		{ value: 'left' as const, label: 'Time left' }
	]
	const COLOUR_CHIPS = [
		{ value: 'urgency' as const, label: 'Urgency' },
		{ value: 'note' as const, label: 'Note’s colour' }
	]

	const pick = () => void goto(`/pick-note?widget=${settings.widgetId}`)
	const saveDaily = () => void settings.setNoteSource(folder, format.trim() || DEFAULT_DAILY_FORMAT)
</script>

{#snippet deadlineSwitch(key: DeadlineSwitch, label: string, detail: string)}
	<SettingRow {label} {detail}>
		{#snippet trailing()}<Toggle checked={settings.deadlines[key]} {label} onchange={(on) => void settings.setDeadline(key, on)} />{/snippet}
	</SettingRow>
{/snippet}

{#snippet within()}
	<SettingRow label="Include deadlines due within">
		<ChoiceChips label="Include deadlines due within, in days" options={WITHIN_CHIPS} value={nearestChoice(WITHIN_CHOICES, settings.deadlines.within)} onchange={(days) => void settings.setDeadline('within', days)} />
	</SettingRow>
{/snippet}

<SettingsPage title={settings.options ? widgetTitle(settings.options.kind) : 'Widget'} onback={() => (history.length > 1 ? history.back() : void goto('/'))}>
	{#if settings.error}
		<p class="error" role="alert">{settings.error}</p>
	{:else if settings.options && shown}
		{@const options = settings.options}
		<div class="preview"><WidgetPreview options={shown} /></div>

		<SettingsGroup title="Look">
			<SettingRow label="Background">
				{#snippet trailing()}<span class="value">{settings.opacity}%</span>{/snippet}
				<Slider
					label="Background"
					min={0}
					max={100}
					step={5}
					value={settings.opacity}
					valueText="{settings.opacity}%"
					ends={['Text only', 'Solid card']}
					oninput={(value) => (settings.opacity = value)}
					onchange={(opacity) => void settings.save({ opacity })}
				/>
			</SettingRow>
		</SettingsGroup>

		{#if options.kind === 'list'}
			{@const deadlines = settings.deadlines}
			<SettingsGroup title="Days">
				<SettingRow label="Days ahead" detail="Today included">
					<ChoiceChips label="Days ahead" options={DAY_CHOICES} value={nearestDayChoice(options.days)} onchange={(days) => void settings.save({ days })} />
				</SettingRow>
			</SettingsGroup>

			<SettingsGroup title="Deadlines" footer={DEADLINE_SOURCE_TEXT}>
				{@render deadlineSwitch('show', 'Deadlines section', deadlines.show ? 'Shown above the days' : 'Off: a deadline still shows its countdown on the day it’s due')}
				{#if deadlines.show}
					<SettingRow label="Style">
						<ChoiceChips label="Bars or rings" options={STYLE_CHOICES} value={deadlines.style} onchange={(style) => void settings.setDeadline('style', style)} />
					</SettingRow>
					{#if deadlines.style === 'bars'}
						<SettingRow label="Show up to" detail="The rest fold into “+2 more”">
							{#snippet trailing()}<Stepper label="Bars shown" value={deadlines.max} min={MAX_CHOICES[0].value} max={MAX_CHOICES[MAX_CHOICES.length - 1].value} onchange={(max) => void settings.setDeadline('max', max)} />{/snippet}
						</SettingRow>
					{/if}
				{/if}
				<!-- Off, the due days' countdowns still follow "Due within", so it stays. -->
				{@render within()}
				{#if deadlines.show}
					<SettingRow label="Progress shows" detail={timeUsedText(deadlines.timeUsed)}>
						<ChoiceChips label="Progress shows" options={PROGRESS_CHIPS} value={deadlines.timeUsed ? 'used' : 'left'} onchange={(v) => void settings.setDeadline('timeUsed', v === 'used')} />
					</SettingRow>
					<SettingRow label="Colour" detail={urgencyText(deadlines.urgency)}>
						<ChoiceChips label="Colour" options={COLOUR_CHIPS} value={deadlines.urgency ? 'urgency' : 'note'} onchange={(v) => void settings.setDeadline('urgency', v === 'urgency')} />
					</SettingRow>
					{@render deadlineSwitch('overdueFirst', 'Overdue on top', overdueFirstText(deadlines.overdueFirst))}
				{/if}
			</SettingsGroup>
		{/if}

		{#if options.kind === 'strip'}
			{@const deadlines = settings.deadlines}
			<SettingsGroup title="Deadlines" footer={DEADLINE_SOURCE_TEXT}>
				{@render within()}
				{@render deadlineSwitch('overdueFirst', 'Overdue first', overdueFirstText(deadlines.overdueFirst))}
				{@render deadlineSwitch('alwaysRings', 'Always show rings', alwaysRingsText(deadlines.alwaysRings))}
				{@render deadlineSwitch('timeUsed', 'Show time used', timeUsedText(deadlines.timeUsed))}
				{@render deadlineSwitch('urgency', 'Colour by urgency', urgencyText(deadlines.urgency))}
			</SettingsGroup>
		{/if}

		{#if options.kind === 'month'}
			<SettingsGroup title="Deadlines" footer={settings.deadlines.show ? monthStyleText(settings.deadlines.monthStyle) : null}>
				{@render deadlineSwitch('show', 'Show deadlines', settings.deadlines.show ? 'Marked on the month' : 'The month shows only its days and events')}
				{#if settings.deadlines.show}
					<SettingRow label="Style">
						<ChoiceChips label="How deadlines show" options={MONTH_STYLE_CHOICES} value={settings.deadlines.monthStyle} onchange={(style) => void settings.setDeadline('monthStyle', style)} />
					</SettingRow>
				{/if}
			</SettingsGroup>
		{/if}

		{#if options.kind === 'note'}
			{@const note = options.note}
			<SettingsGroup title="Shows" footer={note?.kind === 'daily' ? 'The same folder and format as Obsidian’s Daily notes. Text in [brackets] is kept as written.' : null}>
				<SettingRow label="Shows">
					<ChoiceChips
						label="What the widget shows"
						options={SOURCES}
						value={note?.kind === 'daily' ? 'daily' : 'note'}
						onchange={(source) => void settings.setNoteSource(folder, source === 'daily' ? format.trim() || DEFAULT_DAILY_FORMAT : null)}
					/>
				</SettingRow>
				{#if note?.kind === 'daily'}
					{@const today = dailyNotePath(folder, format || DEFAULT_DAILY_FORMAT, dayOfDate(new Date()))}
					{@const folders = app.status?.pairing?.folders ?? []}
					<LineField label="Folder" placeholder="The vault’s top folder" bind:value={folder} onchange={saveDaily} />
					<LineField label="Date format" bind:value={format} hint="Today: {today}" onchange={saveDaily} />
					{#if !seesPath(today, folders)}
						<p class="error" role="alert">This phone can’t see that folder, so the widget can’t show the note. It sees {folders.join(', ')}; add the folder to this phone in Obsidian, or use one of these.</p>
					{/if}
				{:else if note?.kind === 'note'}
					<SettingRow icon="notes" label={noteNameOf(note.path)} detail="Tap to pick another note" onclick={pick} />
					<SettingRow icon="close" label="Clear" detail="The widget shows a Pick a note button" onclick={() => void settings.setNoteSource('', null)} />
				{:else}
					<div class="pick"><Button wide variant="tonal" icon="notes" onclick={pick}>Pick a note</Button></div>
				{/if}
			</SettingsGroup>
		{/if}
	{/if}
</SettingsPage>

<style>
	.preview {
		margin-top: 16px;
	}
	.value {
		font-size: 15px;
		color: var(--primary);
		font-variant-numeric: tabular-nums;
	}
	.pick {
		padding: 16px 22px;
	}
	.error {
		margin: 0;
		padding: 14px 22px;
		color: var(--danger);
	}
</style>
