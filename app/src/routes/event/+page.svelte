<!--
	One event: title (with its calendar view's icons), the calendar it's brought in from, times, its deadline
	(countdown, or the overdue banner, with Mark done), repeat, reminders, the value it's coloured by, the
	properties its calendar view's Properties menu picked (one "name: value" row each, as the desktop's pop-up), location
	with Open in Maps, the note's text shown simply, and its actions (Edit, Delete, Make this one its own note,
	Write on this day, Open in Obsidian). An entry only its view repeats (a birthday) is read-only: no Edit,
	Delete, Mark done or splitting, and a line saying why.
	`?id=` is the note's file id, `?o=` the occurrence's original day (for repeating events).
-->
<script lang="ts">
	import { goto } from '$app/navigation'
	import { page } from '$app/state'
	import { formatRule, parts, type EditScope } from '@oxidian/calendar'
	import { canMarkDone } from '#lib/calendar/done.ts'
	import { nextOccurrence, occurrenceOf } from '#lib/calendar/entries.ts'
	import { occurrenceTimes, relativeDayText, dayText } from '#lib/calendar/format.ts'
	import { canChange, readOnlyText, remindersLine } from '#lib/calendar/views.ts'
	import { deleteEvent, markDone, splitOffEvent } from '#lib/calendar-ui/actions.ts'
	import DeadlineBlock from '#lib/calendar-ui/DeadlineBlock.svelte'
	import Button from '#lib/components/Button.svelte'
	import ChoiceSheet from '#lib/components/ChoiceSheet.svelte'
	import IconButton from '#lib/components/IconButton.svelte'
	import NoteText from '#lib/components/NoteText.svelte'
	import { noteTextOf } from '#lib/note/note-text.svelte.ts'
	import { renderNote } from '#lib/note/render.ts'
	import Row from '#lib/components/Row.svelte'
	import TopBar from '#lib/components/TopBar.svelte'
	import { parseCoordinates } from '#lib/geo/places.ts'
	import { call } from '#lib/native/index.ts'
	import { notices } from '#lib/notices.svelte.ts'
	import { vaultMenu } from '#lib/vault/vault-menu.svelte.ts'
	import { app } from '#lib/state.svelte.ts'

	const id = $derived(page.url.searchParams.get('id') ?? '')
	const original = $derived(page.url.searchParams.get('o'))
	// As shown, else as a Calendar Folders note: a reminder or widget may open one the calendar view leaves out.
	const entry = $derived(app.entryById(id))
	const event = $derived(entry?.event ?? null)
	// The note's text: the snapshot's, else read when shown (a vault linked on this phone sends events without theirs).
	const note = noteTextOf(() => entry?.item)
	// Opened without a repetition (a notification for the event itself): show the next one.
	const occ = $derived(entry ? (original ? occurrenceOf(entry.event, original, app.zone) : nextOccurrence(entry.event, app.today, app.zone)) : null)

	// A deadline shows on the repetition that's due, as on the desktop; the others stay plain.
	const deadline = $derived.by(() => {
		const state = entry ? app.deadlines.get(entry.item.fileId) : undefined
		return state && (!occ || state.occurrence.original === occ.original) ? state : null
	})
	/** Why it can't be changed here; null when it can. */
	/** Why it can't be changed here; null when it can (`canChange`). */
	const readOnly = $derived(entry && !canChange(entry) ? readOnlyText(entry) : null)
	const editHref = $derived(`/edit?id=${encodeURIComponent(id)}${occ ? `&o=${occ.original}` : ''}`)

	const thisYear = $derived(parts(app.today).y)
	const when = $derived.by(() => {
		if (!event) return ''
		if (occ) return `${relativeDayText(occ.start, app.today)} · ${occurrenceTimes(occ, app.clock, thisYear)}`
		return dayText(event.start, thisYear)
	})
	const repeatText = $derived(event?.rule ? `${formatRule(event.rule)}${event.until ? `, until ${dayText(event.until, thisYear)}` : ''}` : null)
	// A view's entry from outside the Calendar Folders has only the reminders its view's rules give, which the phone rings too.
	// A note's own reminders are read as the phone's reminders read them: as a Calendar Folders note, with the vault's lists.
	const folderEvent = $derived(app.folderEntries.find((e) => e.item.fileId === id)?.event ?? null)
	const reminders = $derived(entry ? remindersLine(entry, folderEvent, app.settings.defaultReminders) : null)

	/** Where the event is: a linked location's address (it points at another note), else the property. */
	const place = $derived.by(() => {
		if (!entry || !event?.location) return null
		const linked = entry.item.linkedLocation
		if (linked) return { address: linked.address, coordinates: linked.coordinates ? `${linked.coordinates.lat}, ${linked.coordinates.lng}` : null, note: event.location.replace(/^\[\[|\]\]$/g, '') }
		if (/^\[\[.*\]\]$/.test(event.location)) return { address: event.location.replace(/^\[\[|\]\]$/g, ''), coordinates: null, note: null, missing: true }
		const coordinates = parseCoordinates(entry.item.properties['Location Coordinates'], event.location)
		return { address: event.location, coordinates: coordinates ? `${coordinates.lat}, ${coordinates.lng}` : null, note: null }
	})

	let deleting = $state(false)

	async function openMaps() {
		if (!place) return
		await call('openMaps', { address: place.address, coordinates: place.coordinates })
	}

	async function openInObsidian() {
		if (entry) await vaultMenu.openNote(entry.item.path)
	}

	async function remove(scope: EditScope) {
		deleting = false
		if (!entry) return
		// After any delete, back to the calendar: staying would show another repetition as if nothing happened.
		if (await deleteEvent(entry, occ, scope)) await goto('/', { replace: true })
	}

	async function split() {
		if (!entry || !occ) return
		if (await splitOffEvent(entry, occ)) await goto('/', { replace: true })
	}

	const deleteChoices = $derived(
		event?.rule && occ
			? [
					{ value: 'one' as EditScope, label: 'Only this one', detail: 'It’s paused; the others stay.' },
					{ value: 'following' as EditScope, label: 'This and the following', detail: 'It stops repeating from this day.' },
					{ value: 'all' as EditScope, label: 'All of them', detail: 'The note goes to the vault’s deleted files.' }
				]
			: [{ value: 'all' as EditScope, label: event?.rule ? 'Delete the whole event' : 'Delete', detail: 'The note goes to the vault’s deleted files, where it can be restored.' }]
	)
