<!--
	One home-screen widget's settings (`/widget-settings?widget=ID`), opened from the widget's own
	Settings (long-press it): how see-through its card is, and for the list widget how many days ahead
	it shows. A Note widget can also change its note here. The list widget, the deadline strip and the
	month widget each have their own Deadlines options.
-->
<script lang="ts">
	import { goto } from '$app/navigation'
	import { page } from '$app/state'
	import Button from '#lib/components/Button.svelte'
	import Row from '#lib/components/Row.svelte'
	import Segmented from '#lib/components/Segmented.svelte'
	import Toggle from '#lib/components/Toggle.svelte'
	import TopBar from '#lib/components/TopBar.svelte'
	import {
		alwaysRingsText,
		DAY_CHOICES,
		DEADLINE_SOURCE_TEXT,
		type DeadlineSwitch,
		daysText,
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
		widgetTitle,
		withinText
	} from '#lib/settings/widget-options.ts'
	import { WidgetSettings } from '#lib/settings/widget-options.svelte.ts'
	import { DEFAULT_DAILY_FORMAT, dailyNotePath, seesPath } from '#lib/settings/daily-note.ts'
	import { app } from '#lib/state.svelte.ts'
	import { dayOfDate } from '#lib/calendar/now.ts'
	import { noteNameOf } from '#lib/calendar/entries.ts'

	// Per widget id, not made once: with the app already open, a second widget's Settings arrives as a new
	// `?widget=` on this same page, which SvelteKit keeps; it must show and change THAT widget.
	const widgetId = $derived(widgetIdFrom(page.url))
	// A new instance only when the id changes (a number compares by value), not on every address change.
	const settings = $derived(new WidgetSettings(widgetId))
	$effect(() => {
		void settings.load()
	})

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

	const back = () => (history.length > 1 ? history.back() : void goto('/'))
</script>

