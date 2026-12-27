<!--
	The event editor, laid out like Samsung Calendar's form: title and colour, all
	day, start → end, location, reminders, repeat (with its pauses and
	changes), notes. It only edits an `EventForm`; event-modal.ts saves it.

	→ Enter saves (outside the notes box and open suggestion lists), Ctrl/Cmd+Enter saves a new event
	  and opens its note (from the notes box too), Escape cancels.
	→ On a phone the field being typed in is scrolled into view above the keyboard.
-->
<script lang="ts" module>
	import type { ComponentProps } from 'svelte'
	import LocationPropertyEditor from '../../locations/LocationPropertyEditor.svelte'

	/** The Location editor's props, apart from its value. */
	export type LocationFieldProps = Omit<ComponentProps<typeof LocationPropertyEditor>, 'value'>
</script>

<script lang="ts">
	import { formatChange, formatRule, isZone, parseChange, parseClock, parsePause, parseRule, unusedExceptions } from '@oxidian/calendar'
	import { untrack } from 'svelte'
	import { swatchSection } from '../../../shared/picker-swatches'
	import { StyleMenus } from '../../../shared/style-menu'
	import { pickerMenu } from '../../../shared/visual-picker'
	import Toggle from '../../../ui/Toggle.svelte'
	import { icon } from '../views/icon'
	import KeyHint from '../views/KeyHint.svelte'
	import { chosenColor, colorChoices, colorCss, colorLabel, CUSTOM_COLOR, storedColor } from './event-colors'
	import ChangeAdder from './ChangeAdder.svelte'
	import { formEvent, lengthText, timesProblem, withStart, type EventForm } from './event-form'
	import ListField from './ListField.svelte'
	import PauseAdder from './PauseAdder.svelte'
	import ReminderAdder from './ReminderAdder.svelte'
	import { isReminderText } from './reminder-choices'
	import RepeatBuilder from './RepeatBuilder.svelte'
	import { deadlineHint } from './deadline-choices'
	import { CUSTOM_DEADLINE, DEADLINE_PRESETS, deadlineChoice, NO_DEADLINE, parseDeadline } from '@oxidian/calendar'
	import { choiceFor, CUSTOM, followStart, modelFromRule, repeatChoices, repeatPresets, ruleFromModel } from './repeat-model'

	interface Props {
		/** The form as opened. */
		initial: EventForm
		isNew: boolean
		/** Opened at one repetition of a repeating event: "Make this one its own note" is offered. */
		atOccurrence: boolean
		/** The colour the event has without a `Color` of its own (its view's Colour by, else the default). */
		automaticColor: string
		/** The words for the reminders an event gets without its own. */
		defaultsFor: (allDay: boolean) => { words: string; entries: string[] }
		/** The note's name, for reading the form back as an event. */
		noteName: string
		/** The start of an existing note's text. */
		preview: Promise<string> | null
		/** Every zone this device knows, for the Time zone field. */
		zones: string[]
		/** Makes the Location editor's props, given how to store a place; null for a plain text field. */
		location: ((store: (address: string, coordinates: string | null | undefined) => void) => LocationFieldProps) | null
		mobile: boolean
		/** Saves, and with `open` opens the note afterwards; resolves to whether the editor may close. */
		onsave: (form: EventForm, open: boolean) => Promise<boolean>
		oncancel: () => void
		/** Splits the occurrence off into its own note (with the edits so far). */
		onsplit: ((form: EventForm) => void) | null
		/** Opens the note in full. */
		onopen: (() => void) | null
		/** Called with the form on every change (and once at first), for the views to draw it; null for none. */
		onform?: ((form: EventForm) => void) | null
		/**
		 * Writes by hand on a day instead of making an event (the one-day writer), given the form as it is so
		 * the modal can ask before dropping what was typed; null to not offer it.
		 */
		onwrite?: ((day: string, form: EventForm) => void) | null
	}

	let { initial, isNew, atOccurrence, automaticColor, defaultsFor, noteName, preview, zones, location, mobile, onsave, oncancel, onsplit, onopen, onform = null, onwrite = null }: Props = $props()

	let form = $state<EventForm>(untrack(() => structuredClone($state.snapshot(initial))))
	// Every change to the form reaches the views behind the editor (the snapshot reads every field).
	$effect(() => {
		const now = $state.snapshot(form) as EventForm
		untrack(() => onform?.(now))
	})
	let saving = $state(false)
	/** A readable rule that is none of the presets opens in the Custom builder. */
	let customRepeat = $state(
		untrack(() => {
			const text = initial.repeat.trim()
			return !!text && !!parseRule(text) && !repeatPresets(initial.startDay).some((p) => p.value === choiceFor(initial.startDay, text))
		})
	)
	/** The system's colour picker behind the pop-up's custom swatch. */
	let customInput: HTMLInputElement | undefined = $state()

	const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
	const problem = $derived(timesProblem(form))
	const color = $derived(form.color ? colorCss(form.color) : automaticColor)
	// The Deadline field: a preset lead-up, or "Custom…" with a text field (kept open once chosen).
	let customDeadline = $state(untrack(() => deadlineChoice(initial.deadline) === CUSTOM_DEADLINE))
	const deadlineSelected = $derived(customDeadline ? CUSTOM_DEADLINE : deadlineChoice(form.deadline))
	// An unreadable Deadline the note already had blocks nothing: it's never written unless edited.
	const deadlineValid = $derived(!form.deadline.trim() || form.deadline.trim() === initial.deadline.trim() || parseDeadline(form.deadline.trim()) !== null)
	const deadlineReadable = $derived(!form.deadline.trim() || parseDeadline(form.deadline.trim()) !== null)
	const deadlineLine = $derived(deadlineHint(form.deadline, form.startDay, form.allDay ? null : form.startMinutes))

	function pickDeadline(value: string) {
		customDeadline = value === CUSTOM_DEADLINE
		if (value === CUSTOM_DEADLINE) {
			if (!form.deadline.trim()) form.deadline = '7'
			return
		}
		form.deadline = value === NO_DEADLINE ? '' : value
	}

	const repeating = $derived(!!form.repeat.trim())
	const repeatValid = $derived(!repeating || !!parseRule(form.repeat))
	const choices = $derived(repeatChoices(form.startDay, form.repeat))
	const selected = $derived(customRepeat ? CUSTOM : choiceFor(form.startDay, form.repeat))
	const defaults = $derived(defaultsFor(form.allDay))
	const unused = $derived.by(() => {
		if (!repeating) return { pauses: new Set<string>(), changes: new Set<string>() }
		const found = unusedExceptions(formEvent($state.snapshot(form) as EventForm, noteName))
		return { pauses: new Set(found.pauses), changes: new Set(found.changes.map(formatChange)) }
	})
	const zoneProblem = $derived(form.zone && !isZone(form.zone) ? 'Not a time zone this device knows.' : null)
	const length = $derived(problem ? null : lengthText(form))
	/** A day's short weekday in this device's language ('Fri'), shown beside each date. */
	const weekday = (day: string) => (day ? new Date(`${day}T12:00`).toLocaleDateString(undefined, { weekday: 'short' }) : '')

	const locationProps = untrack(() =>
		location?.((address, coordinates) => {
			form.location = address
			if (coordinates !== undefined) form.coordinates = coordinates
		})
	)

	function setStart(day: string, minutes: number) {
		const before = form
		form = { ...withStart(before, { day, minutes }), repeat: followStart(before.repeat, before.startDay, day) }
	}

	function pickRepeat(value: string) {
		if (value === CUSTOM) {
			customRepeat = true
			if (!form.repeat.trim() || !parseRule(form.repeat)) form.repeat = formatRule(ruleFromModel(modelFromRule(null, form.startDay), form.startDay))
			return
		}
		customRepeat = false
		form.repeat = value
	}

	/** Saves the form; with `open`, the note opens once it is saved (Save and open, new events only). */
	async function save(open = false) {
		if (saving || problem || !repeatValid || !deadlineValid || zoneProblem) return
		saving = true
		try {
			await onsave($state.snapshot(form) as EventForm, open)
		} finally {
			saving = false
		}
	}

	function keydown(event: KeyboardEvent) {
		// (A held one doesn't count: it may still be the Enter that opened this, and nobody has seen the event yet.)
		if (event.key !== 'Enter' || event.repeat || event.isComposing || event.defaultPrevented || event.shiftKey) return
		const target = event.target as HTMLElement
		// Ctrl/Cmd+Enter is Save and open, even from the notes box (where Enter alone is a new line).
		const andOpen = isNew && (event.ctrlKey || event.metaKey)
		if ((target.tagName === 'TEXTAREA' && !andOpen) || target.tagName === 'BUTTON' || target.tagName === 'SELECT') return
		// A suggestion list open on the field (the location search) takes Enter itself.
		if (target.ownerDocument.querySelector('.suggestion-container')) return
		event.preventDefault()
		void save(andOpen)
	}

	function focusin(event: FocusEvent) {
		if (!mobile) return
		const target = event.target as HTMLElement
		// The on-screen keyboard opens after focus; scroll once it has.
		window.setTimeout(() => target.scrollIntoView({ block: 'center', behavior: 'smooth' }), 300)
	}

	/**
	 * The colour dot opens the swatch pop-up centred above it, as the formatting bar's colour button does
	 * (shared/style-menu.ts); right-click goes back to Automatic. The pop-up is the one the
	 * drawing editor and spreadsheets use (shared/visual-picker.ts, shared/picker-swatches.ts).
	 */
	const colorMenus = new StyleMenus(() => false)
	/** Whether the colour pop-up is open, for the button's `aria-expanded`. */
	let colorOpen = $state(false)
	const colorButton = (button: HTMLElement) =>
		colorMenus.attach(button, {
			menu: () => {
				const menu = pickerMenu('Colour', () => {
					const choices = colorChoices(automaticColor, form.color)
					return [
						swatchSection(
							choices,
							() => chosenColor(choices, form.color),
							(value) => {
								if (value === CUSTOM_COLOR) customInput?.click()
								else form.color = storedColor(value)
							}
						)
					]
				})
				colorOpen = true
				menu.onHide(() => (colorOpen = false))
				return menu
			},
			clear: () => (form.color = null)
		})

	const autofocus = (el: HTMLInputElement) => {
		if (isNew) window.setTimeout(() => el.focus(), 0)
	}
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="oxc-editor" onkeydown={keydown} onfocusin={focusin}>
	<div class="oxc-row oxc-title-row">
		<!-- Opens the colour pop-up above it (right-click: back to Automatic). -->
		<button type="button" class="oxc-dot" style:background={color} aria-label={colorLabel(form.color)} aria-haspopup="menu" aria-expanded={colorOpen} {@attach colorButton}></button>
		<input class="oxc-title" type="text" placeholder="Add title" aria-label="Title" bind:value={form.title} {@attach autofocus} />
	</div>
	<!-- The system's colour picker, opened by the pop-up's custom-colour swatch. -->
	<input
		bind:this={customInput}
		type="color"
		class="oxc-custom-input"
		tabindex="-1"
		aria-hidden="true"
		value={color.startsWith('#') && color.length === 7 ? color : '#4f6bed'}
		onchange={(event) => (form.color = event.currentTarget.value.replace('#', ''))}
	/>

	<div class="oxc-section oxc-grid">
		<span class="oxc-label">All day</span>
		<div class="oxc-control">
			<Toggle label="All day" checked={form.allDay} onchange={(v) => (form.allDay = v)} />
		</div>

		<span class="oxc-label">Starts</span>
		<div class="oxc-control oxc-when">
			<input type="date" aria-label="Start day" value={form.startDay} onchange={(event) => event.currentTarget.value && setStart(event.currentTarget.value, form.startMinutes)} />
			<span class="oxc-weekday">{weekday(form.startDay)}</span>
			<!-- An all-day event keeps the time boxes' place (hidden), so switching All day moves nothing. -->
			<input
				type="time"
				aria-label="Start time"
				class={{ 'is-reserved': form.allDay }}
				value={hhmm(form.startMinutes)}
				onchange={(event) => {
					const minutes = parseClock(event.currentTarget.value)
					if (minutes !== null) setStart(form.startDay, minutes)
				}}
			/>
		</div>

		<span class="oxc-label">Ends</span>
		<div class="oxc-control oxc-when">
			<input type="date" aria-label={form.allDay ? 'Last day' : 'End day'} class={{ 'is-invalid': !!problem }} value={form.endDay} onchange={(event) => event.currentTarget.value && (form.endDay = event.currentTarget.value)} />
			<span class="oxc-weekday">{weekday(form.endDay)}</span>
			<input
				type="time"
				aria-label="End time"
				class={{ 'is-invalid': !!problem, 'is-reserved': form.allDay }}
				value={hhmm(form.endMinutes)}
				onchange={(event) => {
					const minutes = parseClock(event.currentTarget.value)
					if (minutes !== null) form.endMinutes = minutes
				}}
			/>
		</div>
		<!-- One line kept under the times for their length, or what is wrong with them: shown in a row of
		     their own, neither appearing nor changing width moves anything (on a phone the length used to
		     wrap the End row, and the error to push everything below down). -->
		<div class="oxc-span oxc-status">
			{#if problem}<span class="oxc-error" role="alert">{problem}</span>{:else if length}<span class="oxc-hint">{length}</span>{/if}
		</div>

		<span class="oxc-label oxc-top" class:is-reserved={form.allDay}>Time zone</span>
		<div class="oxc-control" class:is-reserved={form.allDay}>
			<details class="oxc-zone" open={!!form.zone}>
				<summary>{form.zone ? form.zone : 'Local, wherever you are'}</summary>
				<input
					type="text"
					list="oxc-zones"
					placeholder="Leave empty for local time"
					aria-label="Time zone"
					class={{ 'is-invalid': !!zoneProblem }}
					value={form.zone ?? ''}
					onchange={(event) => (form.zone = event.currentTarget.value.trim() || null)}
				/>
				<datalist id="oxc-zones">
					{#each zones as zone (zone)}<option value={zone}></option>{/each}
				</datalist>
				<div class="oxc-hint">{zoneProblem ?? 'With a time zone the event happens at that moment everywhere (a flight, a call).'}</div>
			</details>
		</div>
	</div>

	<div class="oxc-section oxc-grid">
		<span class="oxc-label oxc-top">Location</span>
		<div class="oxc-control">
			{#if locationProps}
				<LocationPropertyEditor {...locationProps} value={form.location} />
			{:else}
				<input type="text" aria-label="Location" placeholder="Add a place" bind:value={form.location} />
			{/if}
		</div>
	</div>

	<div class="oxc-section oxc-grid">
		<span class="oxc-label oxc-top">Reminders</span>
		<div class="oxc-control oxc-field">
			{#if form.reminders === null}
				<div class="oxc-default">
					<span>{defaults.words} <span class="oxc-hint">(the default)</span></span>
					<button type="button" onclick={() => (form.reminders = [...defaults.entries])}>Change</button>
				</div>
			{:else}
				<ListField label="Reminders" items={form.reminders} valid={isReminderText} empty="None" onchange={(items) => (form.reminders = items)}>
					{#snippet adder()}
						<ReminderAdder items={form.reminders ?? []} allDay={form.allDay} onchange={(items) => (form.reminders = items)} />
						<button type="button" class="oxc-link" onclick={() => (form.reminders = null)}>Use the default</button>
					{/snippet}
				</ListField>
			{/if}
		</div>
	</div>

	<div class="oxc-section oxc-grid">
		<span class="oxc-label oxc-top">Deadline</span>
		<div class="oxc-control oxc-field">
			<select class={['dropdown', { 'is-invalid': !deadlineReadable }]} aria-label="Deadline" value={deadlineSelected} onchange={(event) => pickDeadline(event.currentTarget.value)}>
				<option value={NO_DEADLINE}>Not a deadline</option>
				{#each DEADLINE_PRESETS as preset (preset.value)}<option value={preset.value}>{preset.label}</option>{/each}
				<option value={CUSTOM_DEADLINE}>Custom…</option>
			</select>
			{#if customDeadline}
				<input type="text" aria-label="Deadline lead-up" placeholder="7, 2 weeks, 3 hours" bind:value={form.deadline} />
			{/if}
			{#if !deadlineReadable}
				<div class="oxc-error">"{form.deadline}" isn't understood. Write a number of days, or text like "2 weeks" or "3 hours"{deadlineValid ? '; it is kept as written' : '; it can\'t be saved as it is'}.</div>
			{:else if deadlineLine}
				<div class="oxc-hint">{deadlineLine}</div>
			{/if}
		</div>
	</div>

	<div class="oxc-section oxc-grid">
		<span class="oxc-label oxc-top">Repeat</span>
		<div class="oxc-control oxc-field">
			<select class={['dropdown', { 'is-invalid': !repeatValid }]} aria-label="Repeat" value={selected} onchange={(event) => pickRepeat(event.currentTarget.value)}>
				{#each choices as choice (choice.value)}<option value={choice.value}>{choice.label}</option>{/each}
				<option value={CUSTOM}>Custom…</option>
			</select>
			{#if !repeatValid}<div class="oxc-error">"{form.repeat}" isn't understood; it's kept as written, and the event shows once.</div>{/if}
			{#if customRepeat}
				{#key form.startDay}
					<RepeatBuilder start={form.startDay} value={form.repeat} onchange={(text) => (form.repeat = text)} />
				{/key}
			{/if}
			{#if repeating}
				<div class="oxc-row oxc-until">
					<span class="oxc-sublabel">Until</span>
					<input type="date" aria-label="Repeat until" min={form.startDay} value={form.until ?? ''} onchange={(event) => (form.until = event.currentTarget.value || null)} />
					{#if form.until}<button type="button" class="oxc-link" onclick={() => (form.until = null)}>Forever</button>{/if}
				</div>

				<span class="oxc-sublabel">Pauses</span>
				<ListField
					label="Pauses"
					items={form.pauses}
					valid={(item) => !!parsePause(item)}
					note={(item) => (unused.pauses.has(item) ? 'no longer used' : null)}
					onchange={(items) => (form.pauses = items)}
				>
					{#snippet adder()}
						<PauseAdder items={form.pauses} day={form.startDay} onchange={(items) => (form.pauses = items)} />
					{/snippet}
				</ListField>

				<span class="oxc-sublabel">Changed repetitions</span>
				<ListField
					label="Changed repetitions"
					items={form.changes}
					valid={(item) => !!parseChange(item)}
					note={(item) => {
						const parsed = parseChange(item)
						return parsed && unused.changes.has(formatChange(parsed)) ? 'no longer used' : null
					}}
					onchange={(items) => (form.changes = items)}
				>
					{#snippet adder()}
						<ChangeAdder items={form.changes} day={form.startDay} times={form.allDay ? null : { start: form.startMinutes, end: form.endMinutes }} onchange={(items) => (form.changes = items)} />
					{/snippet}
				</ListField>
			{/if}
		</div>
	</div>

	<div class="oxc-section oxc-grid">
		<span class="oxc-label oxc-top">Notes</span>
		<div class="oxc-control oxc-field">
			{#if isNew}
				<textarea rows="3" placeholder="Add notes" aria-label="Notes" bind:value={form.notes}></textarea>
			{:else}
				{#if preview}
					{#await preview then text}
						{#if text}<div class="oxc-preview">{text}</div>{:else}<div class="oxc-hint">No notes yet.</div>{/if}
					{/await}
				{/if}
				{#if onopen}<button type="button" class="oxc-link" onclick={onopen}>Open note</button>{/if}
			{/if}
		</div>
	</div>

	<div class="modal-button-container oxc-buttons">
		{#if isNew && onwrite}
			<button type="button" class="oxc-write" onclick={() => onwrite(form.startDay, $state.snapshot(form) as EventForm)}><span class="oxc-write-icon" {@attach icon('lucide-pen-line')}></span>Write on this day</button>
		{/if}
		{#if atOccurrence && onsplit}
			<button type="button" class="oxc-split" onclick={() => onsplit($state.snapshot(form) as EventForm)}>Make this one its own note</button>
		{/if}
		<button type="button" onclick={oncancel}>Cancel</button>
		{#if isNew}
			<button type="button" class="oxc-save-open" disabled={saving || !!problem || !repeatValid || !deadlineValid || !!zoneProblem} onclick={() => save(true)}>Save and open<KeyHint mod /></button>
		{/if}
		<button type="button" class="mod-cta" disabled={saving || !!problem || !repeatValid || !deadlineValid || !!zoneProblem} onclick={() => save()}>Save<KeyHint /></button>
	</div>
</div>

<style>
	.oxc-editor {
		display: flex;
		flex-direction: column;
		gap: var(--size-4-3);
		min-width: 0;
	}
	.oxc-row {
		display: flex;
		align-items: center;
		gap: var(--size-4-2);
		flex-wrap: wrap;
	}
	.oxc-field {
		display: flex;
		flex-direction: column;
		gap: var(--size-4-1);
		min-width: 0;
	}
	.oxc-label {
		color: var(--text-muted);
		font-size: var(--font-ui-small);
	}
	/* Every field in one column, its label beside it; a thin line between the groups (when, where,
	   reminders, repeat, notes). */
	.oxc-section {
		padding-top: var(--size-4-3);
		border-top: 1px solid var(--background-modifier-border);
	}
	.oxc-grid {
		display: grid;
		grid-template-columns: 6.5em minmax(0, 1fr);
		align-items: center;
		gap: var(--size-4-2) var(--size-4-3);
	}
	.oxc-control {
		min-width: 0;
	}
	/* A label beside a field taller than one line sits at its first line. */
	.oxc-top {
		align-self: start;
		padding-top: 6px;
	}
	.oxc-span {
		grid-column: 2;
	}
	/* Kept in the layout but not shown (the time fields of an all-day event), so nothing moves. */
	.is-reserved {
		visibility: hidden;
	}
	/* Obsidian styles date fields but leaves time fields as the browser draws them (a bright inset border,
	   a monospace font); these match the date fields beside them. */
	.oxc-when input[type='time'] {
		height: var(--input-height);
		padding: 4px 8px;
		border: var(--input-border-width, 1px) solid var(--background-modifier-border);
		border-radius: var(--input-radius, 5px);
		background: var(--background-modifier-form-field);
		color: var(--text-normal);
		font-family: inherit;
		font-size: var(--font-ui-small);
		font-variant-numeric: tabular-nums;
	}
	.oxc-when input[type='time']:focus {
		border-color: var(--interactive-accent);
		box-shadow: 0 0 0 2px var(--background-modifier-border-focus);
		outline: none;
	}
	.oxc-when input[type='time']::-webkit-calendar-picker-indicator {
		opacity: 0.6;
		filter: var(--oxc-picker-filter, none);
	}
	:global(.theme-dark) .oxc-when input[type='time'] {
		color-scheme: dark;
	}
	.oxc-weekday {
		min-width: 2.5em;
		color: var(--text-muted);
		font-size: var(--font-ui-small);
	}
	/* The length or error line: one line high even when empty. */
	.oxc-status {
		min-height: calc(var(--font-ui-smaller) * var(--line-height-normal, 1.5));
		margin-top: calc(-1 * var(--size-4-1));
	}
	.oxc-sublabel {
		margin-top: var(--size-4-1);
		color: var(--text-muted);
		font-size: var(--font-ui-smaller);
	}
	.oxc-title-row {
		flex-wrap: nowrap;
	}
	.oxc-title {
		flex: 1;
		min-width: 0;
		font-size: var(--font-ui-large);
	}
	.oxc-dot {
		flex: none;
		width: 22px;
		height: 22px;
		padding: 0;
		border-radius: 50%;
		border: 2px solid var(--background-modifier-border);
		box-shadow: none;
	}
	/* Opened only from the pop-up; kept out of sight (a zero-size input still opens the system picker). */
	.oxc-custom-input {
		position: absolute;
		width: 0;
		height: 0;
		padding: 0;
		border: 0;
		opacity: 0;
		pointer-events: none;
	}
	.oxc-when {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: var(--size-4-2);
	}
	.oxc-when input {
		min-width: 0;
	}
	.oxc-zone summary {
		color: var(--text-muted);
		font-size: var(--font-ui-small);
		cursor: var(--cursor);
	}
	.oxc-zone input {
		width: 100%;
		margin-top: var(--size-4-1);
	}
	.oxc-default {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--size-4-2);
		font-size: var(--font-ui-small);
	}
	.oxc-until {
		margin-top: var(--size-4-1);
	}
	.oxc-hint {
		color: var(--text-faint);
		font-size: var(--font-ui-smaller);
	}
	.oxc-error {
		color: var(--text-error);
		font-size: var(--font-ui-smaller);
	}
	.is-invalid {
		text-decoration: underline wavy var(--text-error);
		border-color: var(--text-error);
	}
	.oxc-link {
		align-self: flex-start;
		background: none;
		box-shadow: none;
		padding: 0;
		color: var(--text-accent);
		font-size: var(--font-ui-small);
		cursor: var(--cursor);
	}
	.oxc-preview {
		max-height: 8em;
		overflow: hidden;
		white-space: pre-wrap;
		color: var(--text-muted);
		font-size: var(--font-ui-small);
		mask-image: linear-gradient(to bottom, black 70%, transparent);
	}
	textarea {
		width: 100%;
		resize: vertical;
	}
	.oxc-buttons {
		flex-wrap: wrap;
	}
	/* Secondary: the accent as border and text, no fill (Save beside it is the filled one). */
	.oxc-save-open {
		background: transparent;
		box-shadow: none;
		border: 1px solid var(--interactive-accent);
		color: var(--text-accent);
	}
	.oxc-save-open:hover:not(:disabled) {
		background: hsla(var(--interactive-accent-hsl), 0.1);
	}
	.oxc-split,
	.oxc-write {
		margin-right: auto;
	}
	.oxc-write {
		display: inline-flex;
		align-items: center;
		gap: var(--size-4-1);
	}
	.oxc-write-icon {
		display: inline-flex;
	}
	.oxc-write-icon :global(svg) {
		width: var(--icon-s);
		height: var(--icon-s);
	}
	@media (max-width: 480px) {
		/* Phones: each label above its field again, as there is no room beside it. */
		.oxc-grid {
			grid-template-columns: minmax(0, 1fr);
			gap: var(--size-4-1);
		}
		.oxc-top {
			padding-top: 0;
		}
		.oxc-span {
			grid-column: 1;
		}
		.oxc-buttons {
			flex-direction: column-reverse;
			align-items: stretch;
		}
		.oxc-split,
		.oxc-write {
			margin-right: 0;
		}
	}
</style>
