<!--
	Quick add ("7 AM jogging"): one line, with what it understood shown under it as
	it is typed, so a misread is caught before Enter makes the event.
-->
<script lang="ts">
	import { describeQuick, parseQuickAdd, type Day } from '@oxidian/calendar'

	interface Props {
		/** The day "today" means for the line (the device's today, or the day the box was opened on). */
		today: Day
		/** Minutes after midnight now; -1 when the box was opened on another day (no "tomorrow if passed"). */
		nowMinutes: number
		/** Makes the event; resolves to whether it was made. */
		onsubmit: (line: string) => Promise<boolean>
		/** Opens the full editor with what the line says so far. */
		onmore: (line: string) => void
	}

	let { today, nowMinutes, onsubmit, onmore }: Props = $props()

	let line = $state('')
	let busy = $state(false)
	const understood = $derived(line.trim() ? parseQuickAdd(line, today, nowMinutes) : null)

	async function submit() {
		if (!understood || busy) return
		busy = true
		try {
			await onsubmit(line)
		} finally {
			busy = false
		}
	}

	const focus = (el: HTMLInputElement) => {
		window.setTimeout(() => el.focus(), 0)
	}
</script>

<div class="oxc-quick">
	<input
		type="text"
		class="oxc-quick-input"
		placeholder="7 AM jogging"
		aria-label="Event, in one line"
		aria-describedby="oxc-quick-understood"
		bind:value={line}
		{@attach focus}
		onkeydown={(event) => {
			if (event.key === 'Enter' && !event.isComposing) {
				event.preventDefault()
				void submit()
			}
		}}
	/>
	<div id="oxc-quick-understood" class="oxc-quick-understood" aria-live="polite">
		{#if understood}
			{describeQuick(understood)}
		{:else if line.trim()}
			Add a title, such as "Dentist 3/2 14:30".
		{:else}
			Try "Lunch with Oliver friday 12-13 at Café Ny" or "Gym every tue thu 18:00".
		{/if}
	</div>
	<div class="modal-button-container">
		<button type="button" onclick={() => onmore(line)}>More options…</button>
		<button type="button" class="mod-cta" disabled={!understood || busy} onclick={submit}>Add</button>
	</div>
</div>

<style>
	.oxc-quick {
		display: flex;
		flex-direction: column;
		gap: var(--size-4-2);
	}
	.oxc-quick-input {
		width: 100%;
		font-size: var(--font-ui-medium);
	}
	.oxc-quick-understood {
		min-height: 1.5em;
		color: var(--text-muted);
		font-size: var(--font-ui-small);
	}
</style>
