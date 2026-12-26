<!--
	The event editor, laid out like Samsung's form: title and colour, all day, start → end, time
	zone, location, reminders, repeat (with pauses and changes), deadline, notes; Cancel and Save
	float at the bottom. `?id=&o=` edits an event (one occurrence of a repeating one);
	`?day=&time=&length=` starts a new one (`length` in minutes, from hours dragged over in the week).
	The logic is in `#lib/editor/editor.svelte.ts`.
-->
<script lang="ts">
	import { goto } from '$app/navigation'
	import { page } from '$app/state'
	import { clock, colorOf, CUSTOM_DEADLINE, DEADLINE_PRESETS, deadlineChoice, defaultRemindersFor, eventColor, formatReminder, NO_DEADLINE, parseChange, parseDeadline, parseClock, parseWhen, parts, REMINDER_CHOICES, type EditScope } from '@oxidian/calendar'
	import { deadlineHintText, deadlineLabel } from '#lib/calendar/deadlines.ts'
	import { nextOccurrence, occurrenceOf } from '#lib/calendar/entries.ts'
	import { dayText, timeText } from '#lib/calendar/format.ts'
	import { repeatChoices } from '#lib/calendar/repeat-choices.ts'
	import { canChange, readOnlyText } from '#lib/calendar/views.ts'
	import { SCOPE_CHOICES } from '#lib/calendar-ui/actions.ts'
	import ChoiceSheet from '#lib/components/ChoiceSheet.svelte'
	import Icon from '#lib/components/Icon.svelte'
	import IconButton from '#lib/components/IconButton.svelte'
	import LocationField from '#lib/components/LocationField.svelte'
	import PickerButton from '#lib/components/PickerButton.svelte'
	import Row from '#lib/components/Row.svelte'
	import Sheet from '#lib/components/Sheet.svelte'
	import Button from '#lib/components/Button.svelte'
	import Toggle from '#lib/components/Toggle.svelte'
	import CustomReminderSheet from '#lib/editor/CustomReminderSheet.svelte'
	import CustomRepeatSheet from '#lib/editor/CustomRepeatSheet.svelte'
	import DeadlineSheet from '#lib/editor/DeadlineSheet.svelte'
	import { EventEditor } from '#lib/editor/editor.svelte.ts'
	import PauseSheet from '#lib/editor/PauseSheet.svelte'
	import ZoneSheet from '#lib/editor/ZoneSheet.svelte'
	import { vaultMenu } from '#lib/vault/vault-menu.svelte.ts'
	import { noteTextOf } from '#lib/note/note-text.svelte.ts'
	import { plainPreview } from '#lib/note/render.ts'
	import { app } from '#lib/state.svelte.ts'

	const COLORS = ['4f6bed', '2e7d32', 'e8710a', 'd81b60', '8e24aa', '00897b', 'f4511e', '3949ab', '7cb342', '616161']

	// The editor is made once per visit; the query decides what it edits.
	const params = page.url.searchParams
	const id = params.get('id')
	const original = params.get('o')
	// As shown, else as a Calendar Folders note (a reminder or widget may open one the calendar view leaves out).
	const entry = id ? app.entryById(id) : null
	// Times always come from an occurrence (in this phone's clock); the form shows them in the event's own
	// clock (`formFromEntry`), as the desktop's editor does.
	const occ = entry ? ((original ? occurrenceOf(entry.event, original, app.zone) : nextOccurrence(entry.event, app.today, app.zone)) ?? occurrenceOf(entry.event, entry.event.start, app.zone)) : null
	const startDay = parseWhen(params.get('day'))?.day ?? app.today
	const startTime = params.get('time')
	const length = Number(params.get('length')) || undefined
	const editor = new EventEditor(entry, occ, { day: startDay, minutes: startTime === null ? null : Math.max(0, Math.min(1425, Number(startTime) || 0)), allDay: params.get('allday') === '1', length })
	const form = editor.form
	const missing = !!id && !entry
	// An entry only its calendar view repeats (a birthday) has nothing in its note to edit: refused, saying why.
	const readOnly = entry && !canChange(entry) ? (readOnlyText(entry) ?? '') : null

	type SheetName = 'color' | 'reminder' | 'customReminder' | 'repeat' | 'customRepeat' | 'pause' | 'deadline' | 'customDeadline' | 'zone' | 'scope' | 'discard' | 'write' | null
	let sheet = $state<SheetName>(null)

	const thisYear = $derived(parts(app.today).y)
	/** The colour without the note's own `Color`: its Style rules', else its value of Colour by, else the vault's default. */
	const inheritedColor = $derived(eventColor(app.settings, { event: { color: null }, colorValue: entry?.colorByValue ?? null, style: entry?.style ?? null }))
	const dotColor = $derived(colorOf(form.color, null, inheritedColor))
	const reminderChoices = $derived(form.allDay ? REMINDER_CHOICES.allDay : REMINDER_CHOICES.timed)
	const defaultReminders = $derived(defaultRemindersFor(app.settings.defaultReminders, form.allDay).map(formatReminder).join(', ') || 'None')
	const repeatList = $derived(repeatChoices(form.startDay))
	const repeatLabel = $derived(form.repeat ? (repeatList.find((c) => c.value === form.repeat)?.label ?? form.repeat) : 'Don’t repeat')
	const scopeChoices = $derived(SCOPE_CHOICES.filter((c) => !(c.value === 'one' && editor.ruleChanged)))
	// The note's text: the snapshot's, else read when shown (a vault linked on this phone sends events without theirs).
	const itemText = noteTextOf(() => entry?.item)
	const noteText = $derived(itemText.text ? plainPreview(itemText.text, 220) : '')
	const deadlineHint = $derived(deadlineHintText(form.deadline, form.startDay, form.allDay ? null : form.startMinutes, thisYear))
	/** A `Deadline` the note holds that can't be read: kept as written unless changed (the desktop's words). */
	const deadlineKept = $derived(form.deadline.trim() && !editor.deadlineError && parseDeadline(form.deadline.trim()) === null ? `"${form.deadline.trim()}" isn't understood. Write a number of days, or text like "2 weeks" or "3 hours"; it is kept as written.` : null)
	const deadlineChoices = $derived([
		{ value: NO_DEADLINE, label: 'Not a deadline', selected: deadlineChoice(form.deadline) === NO_DEADLINE },
		...DEADLINE_PRESETS.map((p) => ({ ...p, selected: deadlineChoice(form.deadline) === p.value })),
		{ value: CUSTOM_DEADLINE, label: 'Custom…', selected: deadlineChoice(form.deadline) === CUSTOM_DEADLINE }
	])

	function close() {
		if (history.length > 1) history.back()
		else void goto('/', { replace: true })
	}

	function cancel() {
		if (editor.dirty) sheet = 'discard'
		else close()
	}

	async function save(scope?: EditScope) {
		sheet = null
		const outcome = await editor.save(scope)
		if (outcome === 'ask-scope') sheet = 'scope'
		else if (outcome === 'saved') {
			if (editor.isNew) await goto(`/?day=${form.startDay}`, { replace: true })
			else close()
		}
	}

	async function resolve(keep: 'mine' | 'theirs') {
		if ((await editor.resolve(keep)) === 'saved') close()
	}

	function pickDeadline(value: string) {
		if (value === CUSTOM_DEADLINE) {
			sheet = 'customDeadline'
			return
		}
		form.deadline = value
		sheet = null
	}

	/** Opens the handwriting on the new event's day; what was typed in the form is lost (asked first). */
	function write(confirmed = false) {
		if (editor.dirty && !confirmed) {
			sheet = 'write'
			return
		}
		sheet = null
		void goto(`/write?day=${form.startDay}`, { replaceState: true })
	}

	function addReminder(text: string) {
		sheet = null
		const list = form.reminders === 'default' ? [] : form.reminders
		if (text === 'None') form.reminders = []
		else if (!list.includes(text) && list.length < 5) form.reminders = [...list, text]
	}

	function removeReminder(text: string) {
		if (form.reminders === 'default') return
		form.reminders = form.reminders.filter((r) => r !== text)
	}

	const valueText = (value: unknown) => (value === null || value === undefined ? '(empty)' : Array.isArray(value) ? value.join(', ') : String(value))
	const changeText = (text: string) => {
		const c = parseChange(text)
		if (!c) return text
		const times = c.times ? `${timeText(c.times.start, app.clock)}–${timeText(c.times.end, app.clock)}` : ''
		return c.day ? `${dayText(c.original, thisYear)} moved to ${dayText(c.day, thisYear)} ${times}`.trim() : `${dayText(c.original, thisYear)}: ${times}`
	}
	const pauseText = (text: string) => {
		const [a, b] = text.split(' to ')
		return b ? `${dayText(a, thisYear)} – ${dayText(b, thisYear)}` : dayText(a, thisYear)
	}
