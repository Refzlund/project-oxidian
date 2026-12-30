<!--
	Adds a reminder: the ready-made ones for the event's kind, "None", or a typed
	one ("Custom…") that is only added once the engine reads it.
-->
<script lang="ts">
	import { addReminder, reminderChoices } from './reminder-choices'
	import { holdsWork } from '../../../shared/held-work'

	interface Props {
		items: string[]
		/** All-day events offer "On the day at 09:00" and friends. */
		allDay: boolean
		onchange: (items: string[]) => void
	}

	let { items, allDay, onchange }: Props = $props()

	const CUSTOM = 'custom'
	const choices = $derived(reminderChoices(allDay, items))
	let custom = $state(false)
	let text = $state('')
	$effect(() => holdsWork('a reminder being typed', () => text.trim() !== ''))
	let error = $state<string | null>(null)

	function add(value: string): boolean {
		const result = addReminder(items, value)
		if ('error' in result) {
			error = result.error
			return false
		}
		error = null
		onchange(result.list)
		return true
	}

	function pick(event: Event & { currentTarget: HTMLSelectElement }) {
		const value = event.currentTarget.value
		event.currentTarget.value = ''
		if (value === CUSTOM) custom = true
		else if (value) add(value)
	}

	function addTyped() {
		if (!text.trim()) return
		if (add(text)) {
			text = ''
			custom = false
		}
	}
</script>

<div class="oxc-adder">
	<select class="dropdown" aria-label="Add a reminder" value="" onchange={pick}>
		<option value="" disabled>Add a reminder…</option>
		{#each choices as choice (choice)}
			<option value={choice}>{choice}</option>
		{/each}
		<option value="None">None</option>
		<option value={CUSTOM}>Custom…</option>
	</select>
	{#if custom}
		<div class="oxc-adder-row">
			<input
				type="text"
				class={{ 'is-invalid': !!error }}
				placeholder={allDay ? '2 days before at 09:00' : '45 minutes before'}
				aria-label="Custom reminder"
				bind:value={text}
				oninput={() => (error = null)}
				onkeydown={(event) => {
					if (event.key === 'Enter' && !event.isComposing) {
						event.preventDefault()
						addTyped()
					}
				}}
			/>
			<button type="button" onclick={addTyped}>Add</button>
		</div>
	{/if}
	{#if error}<div class="oxc-adder-error" role="alert">{error}</div>{/if}
</div>

<style>
	.oxc-adder {
		display: flex;
		flex-direction: column;
		gap: var(--size-4-1);
	}
	.oxc-adder-row {
		display: flex;
		gap: var(--size-4-2);
	}
	.oxc-adder-row input {
		flex: 1;
		min-width: 0;
	}
	.is-invalid {
		text-decoration: underline wavy var(--text-error);
	}
	.oxc-adder-error {
		color: var(--text-error);
		font-size: var(--font-ui-smaller);
	}
</style>