{#snippet deadlineSwitch(key: DeadlineSwitch, label: string, detail: string)}
	<Row {label} {detail}>
		{#snippet trailing()}<Toggle checked={settings.deadlines[key]} {label} onchange={(on) => void settings.setDeadline(key, on)} />{/snippet}
	</Row>
{/snippet}

{#snippet within()}
	<div class="choice">
		<span class="name">Due within (days)</span>
		<Segmented label="Due within, in days" options={WITHIN_CHOICES} value={nearestChoice(WITHIN_CHOICES, settings.deadlines.within)} onchange={(days) => void settings.setDeadline('within', days)} />
	</div>
	<p class="note">{withinText(settings.deadlines.within)}</p>
{/snippet}

<TopBar title={settings.options ? widgetTitle(settings.options.kind) : 'Widget'} onback={back} />

<main class="widget-settings">
	{#if settings.error}
		<p class="error" role="alert">{settings.error}</p>
	{:else if settings.options}
		{@const options = settings.options}
		<section aria-labelledby="h-look">
			<h2 id="h-look">Look</h2>
			<label class="slider">
				<span class="name">Background</span>
				<span class="value">{settings.opacity}%</span>
				<input
					type="range"
					min="0"
					max="100"
					step="5"
					aria-label="Background opacity"
					bind:value={settings.opacity}
					onchange={() => void settings.save({ opacity: settings.opacity })}
				/>
			</label>
			<div class="preview" aria-hidden="true">
				<div class="card" style:background="rgba(28, 27, 31, {settings.opacity / 100})">
					<strong>Today</strong>
					<span><i></i>09:00 Standup</span>
				</div>
			</div>
			<p class="note">0% shows only the text over your wallpaper; 100% is a solid card.</p>
		</section>

		{#if options.kind === 'list'}
			<section aria-labelledby="h-days">
				<h2 id="h-days">Days ahead</h2>
				<div class="choice">
					<Segmented label="Days ahead" options={DAY_CHOICES} value={nearestDayChoice(options.days)} onchange={(days) => void settings.save({ days })} />
				</div>
				<p class="note">{daysText(options.days)}</p>
			</section>

			{@const deadlines = settings.deadlines}
			<section aria-labelledby="h-deadlines">
				<h2 id="h-deadlines">Deadlines</h2>
				{@render deadlineSwitch('show', 'Show deadlines', deadlines.show ? 'A section above the days.' : 'No section; a deadline still shows its countdown on the day it’s due.')}
				{#if deadlines.show}
					<div class="choice">
						<Segmented label="Bars or rings" options={STYLE_CHOICES} value={deadlines.style} onchange={(style) => void settings.setDeadline('style', style)} />
					</div>
					{#if deadlines.style === 'bars'}
						<div class="choice">
							<span class="name">Show up to</span>
							<Segmented label="Show up to this many bars" options={MAX_CHOICES} value={nearestChoice(MAX_CHOICES, deadlines.max)} onchange={(max) => void settings.setDeadline('max', max)} />
						</div>
						<p class="note">Any more fold into “+2 more”.</p>
					{:else}
						<p class="note">Every deadline as a ring, in one row.</p>
					{/if}
					{@render within()}
					{@render deadlineSwitch('timeUsed', 'Show time used', timeUsedText(deadlines.timeUsed))}
					{@render deadlineSwitch('urgency', 'Colour by urgency', urgencyText(deadlines.urgency))}
					{@render deadlineSwitch('overdueFirst', 'Overdue on top', overdueFirstText(deadlines.overdueFirst))}
					<p class="note">{DEADLINE_SOURCE_TEXT}</p>
				{:else}
					<!-- Off, the due days' countdowns still follow "Due within", so it stays. -->
					{@render within()}
				{/if}
			</section>
		{/if}

		{#if options.kind === 'strip'}
			{@const deadlines = settings.deadlines}
			<section aria-labelledby="h-deadlines">
				<h2 id="h-deadlines">Deadlines</h2>
				{@render within()}
				{@render deadlineSwitch('overdueFirst', 'Overdue first', overdueFirstText(deadlines.overdueFirst))}
				{@render deadlineSwitch('alwaysRings', 'Always show rings', alwaysRingsText(deadlines.alwaysRings))}
				{@render deadlineSwitch('timeUsed', 'Show time used', timeUsedText(deadlines.timeUsed))}
				{@render deadlineSwitch('urgency', 'Colour by urgency', urgencyText(deadlines.urgency))}
				<p class="note">{DEADLINE_SOURCE_TEXT}</p>
			</section>
		{/if}

		{#if options.kind === 'month'}
			<section aria-labelledby="h-deadlines">
				<h2 id="h-deadlines">Deadlines</h2>
				{@render deadlineSwitch('show', 'Show deadlines', settings.deadlines.show ? 'Deadlines are marked on the month, in the style below.' : 'The month shows only its days and events.')}
				{#if settings.deadlines.show}
					<div class="choice">
						<Segmented label="How deadlines show" options={MONTH_STYLE_CHOICES} value={settings.deadlines.monthStyle} onchange={(style) => void settings.setDeadline('monthStyle', style)} />
					</div>
					<p class="note">{monthStyleText(settings.deadlines.monthStyle)}</p>
				{/if}
			</section>
		{/if}

		{#if options.kind === 'note'}
			{@const note = options.note}
			{@const pick = () => void goto(`/pick-note?widget=${settings.widgetId}`)}
			<section aria-labelledby="h-note">
				<h2 id="h-note">Shows</h2>
				<div class="choice">
					<Segmented
						label="What the widget shows"
						options={SOURCES}
						value={note?.kind === 'daily' ? 'daily' : 'note'}
						onchange={(source) => {
							// Only a real switch: tapping the choice already shown must not clear the picked note.
							if (source === (note?.kind === 'daily' ? 'daily' : 'note')) return
							void settings.setNoteSource(folder, source === 'daily' ? format.trim() || DEFAULT_DAILY_FORMAT : null)
						}}
					/>
				</div>
				{#if note?.kind === 'daily'}
					{@const save = () => void settings.setNoteSource(folder, format.trim() || DEFAULT_DAILY_FORMAT)}
					<label class="pattern">
						<span class="name">Folder</span>
						<input type="text" autocapitalize="off" spellcheck="false" placeholder="The vault’s top folder" bind:value={folder} onchange={save} />
					</label>
					<label class="pattern">
						<span class="name">Date format</span>
						<input type="text" autocapitalize="off" spellcheck="false" bind:value={format} onchange={save} />
					</label>
					{@const today = dailyNotePath(folder, format || DEFAULT_DAILY_FORMAT, dayOfDate(new Date()))}
					{@const folders = app.status?.pairing?.folders ?? []}
					<p class="note">Today: <strong>{today}</strong></p>
					{#if !seesPath(today, folders)}
						<p class="error" role="alert">This phone can’t see that folder, so the widget can’t show the note. It sees {folders.join(', ')}; add the folder to this phone in Obsidian, or use one of these.</p>
					{/if}
					<p class="note">As in Obsidian’s Daily notes settings, for example the folder <code>Calendar/Notes</code> with the format <code>DD. MMM YYYY</code>. Text in [brackets] is kept as written.</p>
				{:else if note?.kind === 'note'}
					<Row icon="notes" label={noteNameOf(note.path)} detail="Tap to pick another note" onclick={pick} />
					<Row icon="close" label="Clear" detail="The widget shows a Pick a note button" onclick={() => void settings.setNoteSource('', null)} />
				{:else}
					<div class="pick"><Button icon="notes" onclick={pick}>Pick a note</Button></div>
					<p class="note">Nothing is picked: the widget shows a Pick a note button.</p>
				{/if}
			</section>
		{/if}
	{/if}
</main>

<style>
	.widget-settings {
		max-width: 720px;
		margin: 0 auto;
		padding: 0 8px calc(32px + var(--safe-bottom));
	}
	section {
		margin-bottom: 20px;
	}
	h2 {
		margin: 16px 16px 4px;
		font-size: 14px;
		font-weight: 700;
		color: var(--muted);
	}
	.slider {
		display: grid;
		grid-template-columns: 1fr auto;
		gap: 6px 12px;
		padding: 8px 16px;
	}
	.slider .name {
		font-size: 16px;
	}
	.slider .value {
		font-variant-numeric: tabular-nums;
		color: var(--muted);
	}
	.slider input {
		grid-column: 1 / -1;
		width: 100%;
		min-height: 40px;
		accent-color: var(--accent, currentColor);
	}
	/* A small widget card over a stand-in wallpaper, at the chosen opacity. */
	.preview {
		margin: 4px 16px;
		padding: 16px;
		border-radius: 16px;
		background: linear-gradient(135deg, #3a6186, #89253e);
	}
	.card {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 10px 12px;
		border-radius: 14px;
		color: #f2f2f2;
		font-size: 14px;
	}
	.card i {
		display: inline-block;
		width: 3px;
		height: 14px;
		margin-right: 8px;
		border-radius: 2px;
		background: #4f6bed;
		vertical-align: middle;
	}
	.choice {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 8px 16px;
	}
	.choice .name {
		font-size: 16px;
	}
	.pattern {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 8px 16px;
	}
	.pattern input {
		min-height: 44px;
		padding: 0 12px;
		border: 1px solid var(--outline, currentColor);
		border-radius: 10px;
		background: transparent;
		color: inherit;
		font-size: 16px;
	}
	.pick {
		padding: 8px 16px;
	}
	.note {
		margin: 4px 16px 8px;
		font-size: 13px;
		color: var(--muted);
	}
	.error {
		margin: 16px;
		color: var(--danger, inherit);
	}
</style>