</script>

{#if missing}
	<main class="missing">
		<h1>This event isn’t available</h1>
		<p>It may have been deleted, or it is no longer shared with you.</p>
		<Button variant="tonal" onclick={close}>Back</Button>
	</main>
{:else if readOnly}
	<main class="missing">
		<h1>This event can’t be changed here</h1>
		<p>{readOnly}</p>
		<Button variant="tonal" onclick={close}>Back</Button>
	</main>
{:else}
	<main class="editor" style:padding-top="calc(var(--safe-top) + 12px)">
		<div class="card">
			<div class="title-row">
				<input class="title" bind:value={form.title} placeholder="Title" aria-label="Title" enterkeyhint="next" />
				<button type="button" class="color" style:background={dotColor} aria-label="Colour" onclick={() => (sheet = 'color')}></button>
			</div>

			<div class="divider"></div>
			<Row icon="clock" label="All day">
				{#snippet trailing()}<Toggle bind:checked={form.allDay} label="All day" />{/snippet}
			</Row>
			<div class="when">
				<div class="end-col">
					<PickerButton kind="date" label="Start date" value={form.startDay} text={dayText(form.startDay, thisYear)} onchange={(v) => editor.setStart(v, form.startMinutes)} />
					{#if !form.allDay}<PickerButton kind="time" label="Start time" value={clock(form.startMinutes)} text={timeText(form.startMinutes, app.clock)} onchange={(v) => editor.setStart(form.startDay, parseClock(v) ?? form.startMinutes)} />{/if}
				</div>
				<span class="arrow" aria-hidden="true"><Icon name="forward" /></span>
				<div class="end-col">
					<PickerButton kind="date" label="End date" value={form.endDay} text={dayText(form.endDay, thisYear)} invalid={!!editor.problem} onchange={(v) => (form.endDay = v)} />
					{#if !form.allDay}<PickerButton kind="time" label="End time" value={clock(form.endMinutes)} text={timeText(form.endMinutes, app.clock)} invalid={!!editor.problem} onchange={(v) => (form.endMinutes = parseClock(v) ?? form.endMinutes)} />{/if}
				</div>
			</div>
			{#if editor.problem}<p class="problem" role="alert">{editor.problem}</p>{/if}
			{#if !form.allDay}
				<!-- The desktop's words: "Local, wherever you are" without a zone, and what a zone means under it. -->
				<Row
					icon="globe"
					label={form.zone ? form.zone.replace(/_/g, ' ') : 'Local, wherever you are'}
					placeholder={!form.zone}
					detail={editor.zoneError ?? (form.zone ? 'With a time zone the event happens at that moment everywhere (a flight, a call).' : null)}
					tone={editor.zoneError ? 'danger' : 'normal'}
					onclick={() => (sheet = 'zone')}
				/>
			{/if}

			<div class="divider"></div>
			<LocationField bind:location={form.location} bind:coordinates={form.coordinates} />

			<div class="divider"></div>
			{#if form.reminders === 'default'}
				<Row icon="bell" label="Default reminders" detail={defaultReminders} onclick={() => (sheet = 'reminder')} />
			{:else if !form.reminders.length}
				<Row icon="bell" label="No reminders" onclick={() => (sheet = 'reminder')} />
			{:else}
				{#each form.reminders as reminder, i (reminder)}
					<Row icon={i === 0 ? 'bell' : undefined} label={reminder}>
						{#snippet trailing()}<IconButton icon="close" label="Remove {reminder}" onclick={() => removeReminder(reminder)} />{/snippet}
					</Row>
				{/each}
				{#if form.reminders.length < 5}<Row label="Add reminder" placeholder onclick={() => (sheet = 'reminder')} />{/if}
			{/if}

			<div class="divider"></div>
			<Row icon="repeat" label={repeatLabel} placeholder={!form.repeat} detail={form.repeat && form.until ? `Until ${dayText(form.until, thisYear)}` : null} onclick={() => (sheet = 'repeat')} />

			{#if form.repeat}
				<section class="exceptions" aria-label="Pauses and changes">
					{#each form.pauses as pause (pause)}
						<Row label="Paused: {pauseText(pause)}" detail={editor.unused.pauses.includes(pause) ? 'No longer used' : null} tone="warning">
							{#snippet trailing()}<IconButton icon="close" label="Remove the pause on {pause}" onclick={() => (form.pauses = form.pauses.filter((p) => p !== pause))} />{/snippet}
						</Row>
					{/each}
					{#each form.changes as change (change)}
						<Row label="Changed: {changeText(change)}" detail={editor.unused.changes.includes(change) ? 'No longer used' : null} tone="warning">
							{#snippet trailing()}<IconButton icon="close" label="Remove the change on {change.slice(0, 10)}" onclick={() => (form.changes = form.changes.filter((c) => c !== change))} />{/snippet}
						</Row>
					{/each}
					<Row label="Add a pause" placeholder onclick={() => (sheet = 'pause')} />
				</section>
			{/if}

			<div class="divider"></div>
			<Row icon="flag" label={deadlineLabel(form.deadline)} placeholder={!form.deadline.trim()} detail={editor.deadlineError ?? deadlineKept ?? deadlineHint} tone={editor.deadlineError || deadlineKept ? 'danger' : 'normal'} onclick={() => (sheet = 'deadline')} />

			<div class="divider"></div>
			{#if entry}
				<Row icon="notes" label={noteText || 'Notes'} placeholder={!noteText} detail="Notes are edited in Obsidian" onclick={() => void vaultMenu.openNote(entry.item.path)} />
			{:else}
				<label class="notes">
					<span class="visually-hidden">Notes</span>
					<textarea rows="3" placeholder="Add notes" bind:value={form.notes}></textarea>
				</label>
				<Row icon="pen" label="Write on this day" onclick={() => write()} />
			{/if}
		</div>
	</main>

	<div class="floating" role="toolbar" aria-label="Save or cancel">
		<button type="button" onclick={cancel}>Cancel</button>
		<span class="sep" aria-hidden="true"></span>
		<button type="button" class="save" disabled={editor.saving || !!editor.problem || !!editor.deadlineError || !!editor.zoneError} onclick={() => void save()}>{editor.saving ? 'Saving…' : 'Save'}</button>
	</div>
{/if}

<Sheet open={sheet === 'color'} title="Colour" onclose={() => (sheet = null)}>
	<div class="swatches">
		<button type="button" class="swatch inherited" style:background={inheritedColor} aria-pressed={!form.color} onclick={() => ((form.color = null), (sheet = null))}>{entry?.colorByValue && entry.colorBy ? `${entry.colorBy}’s` : 'Default'}</button>
		{#each COLORS as color (color)}
			<button type="button" class="swatch" style:background="#{color}" aria-label="Colour #{color}" aria-pressed={form.color === color} onclick={() => ((form.color = color), (sheet = null))}></button>
		{/each}
	</div>
</Sheet>

<ChoiceSheet
	open={sheet === 'reminder'}
	title="Add a reminder"
	choices={[
		...reminderChoices.map((r) => ({ value: r, label: r })),
		{ value: 'None', label: 'None' },
		{ value: '::default', label: `Default (${defaultReminders})` },
		{ value: '::custom', label: 'Custom…' }
	]}
	onpick={(value) => {
		if (value === '::custom') sheet = 'customReminder'
		else if (value === '::default') {
			form.reminders = 'default'
			sheet = null
		} else addReminder(value)
	}}
	onclose={() => (sheet = null)}
/>
<CustomReminderSheet open={sheet === 'customReminder'} allDay={form.allDay} onsave={addReminder} onclose={() => (sheet = null)} />

<ChoiceSheet
	open={sheet === 'repeat'}
	title="Repeat"
	choices={[...repeatList.map((c) => ({ value: c.value as string | null, label: c.label, selected: c.value === form.repeat })), { value: '::custom', label: 'Custom…' }]}
	onpick={(value) => {
		if (value === '::custom') sheet = 'customRepeat'
		else {
			form.repeat = value
			if (!value) form.until = null
			sheet = null
		}
	}}
	onclose={() => (sheet = null)}
/>
<CustomRepeatSheet
	open={sheet === 'customRepeat'}
	day={form.startDay}
	current={form.repeat}
	until={form.until}
	onsave={(repeat, until) => {
		form.repeat = repeat
		form.until = until
		sheet = null
	}}
	onclose={() => (sheet = null)}
/>
<PauseSheet
	open={sheet === 'pause'}
	day={occ?.original ?? form.startDay}
	onsave={(item) => {
		if (!form.pauses.includes(item)) form.pauses = [...form.pauses, item]
		sheet = null
	}}
	onclose={() => (sheet = null)}
/>

<ChoiceSheet open={sheet === 'deadline'} title="Deadline" message="How long before the start it shows as a deadline, counting down." choices={deadlineChoices} onpick={pickDeadline} onclose={() => (sheet = null)} />
<DeadlineSheet
	open={sheet === 'customDeadline'}
	current={form.deadline}
	start={form.startDay}
	startMinutes={form.allDay ? null : form.startMinutes}
	{thisYear}
	onsave={(text) => {
		form.deadline = text
		sheet = null
	}}
	onclose={() => (sheet = null)}
/>
<ZoneSheet
	open={sheet === 'zone'}
	current={form.zone}
	phoneZone={app.zone}
	onpick={(zone) => {
		form.zone = zone
		sheet = null
	}}
	onclose={() => (sheet = null)}
/>

<ChoiceSheet
	open={sheet === 'write'}
	title="Write on this day?"
	message="The new event is closed without saving; what you typed in it is lost."
	choices={[
		{ value: true, label: 'Write', icon: 'pen' },
		{ value: false, label: 'Keep editing', icon: 'edit' }
	]}
	onpick={(go) => (go ? write(true) : (sheet = null))}
	onclose={() => (sheet = null)}
/>

<ChoiceSheet open={sheet === 'scope'} title="Change a repeating event" message="Which repetitions should change?" choices={scopeChoices} onpick={(scope) => void save(scope)} onclose={() => (sheet = null)} />

<ChoiceSheet
	open={sheet === 'discard'}
	title="Discard your changes?"
	choices={[
		{ value: true, label: 'Discard', icon: 'trash' },
		{ value: false, label: 'Keep editing', icon: 'edit' }
	]}
	onpick={(discard) => {
		sheet = null
		if (discard) close()
	}}
	onclose={() => (sheet = null)}
/>

<Sheet open={!!editor.conflict} title="Changed on another device" onclose={() => (editor.conflict = null)}>
	{#if editor.conflict}
		<p class="conflict-intro">While you were editing, these were changed somewhere else. Which should stay?</p>
		{#each Object.keys(editor.conflict.theirs) as key (key)}
			<div class="conflict">
				<h3>{key}</h3>
				<p><span>On the other device</span>{valueText(editor.conflict.theirs[key])}</p>
				<p><span>Yours</span>{valueText(editor.conflict.mine[key])}</p>
			</div>
		{/each}
	{/if}
	{#snippet actions()}
		<Button variant="outline" onclick={() => void resolve('theirs')}>Keep theirs</Button>
		<Button onclick={() => void resolve('mine')}>Use mine</Button>
	{/snippet}
</Sheet>

<style>
	.editor {
		max-width: 720px;
		margin: 0 auto;
		padding: 12px 12px calc(110px + var(--safe-bottom));
	}
	.missing {
		padding: calc(var(--safe-top) + 32px) 24px;
	}
	.card {
		border-radius: var(--radius-l);
		background: var(--surface);
		padding: 12px 0;
	}
	.title-row {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 8px 20px 12px;
	}
	.title {
		flex: 1;
		min-width: 0;
		min-height: 48px;
		border: none;
		background: transparent;
		font-size: 26px;
		outline: none;
	}
	.title::placeholder {
		color: var(--faint);
	}
	.color {
		width: 32px;
		height: 32px;
		flex: none;
		border: 3px solid var(--surface);
		outline: 1px solid var(--outline);
		border-radius: 50%;
		cursor: pointer;
	}
	.divider {
		height: 1px;
		margin: 4px 20px;
		background: var(--outline);
	}
	.when {
		display: grid;
		grid-template-columns: 1fr auto 1fr;
		align-items: center;
		padding: 4px 12px 8px;
	}
	.end-col {
		display: flex;
		flex-direction: column;
		align-items: center;
	}
	.arrow {
		color: var(--muted);
	}
	.problem {
		margin: 0 20px 8px;
		color: var(--danger);
		font-size: 14px;
	}
	.exceptions {
		margin-left: 40px;
	}
	.notes {
		display: block;
		padding: 4px 20px 8px 60px;
	}
	.notes textarea {
		width: 100%;
		min-height: 72px;
		padding: 10px 12px;
		border: 1px solid var(--outline);
		border-radius: var(--radius-s);
		background: var(--bg);
		font: inherit;
		font-size: 16px;
		resize: vertical;
	}
	.floating {
		position: fixed;
		left: 50%;
		bottom: calc(20px + var(--safe-bottom));
		transform: translateX(-50%);
		z-index: 20;
		display: flex;
		align-items: center;
		border-radius: 999px;
		background: var(--surface-3);
		box-shadow: var(--shadow);
	}
	.floating button {
		min-width: 120px;
		min-height: 56px;
		padding: 0 24px;
		border: none;
		background: transparent;
		font-size: 18px;
		font-weight: 700;
		cursor: pointer;
	}
	.floating button:disabled {
		opacity: 0.4;
	}
	.floating .save {
		color: var(--primary);
	}
	.sep {
		width: 1px;
		height: 24px;
		background: var(--outline);
	}
	.swatches {
		display: flex;
		flex-wrap: wrap;
		gap: 14px;
		padding: 8px 16px 16px;
	}
	.swatch {
		width: 48px;
		height: 48px;
		border: 3px solid transparent;
		border-radius: 50%;
		cursor: pointer;
	}
	.swatch[aria-pressed='true'] {
		border-color: var(--on-bg);
	}
	.swatch.inherited {
		width: auto;
		padding: 0 14px;
		border-radius: 999px;
		color: #fff;
		font-weight: 600;
	}
	.conflict-intro {
		margin: 0 16px 12px;
		color: var(--muted);
	}
	.conflict {
		margin: 0 16px 12px;
		padding: 12px;
		border-radius: var(--radius-s);
		background: var(--surface-2);
	}
	.conflict h3 {
		margin: 0 0 6px;
		font-size: 15px;
	}
	.conflict p {
		margin: 4px 0;
		display: flex;
		flex-direction: column;
		overflow-wrap: anywhere;
	}
	.conflict span {
		font-size: 12px;
		color: var(--muted);
	}
</style>
