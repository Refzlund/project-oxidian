<!--
	Adds a `Repeat Changes` entry: the day a repetition was supposed to happen, and
	its new day, its new times, or both. Written with the engine's `formatChange`.
-->
<script lang="ts">
	import { formatChange, parseClock } from '@oxidian/calendar'

	interface Props {
		items: string[]
		/** The day the fields start on. */
		day: string
		/** The event's own times, to start the time fields from (null for all-day events). */
		times: { start: number; end: number } | null
		onchange: (items: string[]) => void
	}

	let { items, day, times, onchange }: Props = $props()

	const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`

	let open = $state(false)
	let original = $state('')
	let moved = $state('')
	let start = $state('')
	let end = $state('')

	const change = $derived.by(() => {
		if (!original) return null
		const s = start ? parseClock(start) : null
		const e = end ? parseClock(end) : null
		const newTimes = s !== null && e !== null && s !== e ? { start: s, end: e } : null
		const newDay = moved && moved !== original ? moved : null
		if (!newDay && !newTimes) return null
		return { original, day: newDay, times: newTimes }
	})
	const changesTimes = $derived(!!change?.times && (!times || change.times.start !== times.start || change.times.end !== times.end))

	function begin() {
		original = day
		moved = ''
		start = times ? hhmm(times.start) : ''
		end = times ? hhmm(times.end) : ''
		open = true
	}

	function add() {
		if (!change) return
		// Times equal to the event's own aren't a change; only the day is then written.
		const entry = formatChange({ ...change, times: changesTimes ? change.times : null })
		if (!changesTimes && !change.day) return
		// One change per repetition: a new one replaces the old.
		onchange([...items.filter((x) => !x.startsWith(`${original} `)), entry])
		open = false
	}
</script>

{#if open}
	<div class="oxc-change">
		<label>Repetition on <input type="date" bind:value={original} /></label>
		<label>Moved to <input type="date" bind:value={moved} aria-label="Moved to (optional)" /></label>
		{#if times}
			<label>From <input type="time" bind:value={start} /></label>
			<label>to <input type="time" bind:value={end} /></label>
		{/if}
		<button type="button" class="mod-cta" disabled={!change || (!changesTimes && !change.day)} onclick={add}>Add</button>
		<button type="button" onclick={() => (open = false)}>Cancel</button>
	</div>
{:else}
	<button type="button" class="oxc-change-open" onclick={begin}>Change one repetition</button>
{/if}

<style>
	.oxc-change {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--size-4-2);
		font-size: var(--font-ui-small);
	}
	.oxc-change label {
		display: flex;
		align-items: center;
		gap: var(--size-4-1);
	}
	.oxc-change-open {
		align-self: flex-start;
	}
</style>