</script>

<TopBar onback={() => history.length > 1 ? history.back() : void goto('/')}>
	{#snippet actions()}
		{#if entry && !event?.ink && !readOnly}
			<IconButton icon="edit" label="Edit" onclick={() => void goto(editHref)} />
			<IconButton icon="trash" label="Delete" onclick={() => (deleting = true)} />
		{/if}
	{/snippet}
</TopBar>

{#if !entry || !event}
	<main class="missing">
		<h1>This event isn’t available</h1>
		<p>It may have been deleted, or it is no longer shared with you.</p>
		<Button variant="tonal" onclick={() => void goto('/')}>Back to the calendar</Button>
	</main>
{:else}
	<main class="event">
		<header>
			<span class="swatch" style:background={entry.color} aria-hidden="true"></span>
			<div>
				<h1 class:untitled={!entry.label}>{entry.label || '(No title)'}</h1>
				{#if entry.source?.from}<p class="from">From {entry.source.from}</p>{/if}
				<p class="when">{when}</p>
				{#if event.zone}<p class="zone">Time zone: {event.zone}</p>{/if}
				{#if original && !occ}<p class="warn">This repetition no longer happens.</p>{/if}
			</div>
		</header>

		{#if deadline}
			{@const done = canMarkDone(entry, deadline) && !readOnly ? () => void markDone(entry) : null}
			<DeadlineBlock {deadline} color={entry.color} text={note.text} ondone={done} onnewdate={readOnly ? null : () => void goto(editHref)} />
		{/if}

		<div class="rows">
			{#if repeatText}<Row icon="repeat" label={repeatText} detail={occ?.changed ? 'This one was changed' : null} />{/if}
			{#if readOnly}<Row icon="info" label={readOnly} />{/if}
			{#if reminders}<Row icon="bell" label={reminders} />{/if}
			{#if entry.colorBy && entry.colorByValue}<Row dot={entry.color} label={entry.colorByValue} detail={entry.colorBy} />{/if}
			{#each entry.propertyRows ?? [] as row (row.id)}
				<Row icon="list" label="{row.label}: {row.value}" />
			{/each}
			{#if place}
				<Row icon="pin" label={place.address} detail={place.note ? `From the note “${place.note}”` : 'missing' in place ? 'The linked note’s address isn’t available on this phone.' : null}>
					{#snippet trailing()}
						{#if !('missing' in place)}<Button variant="tonal" onclick={() => void openMaps()}>Open in Maps</Button>{/if}
					{/snippet}
				</Row>
			{/if}
			{#each event.problems as problem, i (i)}
				<Row icon="warning" label="{problem.prop}: {problem.text}" detail="Obsidian couldn’t read this; it’s kept as written." tone="danger" />
			{/each}
		</div>

		<!-- The text starts with the frontmatter, so test what would be SHOWN: an event note with only properties drew an empty box. -->
		{#if note.text && renderNote(note.text).length}
			<section class="notes" aria-label="Notes">
				{#if note.stale}<p class="stale">This is the copy in the vault on this phone: the server’s couldn’t be had, so it may be out of date.</p>{/if}
				<NoteText text={note.text} />
			</section>
		{/if}

		<div class="actions">
			{#if event.rule && occ && !readOnly}
				<Button variant="outline" icon="split" onclick={() => void split()}>Make this one its own note</Button>
			{/if}
			<Button variant="outline" icon="pen" onclick={() => void goto(`/write?day=${occ?.start ?? event.start}`)}>Write on this day</Button>
			<Button variant="outline" icon="open" onclick={() => void openInObsidian()}>Open in Obsidian</Button>
		</div>
	</main>
{/if}

<ChoiceSheet open={deleting} title={event?.rule ? 'Delete a repeating event' : 'Delete this event?'} choices={deleteChoices} onpick={(scope) => void remove(scope)} onclose={() => (deleting = false)} />

<style>
	.event,
	.missing {
		padding: 0 8px calc(32px + var(--safe-bottom));
		max-width: 720px;
		margin: 0 auto;
	}
	.missing {
		padding: 24px;
	}
	header {
		display: flex;
		gap: 16px;
		padding: 8px 16px 16px;
	}
	.swatch {
		width: 18px;
		height: 18px;
		margin-top: 9px;
		border-radius: 5px;
		flex: none;
	}
	h1 {
		margin: 0;
		font-size: 26px;
		line-height: 1.2;
		overflow-wrap: anywhere;
	}
	.untitled {
		color: var(--muted);
		font-style: italic;
	}
	.when {
		margin: 6px 0 0;
		font-size: 16px;
	}
	.from,
	.zone,
	.warn {
		margin: 4px 0 0;
		font-size: 14px;
		color: var(--muted);
	}
	.warn {
		color: var(--warning);
	}
	.notes {
		margin: 12px 8px;
		padding: 16px;
		border-radius: var(--radius-m);
		background: var(--surface);
	}
	.stale {
		margin: 0 0 8px;
		font-size: 13px;
		color: var(--muted);
	}
	.actions {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		padding: 16px 8px;
	}
</style>
