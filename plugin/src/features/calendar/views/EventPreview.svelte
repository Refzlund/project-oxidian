<!--
	An event's preview, opened by clicking it: when, how it repeats, its reminders, the properties its
	view's Properties menu picked (one "name: value" row each, @oxidian/calendar views/view-properties.ts) and its
	place. Its title (or Enter) opens the note; Delete sits by the close button, apart from Open note
	and Edit. Changes go through the calendar host.
-->
<script lang="ts">
	import { noteKey, remindersOf } from '@oxidian/calendar'
	import { icon } from './icon'
	import EntryTitle from './EntryTitle.svelte'
	import InkPicture from './InkPicture.svelte'
	import KeyHint from './KeyHint.svelte'
	import { placeOfEvent, showOnMap } from './map-link'
	import type { CalendarModel } from './model.svelte'
	import type { Shown } from './occurrences'
	import { remindersText, repeatText, whenText } from './format'
	import { deadlineWords, taskCount } from './deadlines'
	import { markDone } from '../editor/mark-done'

	interface Props {
		model: CalendarModel
		shown: Shown
	}

	let { model, shown }: Props = $props()

	const event = $derived(shown.entry.event)
	const repeat = $derived(repeatText(event.rule))
	// A calendar-repeated entry (a birthday) rings only its rules' reminders: its note's own never ring.
	const own = $derived(event.ink || shown.entry.pattern ? null : remindersText(remindersOf(event, model.settings.defaultReminders)))
	const ruled = $derived(shown.entry.ruleReminders?.length ? `${remindersText(shown.entry.ruleReminders)} (from a rule)` : null)
	const reminders = $derived([own, ruled].filter(Boolean).join(' · ') || null)
	const place = $derived(placeOfEvent(model.plugin, shown.entry.file, shown.entry.keys.location))
	// A problem names a standard property (`End`); the note may call it something else (`End Date`).
	const problemProps = $derived([...new Set(event.problems.map((p) => noteKey(p.prop, shown.entry.keys, shown.entry.names)))])

	// An entry its calendar repeats (@oxidian/calendar views/pattern.ts) can only be opened: its repetitions aren't in its note.
	const readOnly = $derived(!!shown.entry.pattern)
	// The calendar it was brought in from, and whether its repeating comes from that calendar.
	const source = $derived(shown.entry.from ? `From ${shown.entry.from}` : null)

	// The deadline this occurrence is due for, and how the pop-up words it (Arthur's design, 2026-12-16).
	const deadline = $derived(model.deadlineOf(shown))
	const words = $derived(deadline && deadlineWords(deadline, model.zone, Number(model.today.slice(0, 4))))
	const urgency = $derived(deadline?.color ?? 'var(--text-muted)')
	const tasks = $derived(deadline ? taskCount(model.app.metadataCache.getFileCache(shown.entry.file)?.listItems) : null)
	/** The ring's circumference (r = 15). */
	const CIRCLE = 2 * Math.PI * 15

	const close = () => (model.popover = null)
	// Only a one-off can be marked done here: `Done` on a repeating note would end every later repetition's
	// deadline too, and there's nowhere to mark one repetition done (review, 2026-12-16).
	const canMarkDone = $derived(!!deadline && event.rule === null && !shown.entry.pattern)
	const done = () => {
		const { entry } = shown
		close()
		void markDone(model.app, entry.file, entry.names, entry.event.title)
	}
	// → GOTCHA: read `shown` BEFORE closing. The parent passes it as a getter over `model.popover`, so
	//   after `close()` it throws, and Edit and Delete did nothing (found in Obsidian, not by the tests).
	const edit = () => {
		const { entry, occurrence } = shown
		close()
		model.host.editEvent(entry, occurrence)
	}
	const remove = () => {
		const { entry, occurrence } = shown
		close()
		void model.host.deleteOccurrence(entry, occurrence)
	}
</script>

<div class="oxc-preview">
	<div class="oxc-preview-head">
		<span class="oxc-preview-swatch" style:background={shown.color}></span>
		<button class="oxc-preview-title" title="Open note" onclick={(e) => model.openNote(shown.entry.file, e)}><EntryTitle text={event.ink ? 'Handwriting' : event.title || '(No title)'} style={shown.entry.style} /></button>
		{#if !readOnly}<button class="oxc-preview-delete" onclick={remove}><span {@attach icon('lucide-trash-2')}></span>Delete</button>{/if}
		<button class="clickable-icon" aria-label="Close" onclick={close} {@attach icon('lucide-x')}></button>
	</div>

	{#if deadline && words}
		<div class="oxc-preview-deadline">
			<div class="oxc-preview-due">
				{#if deadline.stage === 'overdue'}<span class="oxc-preview-late">{words.line}</span>{:else}<span style:color={urgency}>{words.line}</span>{/if}
			</div>
			<svg class="oxc-preview-ring" viewBox="0 0 36 36" width="44" height="44" aria-hidden="true">
				<circle cx="18" cy="18" r="15" class="oxc-ring-track" />
				<circle cx="18" cy="18" r="15" class="oxc-ring-arc" stroke={urgency} stroke-dasharray="{deadline.progress * CIRCLE} {CIRCLE}" />
				<text x="18" y="18" dominant-baseline="central" text-anchor="middle" class="oxc-ring-text" fill={urgency}>{words.ring}</text>
			</svg>
		</div>
		<div class="oxc-preview-leadup">
			<span>{words.leadUp}</span>
			<span>{words.used}</span>
		</div>
		<div class="oxc-preview-track"><span style:width="{Math.round(deadline.progress * 100)}%" style:background={urgency}></span></div>
		{#if tasks}
			<div class="oxc-preview-line"><span class="oxc-preview-icon" {@attach icon('lucide-square-check')}></span>{tasks.done} of {tasks.total} tasks</div>
		{/if}
	{/if}

	<div class="oxc-preview-line">{whenText(shown.occurrence, model.options.hour12)}</div>
	{#if repeat}
		<div class="oxc-preview-line"><span class="oxc-preview-icon" {@attach icon('lucide-repeat')}></span>{repeat}{shown.occurrence.changed ? ' (this one changed)' : ''}{readOnly ? ', set by the calendar' : ''}</div>
	{/if}
	{#if source}
		<div class="oxc-preview-line"><span class="oxc-preview-icon" {@attach icon('lucide-calendar-plus')}></span>{source}</div>
	{/if}
	{#if reminders}
		<div class="oxc-preview-line"><span class="oxc-preview-icon" {@attach icon('lucide-bell')}></span>{reminders}</div>
	{/if}
	{#each shown.entry.propertyRows ?? [] as row (row.id)}
		<div class="oxc-preview-line">
			<span class="oxc-preview-icon" {@attach icon('lucide-list')}></span>
			<span class="oxc-preview-value"><span class="oxc-preview-name">{row.label}:</span> {row.value}</span>
		</div>
	{/each}
	{#if place}
		<div class="oxc-preview-line">
			<span class="oxc-preview-icon" {@attach icon('lucide-map-pin')}></span>
			<span class="oxc-preview-place">{place.label}</span>
		</div>
		{#if place.place}
			{@const where = place.place}
			<button class="oxc-preview-map mod-muted" onclick={() => void showOnMap(model.plugin, where)}>
				<span {@attach icon('lucide-map')}></span>Show on map
			</button>
		{/if}
	{/if}
	{#if event.ink}
		<div class="oxc-preview-ink"><InkPicture ink={model.ink} file={shown.entry.file} label="Handwriting" /></div>
	{/if}
	{#if event.problems.length}
		<div class="oxc-preview-problem">
			<span class="oxc-preview-icon" {@attach icon('lucide-alert-triangle')}></span>
			Some properties couldn't be read: {problemProps.join(', ')}
		</div>
	{/if}

	<div class="oxc-preview-actions">
		<button onclick={(e) => model.openNote(shown.entry.file, e)}><span {@attach icon('lucide-file-text')}></span>Open note<KeyHint /></button>
		{#if canMarkDone}<button onclick={done}><span {@attach icon('lucide-check')}></span>Mark done</button>{/if}
		{#if !readOnly}<button onclick={edit}><span {@attach icon('lucide-pencil')}></span>Edit</button>{/if}
	</div>
</div>

<style>
	.oxc-preview {
		display: flex;
		flex-direction: column;
		gap: var(--size-4-2);
		font-size: var(--font-ui-small);
	}
	/* Swatch, title (with its icons), Delete and close all centred on one line (Arthur, 2026-12-16). */
	.oxc-preview-head {
		display: flex;
		align-items: center;
		gap: var(--size-4-2);
	}
	.oxc-preview-swatch {
		flex: none;
		width: 14px;
		height: 14px;
		border-radius: var(--radius-s);
	}
	/* A button that reads as the heading; it underlines on hover, as a link to the note. */
	.oxc-preview-title {
		flex: 1;
		min-width: 0;
		height: auto;
		padding: 0;
		background: none;
		box-shadow: none;
		border: none;
		justify-content: flex-start;
		text-align: left;
		white-space: normal;
		color: var(--text-normal);
		font-size: var(--font-ui-large);
		font-weight: var(--font-semibold);
		line-height: 1.3;
		overflow-wrap: anywhere;
		cursor: var(--cursor-link);
	}
	.oxc-preview-title:hover {
		background: none;
		text-decoration: underline;
	}
	/* Secondary and in the warning colour: a border and text, no fill. */
	.oxc-preview-delete {
		flex: none;
		display: inline-flex;
		align-items: center;
		gap: var(--size-4-1);
		height: auto;
		padding: 2px var(--size-4-2);
		background: transparent;
		box-shadow: none;
		border: 1px solid var(--text-error);
		color: var(--text-error);
		font-size: var(--font-ui-smaller);
		--icon-size: var(--icon-xs);
	}
	.oxc-preview-delete:hover {
		background: rgba(var(--color-red-rgb), 0.1);
	}
	.oxc-preview-line {
		display: flex;
		align-items: center;
		gap: var(--size-4-2);
		color: var(--text-normal);
	}
	.oxc-preview-icon {
		display: inline-flex;
		color: var(--text-muted);
		--icon-size: var(--icon-s);
	}
	.oxc-preview-place,
	.oxc-preview-value {
		overflow-wrap: anywhere;
	}
	.oxc-preview-name {
		color: var(--text-muted);
	}
	.oxc-preview-map {
		align-self: flex-start;
		display: inline-flex;
		gap: var(--size-4-1);
		align-items: center;
		margin-left: calc(var(--icon-s) + var(--size-4-2));
		--icon-size: var(--icon-xs);
	}
	.oxc-preview-ink {
		height: 120px;
		border: 1px solid var(--background-modifier-border);
		border-radius: var(--radius-s);
		padding: var(--size-4-1);
	}
	.oxc-preview-problem {
		display: flex;
		gap: var(--size-4-2);
		align-items: center;
		color: var(--text-warning);
	}
	/* The deadline: its countdown line in the urgency colour and its ring, the lead-up and how much is used. */
	.oxc-preview-deadline {
		display: flex;
		align-items: center;
		gap: var(--size-4-2);
	}
	.oxc-preview-due {
		flex: 1;
		font-weight: var(--font-semibold);
	}
	/* Overdue: only this solid pill is red; the entry keeps its own colour. */
	.oxc-preview-late {
		display: inline-block;
		padding: 1px 8px;
		border-radius: 10px;
		background: #ff4d5e;
		color: #ffffff;
	}
	.oxc-preview-ring {
		flex: none;
	}
	.oxc-ring-track {
		fill: none;
		stroke: color-mix(in srgb, var(--text-muted) 25%, transparent);
		stroke-width: 3.5;
	}
	.oxc-ring-arc {
		fill: none;
		stroke-width: 3.5;
		stroke-linecap: round;
		transform: rotate(-90deg);
		transform-origin: 18px 18px;
	}
	.oxc-ring-text {
		font-size: 9px;
		font-weight: 700;
	}
	.oxc-preview-leadup {
		display: flex;
		justify-content: space-between;
		gap: var(--size-4-2);
		color: var(--text-muted);
		font-size: var(--font-ui-smaller);
	}
	.oxc-preview-track {
		height: 4px;
		border-radius: 2px;
		background: color-mix(in srgb, var(--text-muted) 25%, transparent);
		overflow: hidden;
	}
	.oxc-preview-track span {
		display: block;
		height: 100%;
	}
	.oxc-preview-actions {
		display: flex;
		flex-wrap: wrap;
		gap: var(--size-4-2);
		margin-top: var(--size-4-1);
	}
	.oxc-preview-actions button {
		display: inline-flex;
		align-items: center;
		gap: var(--size-4-1);
		--icon-size: var(--icon-xs);
	}
</style>
